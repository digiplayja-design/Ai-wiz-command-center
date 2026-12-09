// Keep Anam's synchronized sound when it arrives. A short delay line holds
// the original Korlix voice from its first syllable in case the avatar is silent.
const delaySeconds=1.15,returnGrace=.78;

export class ReplyAudio {
  constructor(player,avatar,context,blocked=()=>{}) {
    this.player=player;this.avatar=avatar;this.context=context;this.blocked=blocked;
    this.route='avatar';this.armed=false;this.closed=false;this.nodes=[];
  }
  attach() {
    const ctx=this.context,voice=this.player?.srcObject,face=this.avatar?.srcObject;
    if(this.closed || this.source || !voice?.getAudioTracks().length || !face?.getAudioTracks().length)return;
    try {
      this.source=ctx.createMediaStreamSource(voice);
      this.returned=ctx.createMediaStreamSource(face);
      this.originalMeter=ctx.createAnalyser();this.returnMeter=ctx.createAnalyser();
      this.originalMeter.fftSize=this.returnMeter.fftSize=512;
      this.samples=new Float32Array(512);
      this.gain=ctx.createGain();this.gain.gain.value=0;
      const quiet=ctx.createGain();quiet.gain.value=0;
      this.nodes=[this.source,this.returned,this.originalMeter,this.returnMeter,this.gain,quiet];
      this.source.connect(this.originalMeter);
      this.returned.connect(this.returnMeter).connect(quiet).connect(ctx.destination);
      this.gain.connect(ctx.destination);this.resetDelay();
      this.timer=setInterval(()=>this.check(),35);
    } catch {this.useNative();}
  }
  resetDelay() {
    if(this.delay){this.originalMeter.disconnect(this.delay);this.delay.disconnect();}
    this.delay=this.context.createDelay(2);this.delay.delayTime.value=delaySeconds;
    this.originalMeter.connect(this.delay).connect(this.gain);
  }
  hasSound(meter) {
    meter.getFloatTimeDomainData(this.samples);
    let sum=0;
    for(const value of this.samples)sum+=value*value;
    return sum/this.samples.length>.000012;
  }
  expect(id) {
    if(this.closed || (this.armed && (!id || this.responseId===id)))return;
    this.armed=true;this.responseId=id;this.firstVoice=null;this.startedAt=null;this.heardAvatar=false;
    if(this.route==='delayed')this.gain.gain.value=1;
    if(this.route==='native')this.playOriginal();
  }
  outputStarted() {
    this.expect();this.startedAt??=performance.now();
    if(!this.source || this.context.state!=='running')this.useNative();
  }
  check() {
    if(!this.armed || this.closed || this.route==='native')return;
    if(this.context.state!=='running'){if(this.startedAt!=null)this.useNative();return;}
    if(this.route==='delayed' || this.heardAvatar)return;
    const now=this.context.currentTime;
    if(this.hasSound(this.originalMeter))this.firstVoice??=now;
    if(this.firstVoice!=null && !this.avatar.muted && !this.avatar.paused && this.hasSound(this.returnMeter)){
      this.heardAvatar=true;return;
    }
    if(this.firstVoice!=null && now-this.firstVoice>=returnGrace) {
      // Mute the return before opening the original. Keep one speaker for the
      // remainder of the call so a late Anam packet cannot repeat the answer.
      this.avatar.muted=true;this.route='delayed';this.gain.gain.value=1;
    }else if(this.firstVoice==null && this.startedAt!=null && performance.now()-this.startedAt>1100) {
      // A Web Audio capture graph can itself be suspended or deliver silence.
      // The native media element receives the original WebRTC track directly.
      this.useNative();
    }
  }
  playOriginal() {
    this.avatar.muted=true;this.player.muted=false;
    void this.player.play().catch(()=>{if(!this.closed && this.route==='native')this.blocked();});
  }
  useNative() {
    if(this.closed)return;
    if(this.gain)this.gain.gain.value=0;
    this.route='native';this.playOriginal();
  }
  interrupt() {
    if(!this.armed || this.closed)return;
    this.armed=false;this.responseId=null;this.startedAt=null;
    if(this.route==='native')this.player.muted=true;
    if(this.gain){this.gain.gain.value=0;this.resetDelay();}
  }
  async resume() {
    if(this.route==='native'){this.avatar.muted=true;this.player.muted=false;await this.player.play();return;}
    this.avatar.muted=this.route==='delayed';
    try {await Promise.all([this.context.resume(),this.avatar.play()]);}
    catch {
      this.useNative();
      await this.player.play();
    }
  }
  close() {
    this.closed=true;clearInterval(this.timer);
    for(const node of this.nodes)node.disconnect();
    this.delay?.disconnect();
    if(this.route==='native')this.player.muted=true;
  }
}
