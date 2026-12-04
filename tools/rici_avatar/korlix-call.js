import processorSource from './pcm.worklet';
import {profileEvent} from './character.js';
export class LiveCall {
  constructor(base, headers, ui) {
    this.base=base; this.headers=headers; this.ui=ui; this.done=false; this.ready=false;
    this.cameraRequests=new Map();this.seen=new Set(); this.counts={responseCount:0,totalTokens:0,inputTokens:0,outputTokens:0,inputAudioTokens:0,outputAudioTokens:0,transcriptionTokens:0,imageTokens:0};
    this.player=document.createElement('audio');this.player.autoplay=true;this.player.muted=true;this.player.setAttribute('playsinline','');this.player.hidden=true;document.body.append(this.player);
  }
  async start(mic, withCamera = false) {
    if(!window.RTCPeerConnection)throw new Error('This browser cannot start a live call. Open the preview in Safari or Chrome.');
    const Audio=window.AudioContext||window.webkitAudioContext;const ctx=new Audio({latencyHint:'interactive'});this.ctx=ctx;ctx.resume().catch(()=>{});
    const processorUrl=URL.createObjectURL(new Blob([processorSource],{type:'application/javascript'}));
    try{await ctx.audioWorklet.addModule(processorUrl);}finally{URL.revokeObjectURL(processorUrl);}
    if(this.done)return;
    const pc=this.pc=new RTCPeerConnection();
    pc.ontrack=({track,streams,receiver})=>{
      if(this.done)return;
      const stream=streams[0]||new MediaStream([track]);
      this.player.srcObject=stream;
      this.player.muted=true;
      this.player.play().catch(()=>{});
      try{this.ui.output(ctx,stream);}catch{this.end('The browser could not route Rici’s voice to the avatar.');}
    };
    pc.onconnectionstatechange=()=>{
      if(pc.connectionState==='failed')this.end('The call disconnected. Start another call to reconnect.');
    };
    if(mic){
      const media=await navigator.mediaDevices.getUserMedia({
        audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},
        video:withCamera ? {facingMode:{ideal:'user'},width:{ideal:640},height:{ideal:480}} : false,
      });
      if(this.done){media.getTracks().forEach(track=>track.stop());return;}
      const stream=new MediaStream(media.getAudioTracks());
      this.stream=stream;
      if(withCamera){
        const videoOnly=new MediaStream(media.getVideoTracks());
        await this.ui.attachCamera(videoOnly);
        if(this.done)return;
      }
      for(const track of stream.getAudioTracks()){track.enabled=false;pc.addTrack(track,stream);}
      stream.getAudioTracks()[0].onended=()=>{if(!this.done){this.muted=true;this.ui.controls();this.ui.note('The microphone disconnected. Reconnect your microphone.');}};
    }else pc.addTransceiver('audio',{direction:'recvonly'});
    const dc=this.dc=pc.createDataChannel('oai-events');
    this.timeout=setTimeout(()=>this.end('The call could not connect. Check your network and try again.'),45000);
    dc.onopen=()=>{
      if(this.done)return;
      this.profileId='rici_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);
      this.onProfileReady=()=>{
        this.onProfileReady=null;clearTimeout(this.timeout);
        this.ready=true;
        this.ui.controls();this.ui.status(mic?'Listening':'Ready for your message','listening');
        
        this.ui.profileReady();
      };
      this.send(profileEvent(this.profileId));
    };
    dc.onclose=()=>{if(!this.done)this.end('The conversation connection closed. Start another call to reconnect.');};
    dc.onmessage=event=>{if(!this.done){try{this.event(JSON.parse(event.data));}catch{this.ui.note('A live conversation event could not be read.');}}};
    const offer=await pc.createOffer();if(this.done)return;await pc.setLocalDescription(offer);
    if(this.done)return;
    const r=await fetch(this.base+'/session',{method:'POST',headers:{...this.headers,'Content-Type':'application/sdp'},body:pc.localDescription.sdp,credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(55000)});
    if(!r.ok){const data=await r.json().catch(()=>({}));throw Object.assign(new Error(data.error||'Korlix could not start the call.'),{status:r.status});}
    if(r.headers.get('X-Korlix-Video-Meter')!=='monthly-v1'){
      throw new Error('The video minute service is updating. Please try again later.');
    }
    this.avatarToken=r.headers.get('X-Korlix-Rici-Avatar-Token');
    this.id=r.headers.get('X-Korlix-Live-Convo-Session-Id');this.started=null;
    const limit=name=>{const value=r.headers.get('X-Korlix-Live-Convo-'+name);return value==null?Infinity:Number(value);};
    this.seconds=limit('Max-Seconds');this.maxResponses=limit('Max-Responses');
    if(this.done){await this.report('end');return;}
    if(!this.id)throw new Error('Korlix did not return a metered session. Please reconnect.');
    await pc.setRemoteDescription({type:'answer',sdp:await r.text()});
  }
  send(event){if(this.dc?.readyState==='open'){this.dc.send(JSON.stringify(event));return true;}return false;}
  shareFrame(){
    if(!this.ready||this.done||this.lastReply||this.cameraRequests.size||this.dc?.readyState!=='open'||this.dc.bufferedAmount>65536)return false;
    const maxBytes=Math.min(60000,this.pc?.sctp?.maxMessageSize||16000);
    const image=this.ui.frame?.(maxBytes);if(!image)return false;
    const id='cam_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);
    const request='frame_'+id;
    this.cameraRequests.set(request,id);
    try{
      this.send({event_id:request,type:'conversation.item.create',item:{type:'message',role:'user',id,content:[{type:'input_image',image_url:image}]}});
      this.frameTimer=setTimeout(()=>{if(this.cameraRequests.has(request)){this.clearVision();this.ui.cameraError?.('Rici could not confirm the camera image. Share the camera again to retry.');}},8000);
      return true;
    }catch{this.clearVision();this.ui.cameraError?.('The camera image could not be shared.');return false;}
  }
  clearVision(){
    clearTimeout(this.frameTimer);
    const items=new Set([...this.cameraRequests.values(),this.lastFrame]);this.cameraRequests.clear();this.lastFrame=null;
    for(const item_id of items)if(item_id)this.send({event_id:'forget_'+item_id,type:'conversation.item.delete',item_id});
  }
  cameraEvent(e){
    if(e.type==='error'&&e.error?.event_id?.startsWith('forget_cam_'))return true;
    if(e.type==='error'&&e.error?.event_id?.startsWith('frame_cam_')){
      if(this.cameraRequests.has(e.error.event_id)){this.clearVision();this.ui.cameraError?.('Rici could not accept the camera image. Voice and text are still available.');}return true;
    }
    if(!['conversation.item.added','conversation.item.created','conversation.item.done'].includes(e.type))return false;
    const id=e.item?.id;
    if(!id?.startsWith('cam_'))return false;
    if(this.cameraRequests.delete('frame_'+id)){
      clearTimeout(this.frameTimer);
      if(this.lastFrame&&this.lastFrame!==id)this.send({event_id:'forget_'+this.lastFrame,type:'conversation.item.delete',item_id:this.lastFrame});
      this.lastFrame=id;this.ui.frameSeen?.();
    }
    return true;
  }
  event(e){
    if(this.cameraEvent(e))return;
    const ui=this.ui;
    if(this.profileId&&e.type==='error'&&e.error?.event_id===this.profileId){
      this.end('Rici’s character profile could not load. Please reconnect.');return;
    }
    if(this.profileId&&e.item?.id===this.profileId&&['conversation.item.added','conversation.item.created','conversation.item.done'].includes(e.type)){
      this.onProfileReady?.();return;
    }
    switch(e.type){
      case 'input_audio_buffer.speech_started':this.shareFrame();ui.listening?.();ui.line(e.item_id,'You','Listening…');ui.status('Hearing you','listening');break;
      case 'input_audio_buffer.speech_stopped':ui.status('Thinking','loading');break;
      case 'conversation.item.input_audio_transcription.completed':ui.line(e.item_id,'You',e.transcript||'Speech unclear');this.counts.transcriptionTokens+=Number(e.usage?.total_tokens)||0;break;
      case 'conversation.item.input_audio_transcription.failed':ui.line(e.item_id,'You','Transcript unavailable');break;
      case 'response.created':this.responding=true;break;
      case 'response.output_audio_transcript.delta':case 'response.output_text.delta':ui.line(e.item_id,'Rici',e.delta||'',true);break;
      case 'response.output_audio_transcript.done':case 'response.output_text.done':{
        const text=e.transcript||e.text;
        if(text){ui.line(e.item_id,'Rici',text);}
        break;
      }
      case 'output_audio_buffer.started':this.outputCleared=false;this.playing=true;ui.status('Rici is speaking','speaking');this.ui.replyStarted();break;
      case 'output_audio_buffer.cleared':case 'output_audio_buffer.stopped':this.ui.replyStopped(e.type);if(e.type==='output_audio_buffer.cleared')this.outputCleared=true;this.playing=false;if(this.lastReply){this.end('Your Korlix response allowance for this call has been reached.');break;}if(!this.responding)ui.status(this.stream&&!this.muted?'Listening':'Ready for your message','listening');break;
      case 'response.done':{
        this.responding=false;const r=e.response||{};
        if(!this.seen.has(r.id)){this.seen.add(r.id);const u=r.usage||{}, n=this.counts;
          n.responseCount++;n.totalTokens+=u.total_tokens||0;n.inputTokens+=u.input_tokens||0;n.outputTokens+=u.output_tokens||0;
          n.imageTokens+=u.input_token_details?.image_tokens||0;n.inputAudioTokens+=u.input_token_details?.audio_tokens||0;n.outputAudioTokens+=u.output_token_details?.audio_tokens||0;
        }
        if(r.status==='failed')ui.note('Rici could not finish that reply. Please try again.');
        if(!this.playing)ui.status(this.stream&&!this.muted?'Listening':'Ready for your message','listening');
        if(this.counts.responseCount>=this.maxResponses){this.lastReply=true;this.stream?.getAudioTracks().forEach(t=>t.enabled=false);this.limitTimer=setTimeout(()=>this.end('Your Korlix response allowance for this call has been reached.'),this.playing?30000:1500);}break;
      }
      case 'error':if(e.error?.code!=='response_cancel_not_active'){this.pendingText=null;this.textAcknowledged=false;ui.note(e.error?.message||'The call encountered an error. Please try again.');}break;
    }
  }
  toggleMic(){if(!this.ready||!this.stream)return;this.muted=!this.muted;this.stream.getAudioTracks().forEach(t=>t.enabled=!this.muted);}
  async connected(){
    if(this.done)return;
    this.started=Date.now();
    await this.report('connect');
    if(!this.done)this.timer=setInterval(()=>this.checkUsage(),5000);
  }
  async report(action){
    if(!this.id)return;
    const r=await fetch(this.base+'/video/usage',{method:'POST',
      headers:{...this.headers,'Content-Type':'application/json'},
      body:JSON.stringify({sessionId:this.id,action}),keepalive:action==='end',
      credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new Error('Your video session has ended or its minutes could not be confirmed.');
  }
  async checkUsage(){
    if(this.done||this.reporting||!this.started)return;
    this.reporting=true;
    try{await this.report('pulse');}catch(e){this.end(e.message);}finally{this.reporting=false;}
  }
  end(reason,expired=false){
    if(this.done)return;this.clearVision();this.done=true;this.ready=false;clearTimeout(this.timeout);clearInterval(this.timer);clearTimeout(this.limitTimer);
    if(this.ctx)this.ctx.onstatechange=null;
    this.dc?.close();this.pc?.close();this.stream?.getTracks().forEach(t=>t.stop());this.player.pause();this.player.srcObject=null;this.player.remove();this.ctx?.close().catch(()=>{});
    this.report('end').catch(()=>{});this.ui.ended(reason,expired);
  }
}
