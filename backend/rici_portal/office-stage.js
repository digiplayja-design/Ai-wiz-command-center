// Shared by the installed video-call portal and the private Live Convo web app.
import {OfficePortrait} from './office-portrait.js?camera=2';
const cooldown = 180000;
const thinkBeat = 1300;
const consultationStartsAt = 58/24; // Ricardo looks up after Rici finishes walking to his desk.
const business = /\b(business|compan(?:y|ies)|customer(?:s)?|client(?:s)?|revenue|sales|profit(?:s|able|ability)?|cash[ -]?flow|pric(?:ing|es?|ed)|margin(?:s)?|budget(?:s|ing)?|costs?|market(?:ing)?|launch|rollout|sign[ -]?up|onboard(?:ing)?|free trial|conversion|retention|hiring|staff(?:ing)?|employees?|payroll|supplier|vendor|operations|contracts?|inventory|invoices?|churn|fundrais(?:e|ing)|investors?|break[ -]?even|subscription(?:s)?|acquisition|partnership|enterprises?|entreprise|negocio|ventas|strategy|strategic|runway|cash reserves?|stockroom|expansion|headcount|advertis(?:e|ing)|competi(?:tion|tors?)|suppl(?:y|ies)|financ(?:e|ing|ial)|projections?|trade[ -]?offs?|funding|start[ -]?ups?|products?|customers?|storefront|campaign|pre[ -]?orders?|pricing tiers?|teams?)\b/i;
const declines = /\b(?:don['’]?t|do not|no need to|without)\s+(?:go\s+)?(?:ask(?:ing)?|consult(?:ing)?|check(?:ing)?|visit(?:ing)?|talk(?:ing)?)\b/i;
const explicitConsult = /\b(?:consult(?:\s+with)?|ask|check\s+with|talk\s+to|go\s+(?:see|to))\s+(?:(?:your|my|the)\s+)?(?:boss|ricardo)\b/i;
const deepRequest = /\b(?:think\s+(?:deeply|hard|carefully|it\s+through|this\s+(?:through|over))|deep\s+(?:think|dive|analysis)|weigh\s+(?:my|our|the|these|both)\s+(?:options|choices|risks)|walk\s+me\s+through\s+the\s+trade[ -]?offs?)\b/i;
const followup = /\b(?:which|what if|what about|would you|should (?:i|we)|best option|between (?:them|those)|instead|prioriti[sz]e|recommend|go with|why)\b/i;
const routine = /^\s*(?:define\b|how (?:do you|to) spell\b|what does .{1,45} mean\s*[?!.]?$)/i;
const courtesy = /^\s*(?:hi|hey|hello|thanks|thank you|good (?:morning|afternoon|evening)|how are you|what(?:'s| is) (?:the time|your name))\s*[?!.]*\s*$/i;
export function businessQuestion(text, recentBusiness = false) {
  return !!text && !declines.test(text) && !routine.test(text) && (business.test(text) || explicitConsult.test(text) ||
    deepRequest.test(text) || (recentBusiness && followup.test(text)));
}
export function mayAskForReview(text) {
  return !!text && !declines.test(text) && !routine.test(text) && !courtesy.test(text) && text.trim().split(/\s+/).length>=4;
}

export function officeService(base, headers = () => ({}), credentials = 'same-origin') {
  async function get(path, init = {}) {
    const response = await fetch(base + '/' + path, {...init, credentials, cache:'no-store', redirect:'error',
      headers:{...headers(), ...init.headers}, signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw Error('The office scene is unavailable.');
    return response;
  }
  return {
    status: async () => (await get('status')).json(),
    media: async name => (await get('media/' + name)).blob(),
    step: async (visitId,confirm,cancel=false) => (await get('step',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({visitId,confirm,cancel})})).json()
  };
}

export class OfficeScene {
  constructor(view, service, onChange = () => {}) {
    this.view=view; this.service=service; this.onChange=onChange;
    this.phase='idle'; this.available=false; this.talking=false; this.generation=0; this.nextVisit=0;
  }
  prepare(onAuthorized) {
    this.preparation=this.load(onAuthorized);
    return this.preparation;
  }
  async load(onAuthorized) {
    const token=this.generation;
    try {
      const status=await this.service.status();
      if (!status.enabled || token!==this.generation) return false;
      this.syncClock(status);
      onAuthorized?.();
      await this.view.load(this.service);
      if (token!==this.generation) return false;
      this.available=true; this.showDesk(); this.onChange(); this.schedule(); return true;
    } catch { return false; }
  }
  syncClock(result) {
    if (Number.isFinite(result.remainingMs)) this.nextVisit=Math.max(this.nextVisit,Date.now()+Math.max(0,result.remainingMs));
  }
  remaining() { return Math.max(0,this.nextVisit-Date.now()); }
  setPhase(value) { this.phase=value; this.view.phase?.(value); this.onChange(); }
  showDesk() { if(this.available && this.phase==='idle' && !this.talking) this.view.deskPose(); }
  endAnswer() {
    if (!this.talking) return;
    this.talking=false; this.showDesk(); this.onChange();
  }
  cancelTimer() { clearTimeout(this.timer); this.timer=null; }
  idle() {
    if (this.reservation && !this.stepped) void this.service.step(this.reservation,false,true).catch(()=>{});
    this.reservation=null; this.atDesk=false;this.onVisitStarted=null;
    const release=this.afterReturn; this.afterReturn=null; this.visitFinished=null; clearTimeout(this.visitTimeout);
    ++this.generation; this.cancelTimer(); this.manual=false; this.stepped=false;
    this.view.stop(); this.setPhase('idle'); this.showDesk(); release?.();
  }
  close() { this.available=false; this.turn=null; this.idle(); this.view.destroy(); }
  hearing(id) {
    if (this.turn?.id===id) return;
    this.endAnswer();
    this.cancelTimer();
    // In the hands-on trial the first question can be asked during the silent close-up.
    const acceptingManual=this.phase==='hold' && this.manual && !this.afterReturn;
    // If the caller adds something while Rici is across the room, hear it from
    // there and keep the camera with her until she physically walks back.
    if (this.phase!=='idle' && !this.stepped && !acceptingManual) this.idle();
    if(!this.stepped)this.manual=acceptingManual;
    this.turn={id,hearing:true,text:'',endedAt:null,answered:false};
  }
  thinking(id, text) {
    if (!this.turn) this.hearing(id);
    if (this.turn.id!==id || this.turn.answered) return;
    this.turn.hearing=false; this.turn.endedAt??=Date.now();
    if (text) this.turn.text=text;
    this.schedule();
  }
  transcript(id,text) {
    if (this.turn?.id!==id || this.turn.answered || !text) return;
    this.turn.text=text; this.schedule();
  }
  schedule() {
    this.cancelTimer();
    if (this.controlled || !this.available || this.phase!=='idle' || !this.turn || this.turn.hearing ||
        this.turn.endedAt===null || this.turn.answered || !businessQuestion(this.turn.text)) return;
    const turn=this.turn;
    const delay=Math.max(0,this.remaining(),thinkBeat-(Date.now()-turn.endedAt));
    this.timer=setTimeout(()=>{if(this.turn===turn && !turn.answered) void this.begin(false);},delay);
  }
  async consult(id,onStarted) {
    if (!this.available && !(await this.preparation)) return;
    if (!this.available || this.turn?.id!==id) return;
    if (this.phase!=='idle' && !this.manual && !this.stepped) return;
    if (this.phase==='idle' && this.remaining()) return;
    if(this.visitFinished){if(this.phase!=='return')onStarted?.();return this.visitFinished;}
    const finished=this.visitFinished=new Promise(resolve=>{this.afterReturn=resolve;});
    // If a decoder stalls or the network disconnects, release the waiting turns.
    this.visitTimeout=setTimeout(()=>this.idle(),22000);
    if(this.phase==='idle'){this.onVisitStarted=onStarted;void this.begin(false);}
    else {onStarted?.();if(this.atDesk)this.returnToCaller();}
    return finished;
  }
  async begin(manual) {
    if (!this.available || this.phase!=='idle' || this.remaining()) return false;
    if (manual) this.view.unlock();
    this.cancelTimer(); this.manual=manual; this.stepped=false;
    const token=++this.generation, visit=crypto.randomUUID();
    this.setPhase('checking');
    try {
      // Reserve before the spoken cue so calls on two devices cannot both promise a visit.
      const result=await this.service.step(visit,false);
      if(token!==this.generation) {
        if(result.granted)void this.service.step(visit,false,true).catch(()=>{});
        return false;
      }
      if(!result.granted){this.syncClock(result);this.idle();return false;}
      this.reservation=visit;this.setPhase('cue');
      const started=this.onVisitStarted;this.onVisitStarted=null;started?.();
      await this.view.play('cue',0,()=>{},()=>void this.leave(token,visit));
      return token===this.generation;
    } catch { if(token===this.generation)this.idle();return false; }
  }
  async leave(token, visit) {
    if (token!==this.generation || this.phase!=='cue') return;
    try {
      this.setPhase('walking');
      await this.view.play('visit',0,()=>{
        if (token!==this.generation) return;
        this.stepped=true; this.reservation=null; this.nextVisit=Date.now()+cooldown; this.onChange();
        void this.service.step(visit,true).then(result=>this.syncClock(result)).catch(()=>{});
      },()=>this.hold(token), time=>{
        if (token===this.generation && time>=consultationStartsAt && this.phase==='walking') this.setPhase('hold');
      });
    } catch { if (token===this.generation) this.idle(); }
  }
  hold(token) {
    if (token!==this.generation) return;
    this.atDesk=true;this.setPhase('hold');
    if(this.afterReturn){this.returnToCaller();return;}
    void this.view.play('hold',0,()=>{},()=>this.hold(token)).catch(()=>{if(token===this.generation)this.idle();});
  }
  answer() {
    this.talking=true;this.view.speaking?.();
    if (this.turn) this.turn.answered=true;
    this.cancelTimer();
    if (this.phase==='idle') { this.view.stop(); this.onChange(); return; }
    if (this.controlled && this.afterReturn) return;
    if (this.phase==='return') return;
    if (!this.stepped) { this.idle(); return; }
    this.returnToCaller();
  }
  returnToCaller() {
    if(this.phase==='return')return;
    const token=++this.generation; this.manual=false; this.setPhase('return');
    void this.view.play('return',0,()=>{},()=>{if(token===this.generation)this.idle();}).catch(()=>{if(token===this.generation)this.idle();});
  }
  interrupted() { if(this.turn)this.turn.answered=true; this.cancelTimer(); this.endAnswer(); if(this.phase!=='idle')this.idle(); }
}

export class OfficeFilm {
  constructor(layer,visitButton) { this.layer=layer; this.visitButton=visitButton; this.clips={}; this.urls=[]; this.closed=false; }
  unlock() {
    try {
      const Audio=window.AudioContext||window.webkitAudioContext;
      if (!this.ctx && Audio) this.ctx=new Audio();
      if (this.ctx) { void this.ctx.resume().catch(()=>{}); void this.decode(); }
    } catch { /* Native video can use its own cue track. */ }
  }
  async decode() {
    if (!this.ctx || !this.voiceBlob || this.voice || this.decoding) return;
    this.decoding=true;
    try { this.voice=await this.ctx.decodeAudioData(await this.voiceBlob.arrayBuffer()); }
    catch {} finally { this.decoding=false; }
  }
  async load(service) {
    const names=['cue','visit','hold','return','voice'];
    const ids={cue:'anam-cue',visit:'anam-consult-visit',hold:'anam-consult-hold',return:'anam-consult-return',voice:'voice'};
    const lobby=document.getElementById('office-idle');
    if(lobby?.src)this.loadListener(lobby.src,lobby.poster);
    else void service.media('anam-listening-office').then(blob=>this.loadListener(blob)).catch(()=>{});
    this.unlock();
    const portrait=this.portrait=new OfficePortrait(this.layer,document.getElementById('avatar'),()=>this.showCaller());
    void portrait.start(service.media('anam-working-room'));
    if(this.visitButton) {
      const button=this.originalButton=document.createElement('button');
      button.type='button';button.className='secondary';button.textContent='Show original Anam';
      button.setAttribute('aria-controls','avatar');this.visitButton.after(button);
      button.onclick=()=>{
        this.original=!this.original;this.listenerFinished=true;
        button.textContent=this.original?'Show office view':'Show original Anam';
        this.showCaller();
      };
    }
    const blobs=await Promise.all(names.map(name=>service.media(ids[name])));
    if (this.closed) return;
    for (const [i,name] of names.entries()) {
      if (name==='voice') { this.voiceBlob=blobs[i]; continue; }
      const video=document.createElement('video'); video.preload='auto'; video.muted=true; video.playsInline=true;
      video.setAttribute('playsinline',''); video.setAttribute('aria-hidden','true'); video.hidden=true;
      video.src=URL.createObjectURL(blobs[i]); this.urls.push(video.src); this.clips[name]=video; this.layer.append(video); video.load();
    }
    await this.decode();
  }
  loadListener(source,poster) {
    if(this.closed)return;
    const video=this.listener=document.createElement('video');
    video.className='rici-office-listener';video.muted=video.defaultMuted=true;
    video.playsInline=true;video.setAttribute('playsinline','');video.setAttribute('aria-hidden','true');video.hidden=true;
    video.preload='auto';
    if(poster)video.poster=poster;
    if(typeof source==='string')video.src=source;
    else {video.src=URL.createObjectURL(source);this.urls.push(video.src);}
    const still=this.listenerFrame=document.createElement('canvas');
    still.className='rici-office-listener';still.hidden=true;still.setAttribute('aria-hidden','true');
    this.layer.before(still,video);
    const rememberFrame=()=>{
      if(this.closed || video.readyState<2 || !video.videoWidth)return;
      const width=Math.min(960,video.videoWidth),height=Math.round(width*video.videoHeight/video.videoWidth);
      if(still.width!==width || still.height!==height){still.width=width;still.height=height;}
      try {still.getContext('2d').drawImage(video,0,0,width,height);this.hasListenerFrame=true;}catch{}
    };
    this.refreshListener=()=>this.showCaller();
    video.onloadeddata=video.onplaying=()=>{rememberFrame();this.showCaller();};
    video.onended=()=>{rememberFrame();this.listenerFinished=true;this.showCaller();};
    document.addEventListener('pointerdown',this.refreshListener,{passive:true});
    document.addEventListener('visibilitychange',this.refreshListener);
    this.showCaller();
  }
  showCaller() {
    const atCaller=!this.closed && !document.hidden && this.layer.hidden;
    const mode=this.portrait?.mode || 'waiting',video=this.listener;
    const opening=this.listening && !this.listenerFinished;
    const wantListener=atCaller && !this.original && (mode==='waiting' || opening);
    const drawable=!!video && (video.readyState>=2 || (mode==='waiting' && !!video.poster));
    // A loop seek can briefly lower readyState on iPad. Keep a decoded shot
    // beneath the moving listener until the next frame is ready for display.
    const backed=!!this.hasListenerFrame;
    if(this.portrait?.canvas)this.portrait.canvas.hidden=!atCaller || this.original || mode!=='office' || (wantListener && (drawable || backed));
    if(!video)return;
    this.listenerFrame.hidden=!(wantListener && backed);
    video.hidden=!(wantListener && drawable);
    if(!wantListener){if(!video.paused)video.pause();return;}
    // Play the entrance once on a healthy call. During a missing or stalled
    // live picture keep this known-good moving shot until real pixels return.
    video.loop=!!this.listenerFinished;
    if(video.ended)video.currentTime=0;
    if(video.paused)void video.play().catch(()=>{});
  }
  phase(value){
    if(this.originalButton)this.originalButton.disabled=value!=='idle';
    if(!this.caption && !this.closed){
      this.caption=document.createElement('span');this.caption.className='rici-office-caption';
      this.caption.setAttribute('aria-hidden','true');this.layer.after(this.caption);
    }
    if(!this.caption)return;
    const words={cue:'One sec, let me consult with my boss.',hold:'Consulting with Ricardo'};
    this.caption.textContent=words[value]||'';this.caption.hidden=!words[value];
  }
  deskPose() {
    if(!this.layer.hidden)this.stop();
    this.listening=true;
    this.showCaller();
  }
  speaking() { this.listenerFinished=true;this.listening=false;this.showCaller(); }
  stop(keepPicture=false) {
    this.shot=(this.shot||0)+1;
    this.listening=false;
    if(this.voiceSource) { try { this.voiceSource.stop(); } catch {} this.voiceSource.disconnect(); this.voiceSource=null; }
    for(const video of Object.values(this.clips)) {
      video.onplaying=video.onended=video.ontimeupdate=video.onseeked=video.onloadedmetadata=null; video.pause(); video.muted=true; video.hidden=true;
    }
    this.activeClip=null;
    if(!keepPicture && this.bridge)this.bridge.hidden=true;
    this.layer.hidden=!keepPicture;
    this.showCaller();
  }
  holdLastFrame() {
    const source=this.activeClip || (this.listener && !this.listener.hidden && this.listener.readyState>=2?this.listener:null) ||
      (this.listenerFrame && !this.listenerFrame.hidden?this.listenerFrame:null) ||
      (this.portrait?.canvas && !this.portrait.canvas.hidden?this.portrait.canvas:this.portrait?.video);
    if(!source || (typeof source.readyState==='number' && source.readyState<2))return;
    if(!this.bridge){
      const canvas=this.bridge=document.createElement('canvas');
      canvas.className='rici-shot-bridge';canvas.width=960;canvas.height=540;
      canvas.setAttribute('aria-hidden','true');canvas.hidden=true;this.layer.append(canvas);
    }
    try{this.bridge.getContext('2d').drawImage(source,0,0,960,540);this.bridge.hidden=false;}catch{}
  }
  async play(name, from, began, ended, progress) {
    if(this.closed)throw Error('Call ended');
    // Keep the last displayed shot on screen until the next decoder presents a
    // frame. iPad may deliver "playing" before it has painted the new video.
    this.holdLastFrame();this.stop(true);
    if(name==='cue')this.listenerFinished=true;
    const video=this.activeClip=this.clips[name],shot=this.shot;
    this.layer.hidden=false; video.hidden=false;
    const separateVoice=name==='cue' && this.voice && this.ctx?.state==='running';
    video.muted=name!=='cue' || !!separateVoice; video.currentTime=from;
    video.onplaying=()=>{
      video.onplaying=null;
      const presented=()=>{if(this.shot===shot && this.bridge)this.bridge.hidden=true;};
      if(video.requestVideoFrameCallback)video.requestVideoFrameCallback(presented);else presented();
      if(separateVoice){ const source=this.ctx.createBufferSource(); source.buffer=this.voice; source.connect(this.ctx.destination); this.voiceSource=source; source.start(); }
      began();
    };
    video.onended=ended;
    if(progress) video.ontimeupdate=()=>progress(video.currentTime);
    try{await video.play();}
    catch(error){
      if(name!=='cue' || error.name!=='NotAllowedError' || video.muted)throw error;
      video.muted=true;await video.play();
    }
  }
  destroy() {
    this.closed=true;this.stop();this.portrait?.close();this.caption?.remove();this.bridge?.remove();this.originalButton?.remove();this.listenerFrame?.remove();
    if(this.listener){
      document.removeEventListener('pointerdown',this.refreshListener);document.removeEventListener('visibilitychange',this.refreshListener);
      this.listener.onloadeddata=this.listener.onplaying=this.listener.onended=null;this.listener.removeAttribute('src');this.listener.load();this.listener.remove();
    }
    for(const video of Object.values(this.clips)){video.removeAttribute('src');video.load();video.remove();}
    for(const url of this.urls)URL.revokeObjectURL(url);
    this.urls=[]; this.clips={}; this.voice=null; this.voiceBlob=null;
    if(this.ctx)void this.ctx.close().catch(()=>{});
  }
}
