export class CallCamera {
  constructor(video,changed) {
    this.video=video;this.changed=changed;this.generation=0;this.starting=false;this.stream=null;
    this.canvas=document.createElement('canvas');
  }
  async start(preauthorizedStream = null) {
    if(this.stream||this.starting)return false;
    if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera access is unavailable in this browser.');
    const revision=++this.generation;
    this.starting=true;this.changed();
    try{
      const stream=preauthorizedStream || await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'user'},width:{ideal:640},height:{ideal:480}}});
      if(revision!==this.generation){stream.getTracks().forEach(t=>t.stop());return false;}
      this.stream=stream;this.video.srcObject=stream;
      const track=stream.getVideoTracks()[0];
      track.onended=()=>{if(revision===this.generation)this.stop('Camera disconnected.');};
      this.changed();
      await this.video.play();
      return revision===this.generation;
    }catch(e){
      if(revision!==this.generation)return false;
      this.stop();
      if(e.name==='NotAllowedError')throw Error('Camera access was declined. You can keep talking or allow camera access for this site.');
      throw Error('The camera could not start. Check that it is available and try again.');
    }finally{if(revision===this.generation){this.starting=false;this.changed();}}
  }
  snapshot(maxBytes) {
    const v=this.video;
    if(!this.stream||this.starting||v.readyState<2||!v.videoWidth||!v.videoHeight)return null;
    const ctx=this.canvas.getContext('2d',{alpha:false});
    for(let edge=576;edge>=144;edge=Math.floor(edge*.75)){
      const scale=Math.min(1,edge/Math.max(v.videoWidth,v.videoHeight));
      this.canvas.width=Math.max(1,Math.round(v.videoWidth*scale));this.canvas.height=Math.max(1,Math.round(v.videoHeight*scale));
      ctx.drawImage(v,0,0,this.canvas.width,this.canvas.height);
      const url=this.canvas.toDataURL('image/jpeg',.68);
      if(url.startsWith('data:image/jpeg;base64,')&&url.length+1000<maxBytes)return url;
    }
    return null;
  }
  stop(reason='') {
    ++this.generation;this.starting=false;
    this.stream?.getTracks().forEach(t=>{t.onended=null;t.stop();});this.stream=null;
    this.video.pause();this.video.srcObject=null;this.canvas.width=this.canvas.height=1;this.changed(reason);
  }
}
