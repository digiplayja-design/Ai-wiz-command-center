import {OfficeTurns} from './office-turns.js?voice=3';
import {ReplyAudio} from './reply-audio.js';
import {OfficeFilm, OfficeScene, officeService} from './office-stage.js?camera=3';

// The published iPad and Android shells already expose the call's status and final caller transcript.
// The authenticated video connection grants the office endpoint a short-lived, same-origin cookie.
export function addOfficeToCall(stage,channel,getReplyTrack) {
  const get=id=>document.getElementById(id);
  const controls=get('controls'), mute=get('mute'), status=get('status'), log=get('log');
  if (!controls || !mute || !status || !log) return;
  const layer=document.createElement('div'); layer.className='rici-office-film'; layer.hidden=true; stage.append(layer);
  const group=document.createElement('div'); group.className='rici-office-tools'; group.hidden=true;
  const button=document.createElement('button'); button.type='button'; button.className='secondary'; button.textContent='Try office visit';
  const note=document.createElement('span'); note.setAttribute('role','status'); group.append(button,note); controls.after(group);
  let scene=null, turns=null, backup=null, primedFilm=null, observer=null, timer=null, lastStatus='', lastUser='', talking=false, connected=false;
  get('start')?.addEventListener('click',()=>{
    if(connected)return;
    primedFilm?.destroy(); primedFilm=new OfficeFilm(layer,button); primedFilm.unlock();
  },{capture:true});
  function reflect() {
    group.hidden=!scene?.available;
    if(group.hidden)return;
    const seconds=Math.ceil(scene.remaining()/1000);
    button.disabled=scene.phase!=='idle' || seconds>0 || talking || lastStatus==='Hearing you' || lastStatus==='Thinking';
    const hint=scene.phase==='hold'&&scene.manual?'Ask Rici your business question now.':
      scene.phase==='cue'&&scene.manual?'Ask your question when Rici reaches Ricardo.':
      scene.phase==='cue'?'One sec, let me consult with my boss.':
      scene.phase==='hold'?'Rici is consulting with Ricardo.':scene.phase==='return'?'Rici is coming back to you.':scene.phase==='idle'&&seconds?'Next visit in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'';
    if(note.textContent!==hint)note.textContent=hint;
  }
  function readTurn() {
    if(!scene)return;
    const label=status.textContent.trim();
    const row=Array.from(log.children).reverse().find(row=>row.firstElementChild?.textContent==='You');
    const id=row?.dataset.id;
    const words=row?.lastElementChild?.textContent.trim();
    if(id && id!==lastUser) { lastUser=id; if(!scene.controlled)scene.hearing(id); }
    if(label!==lastStatus) {
      lastStatus=label;
      if(label==='Hearing you'){talking=false;if(id && !scene.controlled)scene.hearing(id);}
      else if(label==='Thinking'){talking=false;if(id && !scene.controlled)scene.thinking(id);}
      else if(label==='Rici is speaking'){talking=true;scene.answer();}
      else if(/listening|ready for your message/i.test(label)){talking=false;scene.endAnswer();}
      else if(/could not|failed|disconnected/i.test(label)){talking=false;scene.interrupted();}
    }
    if(!scene.controlled && id && words && words!=='Listening…') scene.transcript(id,words);
    reflect();
  }
  function detach(restore=false) {
    turns?.close(restore);turns=null;backup?.close();backup=null;
    observer?.disconnect(); observer=null; clearInterval(timer); timer=null;
    const old=scene; scene=null; old?.close(); group.hidden=true;
    lastStatus=''; lastUser=''; talking=false;
  }
  function update() {
    const active=!controls.hidden&&!mute.hidden;
    if(active===connected)return;
    connected=active; detach();
    if(!active)return;
    const current=scene=new OfficeScene(primedFilm || new OfficeFilm(layer,button),officeService('/api/live-convo/avatar-beta/office'),reflect);
    primedFilm=null;
    observer=new MutationObserver(readTurn);
    for(const node of [log,status])observer.observe(node,{childList:true,subtree:true,characterData:true});
    readTurn();
    turns=new OfficeTurns(current);
    void current.prepare(()=>{
      const track=getReplyTrack?.();
      const player=track && Array.from(document.querySelectorAll('audio')).find(a=>a.srcObject?.getAudioTracks().includes(track));
      if(player && current.view.ctx) {
        backup=new ReplyAudio(player,get('avatar'),current.view.ctx,()=>{const sound=get('sound');if(sound)sound.hidden=false;});
        backup.attach();turns.audio=backup;
      }
      turns?.attach(channel?.());
    }).then(enabled=>{
      if(scene!==current)return;
      if(!enabled){detach(true);return;}
      timer=setInterval(reflect,1000);readTurn();
    });
  }
  get('sound')?.addEventListener('click',event=>{
    if(!backup || backup.route==='avatar')return;
    event.stopImmediatePropagation();void backup.resume().then(()=>{get('sound').hidden=true;}).catch(()=>{get('sound').hidden=false;});
  },true);
  button.onclick=()=>{if(scene&&!button.disabled)void scene.begin(true);};
  const calls=new MutationObserver(update);
  for(const node of [controls,mute])calls.observe(node,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)scene?.interrupted();});
  window.addEventListener('pagehide',()=>{calls.disconnect();detach();primedFilm?.destroy();},{once:true}); update();
}
