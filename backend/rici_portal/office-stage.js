// Shared by the installed video-call portal and the private Live Convo web app.
const cooldown = 180000;
const thinkBeat = 1300;
const business = /\b(business|compan(?:y|ies)|customer(?:s)?|client(?:s)?|revenue|sales|profit(?:s|able|ability)?|cash[ -]?flow|pricing|price|margin(?:s)?|budget(?:s|ing)?|costs?|market(?:ing)?|launch|rollout|sign[ -]?up|onboard(?:ing)?|free trial|conversion|retention|hiring|staff(?:ing)?|employees?|payroll|supplier|vendor|operations|contracts?|inventory|invoices?|churn|fundrais(?:e|ing)|investors?|break[ -]?even|subscription(?:s)?|acquisition|partnership|enterprises?|entreprise|negocio|ventas)\b/i;
const declines = /\b(?:don['’]?t|do not|no need to|without)\s+(?:go\s+)?(?:ask(?:ing)?|consult(?:ing)?|check(?:ing)?|visit(?:ing)?|talk(?:ing)?)\b/i;
export function businessQuestion(text) {
  return !declines.test(text) && (business.test(text) || /\b(?:consult|ask|check with)\s+(?:your\s+)?boss\b/i.test(text));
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
  async prepare() {
    const token=this.generation;
    try {
      const status=await this.service.status();
      if (!status.enabled || token!==this.generation) return false;
      this.syncClock(status);
      await this.view.load(this.service);
      if (token!==this.generation) return false;
      this.available=true; this.showDesk(); this.onChange(); this.schedule(); return true;
    } catch { return false; }
  }
  syncClock(result) {
    if (Number.isFinite(result.remainingMs)) this.nextVisit=Math.max(this.nextVisit,Date.now()+Math.max(0,result.remainingMs));
  }
  remaining() { return Math.max(0,this.nextVisit-Date.now()); }
  setPhase(value) { this.phase=value; this.onChange(); }
  showDesk() { if(this.available && this.phase==='idle' && !this.talking) this.view.deskPose(); }
  endAnswer() {
    if (!this.talking) return;
    this.talking=false; this.showDesk(); this.onChange();
  }
  cancelTimer() { clearTimeout(this.timer); this.timer=null; }
  idle() {
    if (this.reservation && !this.stepped) void this.service.step(this.reservation,false,true).catch(()=>{});
    this.reservation=null;
    ++this.generation; this.cancelTimer(); this.manual=false; this.stepped=false;
    this.view.stop(); this.setPhase('idle'); this.showDesk();
  }
  close() { this.available=false; this.turn=null; this.idle(); this.view.destroy(); }
  hearing(id) {
    if (this.turn?.id===id && this.turn.hearing) return;
    this.endAnswer();
    this.cancelTimer();
    // In the hands-on trial the first question can be asked during the silent close-up.
    if (this.phase!=='idle' && !(this.phase==='hold' && this.manual)) this.idle();
    this.manual=false; this.turn={id,hearing:true,text:'',endedAt:null,answered:false};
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
    if (!this.available || this.phase!=='idle' || this.remaining() || !this.turn || this.turn.hearing ||
        this.turn.endedAt===null || this.turn.answered || !businessQuestion(this.turn.text)) return;
    const turn=this.turn;
    this.timer=setTimeout(()=>{if(this.turn===turn && !turn.answered) void this.begin(false);},Math.max(0,thinkBeat-(Date.now()-turn.endedAt)));
  }
  async begin(manual) {
    if (!this.available || this.phase!=='idle' || this.remaining()) return false;
    if (manual) this.view.unlock();
    this.cancelTimer(); this.manual=manual; this.stepped=false;
    const token=++this.generation;
    this.setPhase('checking');
    try {
      const status=await this.service.status();
      if (token!==this.generation) return false;
      this.syncClock(status);
      if (!status.enabled || this.remaining()) { this.idle(); return false; }
      this.setPhase('cue');
      await this.view.play('cue',0,()=>{},()=>void this.leave(token));
      return token===this.generation;
    } catch { if (token===this.generation) this.idle(); return false; }
  }
  async leave(token) {
    if (token!==this.generation || this.phase!=='cue') return;
    const visit=crypto.randomUUID(); this.setPhase('claim');
    try {
      const result=await this.service.step(visit,false);
      if (token!==this.generation) { if(result.granted)void this.service.step(visit,false,true).catch(()=>{}); return; }
      if (!result.granted) { this.syncClock(result); this.idle(); return; }
      this.reservation=visit;
      this.setPhase('walking');
      await this.view.play('visit',0,()=>{
        if (token!==this.generation) return;
        this.stepped=true; this.reservation=null; this.nextVisit=Date.now()+cooldown; this.onChange();
        void this.service.step(visit,true).then(result=>this.syncClock(result)).catch(()=>{});
      },()=>this.hold(token), time=>{
        if (token===this.generation && time>=2.43 && this.phase==='walking') this.setPhase('hold');
      });
    } catch { if (token===this.generation) this.idle(); }
  }
  hold(token) {
    if (token!==this.generation) return;
    this.setPhase('hold');
    void this.view.play('visit',3.45,()=>{},()=>this.hold(token)).catch(()=>{if(token===this.generation)this.idle();});
  }
  answer() {
    this.talking=true;
    if (this.turn) this.turn.answered=true;
    this.cancelTimer();
    if (this.phase==='idle') { this.view.stop(); this.onChange(); return; }
    if (this.phase==='return') return;
    if (!this.stepped) { this.idle(); return; }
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
    const names=['cue','visit','return','voice'];
    const blobs=await Promise.all(names.map(name=>service.media(name)));
    if (this.closed) return;
    for (const [i,name] of names.entries()) {
      if (name==='voice') { this.voiceBlob=blobs[i]; continue; }
      const video=document.createElement('video'); video.preload='auto'; video.muted=true; video.playsInline=true;
      video.setAttribute('playsinline',''); video.setAttribute('aria-hidden','true'); video.hidden=true;
      video.src=URL.createObjectURL(blobs[i]); this.urls.push(video.src); this.clips[name]=video; this.layer.append(video); video.load();
    }
    const desk=this.clips.return.cloneNode(false);
    desk.muted=true; desk.playsInline=true; desk.hidden=true; this.clips.desk=desk; this.layer.append(desk); desk.load();
    await this.decode();
  }
  deskPose() {
    if (this.closed || this.showingDesk) return;
    const desk=this.clips.desk;
    if (!desk) return;
    this.stop(); this.showingDesk=true;
    const cue=()=>{
      desk.onloadedmetadata=null;
      if (!this.showingDesk) return;
      desk.onseeked=()=>{
        desk.onseeked=null;
        if (!this.showingDesk) return;
        desk.hidden=false; this.layer.hidden=false;
        void desk.play().catch(()=>{});
      };
      desk.currentTime=9;
    };
    if(desk.readyState>=1) cue(); else desk.onloadedmetadata=cue;
  }
  stop() {
    this.showingDesk=false;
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
    if(name==='return') video.ontimeupdate=()=>{if(video.currentTime>=7.08){video.ontimeupdate=video.onended=null; ended();}};
    else if(progress) video.ontimeupdate=()=>progress(video.currentTime);
    await video.play();
  }
  destroy() {
    this.closed=true; this.stop();
    for(const video of Object.values(this.clips)){video.removeAttribute('src');video.load();video.remove();}
    for(const url of this.urls)URL.revokeObjectURL(url);
    this.urls=[]; this.clips={}; this.voice=null; this.voiceBlob=null;
    if(this.ctx)void this.ctx.close().catch(()=>{});
  }
}
