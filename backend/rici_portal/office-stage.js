// Shared by the installed video-call portal and the private Live Convo web app.
import {OfficePortrait} from './office-portrait.js';
const cooldown = 180000;
const thinkBeat = 1300;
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
    const release=this.afterReturn; this.afterReturn=null; clearTimeout(this.visitTimeout);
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
    if (this.phase!=='idle' && !acceptingManual) this.idle();
    this.manual=acceptingManual; this.turn={id,hearing:true,text:'',endedAt:null,answered:false};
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
    if (this.phase!=='idle' && !this.manual) return;
    if (this.phase==='idle' && this.remaining()) return;
    return new Promise(resolve=>{
      this.afterReturn=resolve;
      // If a decoder stalls or the network disconnects, release this turn exactly once.
      this.visitTimeout=setTimeout(()=>this.idle(),22000);
      if(this.phase==='idle'){this.onVisitStarted=onStarted;void this.begin(false);}
      else {onStarted?.();if(this.atDesk)this.returnToCaller();}
    });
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
        if (token===this.generation && time>=0.875 && this.phase==='walking') this.setPhase('hold');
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
  constructor(layer) { this.layer=layer; this.clips={}; this.urls=[]; this.closed=false; }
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
    void service.media('anam-listening-office').then(blob=>this.loadListener(blob)).catch(()=>{});
    this.unlock();
    const portrait=this.portrait=new OfficePortrait(this.layer,document.getElementById('avatar'));
    void service.media('anam-working-room').then(blob=>portrait.start(blob)).catch(()=>{});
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
  loadListener(blob) {
    if(this.closed)return;
    const video=this.listener=document.createElement('video');
    video.className='rici-office-listener';video.muted=video.defaultMuted=true;video.loop=true;
    video.playsInline=true;video.setAttribute('playsinline','');video.setAttribute('aria-hidden','true');video.hidden=true;
    video.preload='auto';video.src=URL.createObjectURL(blob);this.urls.push(video.src);this.layer.before(video);
    this.resumeListener=()=>{
      if(this.listening && !this.tail && !this.closed && !document.hidden && video.paused)
        void video.play().catch(()=>{});
    };
    video.onplaying=()=>{if(this.listening && !this.closed){video.hidden=false;if(this.portrait)this.portrait.listening=true;}};
    document.addEventListener('pointerdown',this.resumeListener,{passive:true});
    this.visibility=()=>{if(document.hidden)video.pause();else this.resumeListener();};
    document.addEventListener('visibilitychange',this.visibility);
    this.resumeListener();
  }
  phase(value){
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
    // Let the last syllable finish on Anam before returning to the silent listening shot.
    if(this.finishSpeech){this.finishSpeech=false;clearTimeout(this.tail);this.tail=setTimeout(()=>{this.tail=null;this.resumeListener?.();},650);}
    else this.resumeListener?.();
  }
  speaking() { this.finishSpeech=true; }
  stop() {
    this.listening=false;
    if(this.portrait)this.portrait.listening=false;
    if(this.listener){this.listener.hidden=true;this.listener.pause();}
    if(this.voiceSource) { try { this.voiceSource.stop(); } catch {} this.voiceSource.disconnect(); this.voiceSource=null; }
    for(const video of Object.values(this.clips)) {
      video.onplaying=video.onended=video.ontimeupdate=video.onseeked=video.onloadedmetadata=null; video.pause(); video.muted=true; video.hidden=true;
    }
    this.layer.hidden=true;
  }
  async play(name, from, began, ended, progress) {
    this.stop(); if(this.closed) throw Error('Call ended');
    const video=this.clips[name];
    this.layer.hidden=false; video.hidden=false;
    const separateVoice=name==='cue' && this.voice && this.ctx?.state==='running';
    video.muted=name!=='cue' || !!separateVoice; video.currentTime=from;
    video.onplaying=()=>{
      video.onplaying=null;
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
    this.closed=true;clearTimeout(this.tail);this.stop();this.portrait?.close();this.caption?.remove();
    if(this.listener){
      document.removeEventListener('pointerdown',this.resumeListener);document.removeEventListener('visibilitychange',this.visibility);
      this.listener.onplaying=null;this.listener.removeAttribute('src');this.listener.load();this.listener.remove();
    }
    for(const video of Object.values(this.clips)){video.removeAttribute('src');video.load();video.remove();}
    for(const url of this.urls)URL.revokeObjectURL(url);
    this.urls=[]; this.clips={}; this.voice=null; this.voiceBlob=null;
    if(this.ctx)void this.ctx.close().catch(()=>{});
  }
}
