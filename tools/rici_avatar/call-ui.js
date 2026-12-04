import {CallCamera} from './camera.js';
import markup from './ui.html';
import {createClient,AnamEvent} from '@anam-ai/js-sdk';
import {LiveCall} from './korlix-call.js';
export function mount(headers, autoStart = false){
document.body.innerHTML=markup;
const el=id=>document.getElementById(id);
const video=el('avatar'), status=text=>{el('status').textContent=text;};
let call=null,avatar=null,encoder=null,source=null,processor=null,silent=null;
let deadline=0,clock,sequence=false,lastSound=0,ignore=false,preroll=[],active=false,connectedTimer,allowRetry=true,ending=false;
const camera = new CallCamera(el('camera-view'),reason=>{
  controls();
  if(reason){call?.clearVision();cameraNote(reason);}
});
function cameraNote(message){el('camera-note').textContent=message;}
const cameraHelp='When your camera is on, Rici receives snapshots at connection and when you speak.';
function disableCamera(message){
  camera.stop();call?.clearVision();cameraNote(message||cameraHelp);
}

function rows(id,who,text,append=false){
  if(!id||!text)return;
  let row=Array.from(el('log').children).find(n=>n.dataset.id===id);
  if(!row){row=document.createElement('li');row.dataset.id=id;const name=document.createElement('strong');name.textContent=who;row.append(name,document.createElement('span'));el('log').append(row);}
  const body=row.lastChild;body.textContent=append?body.textContent+text:text;el('log').scrollTop=el('log').scrollHeight;
}
function endSequence(){if(sequence)encoder?.endSequence();sequence=false;preroll=[];}
function interrupt(){
  ignore=true;endSequence();avatar?.interruptPersona();
}
function capture(ctx,stream){
  source=ctx.createMediaStreamSource(stream);processor=new AudioWorkletNode(ctx,'rici-output');
  silent=ctx.createGain();silent.gain.value=0;source.connect(processor).connect(silent).connect(ctx.destination);
  processor.port.onmessage=({data})=>{
    if(!active||ignore||!encoder)return;
    const samples=new Int16Array(data);let max=0;for(const s of samples)max=Math.max(max,Math.abs(s));
    const now=performance.now();if(max>65)lastSound=now;
    if(!sequence){
      preroll.push(data);if(preroll.length>3)preroll.shift();
      if(max<=65)return;
      sequence=true;for(const previous of preroll)encoder.sendAudioChunk(previous);preroll=[];return;
    }
    encoder.sendAudioChunk(data);if(now-lastSound>360)endSequence();
  };
}
function controls(){
  el('start').hidden=!!call||!allowRetry||ending;
  el('camera').hidden=!active;
  el('camera-note').hidden=!active;
  el('camera').textContent=camera.starting?'Cancel camera':camera.stream?'Turn camera off':'Share my camera';
  el('camera').setAttribute('aria-pressed',String(!!camera.stream));
  el('camera-view').hidden=!camera.stream;
  el('controls').hidden=!call;el('mute').hidden=!active;
  el('mute').textContent=call?.muted?'Unmute mic':'Mute mic';
}
function finish(message){
  if(ending)return;ending=true;

  active=false;disableCamera(cameraHelp);allowRetry=true;clearTimeout(connectedTimer);clearInterval(clock);
  
  try{endSequence();}catch{}encoder=null;
  processor?.disconnect();source?.disconnect();silent?.disconnect();
  if(processor)processor.port.onmessage=null;
  processor=source=silent=null;
  const current=call;call=null;current?.end(message);
  const provider=avatar;avatar=null;if(provider)Promise.resolve(provider.stopStreaming()).catch(()=>{});
  video.pause();video.srcObject=null;el('sound').hidden=true;el('time').textContent='';el('log').setAttribute('aria-label','Conversation');
  status(message);ending=false;controls();
}
function tick(){
  const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));
  el('time').textContent=Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
  if(!left)finish('Your avatar call has ended.');
}
async function sound(){video.muted=false;try{await video.play();el('sound').hidden=true;}catch{el('sound').hidden=false;}}
async function joinAvatar(current){
  status('Connecting Rici’s face and voice…');
  if(current!==call)return;
  if(!current.avatarToken)throw Error('The avatar beta is unavailable for this account.');
  avatar=createClient(current.avatarToken,{disableInputAudio:true,metrics:{disableClientMetrics:true}});
  const provider=avatar;
  const event=name=>new Promise(resolve=>provider.addListener(name,resolve));
  provider.addListener(AnamEvent.CONNECTION_CLOSED,()=>{if(call===current)finish(active?'The avatar connection ended.':'Rici’s avatar did not connect. Try again.');});
  connectedTimer=setTimeout(()=>{if(call===current)finish('Rici’s video did not arrive. You can try again.');},35000);
  const [a,v]=await Promise.all([event(AnamEvent.AUDIO_STREAM_STARTED),event(AnamEvent.VIDEO_STREAM_STARTED),event(AnamEvent.SESSION_READY),event(AnamEvent.VIDEO_PLAY_STARTED),provider.streamToVideoElement('avatar')]);
  if(current!==call)return;
  clearTimeout(connectedTimer);
  video.srcObject=new MediaStream([v.getVideoTracks()[0],a.getAudioTracks()[0]]);
  encoder=provider.createAgentAudioInputStream({encoding:'pcm_s16le',sampleRate:current.ctx.sampleRate,channels:1});
  if(current!==call)return;
  await current.connected();
  if(current!==call)return;
  deadline=current.started+Math.min(180,current.seconds)*1000;clock=setInterval(tick,250);tick();if(current!==call)return;
  active=true;ignore=false;current.stream?.getAudioTracks().forEach(t=>t.enabled=true);
  if(camera.stream)current.shareFrame();
  void sound();controls();status('Rici is listening. Ask her “How are you?”');
}
async function start(){
  if(call||ending)return;
  if(!navigator.mediaDevices?.getUserMedia||!window.AudioWorkletNode){status('Open the private page in Safari or Chrome with microphone access.');return;}
  el('log').replaceChildren();video.muted=true;
  const current=new LiveCall('/api/live-convo',{...headers,'x-korlix-rici-avatar':'1','x-korlix-video-meter':'monthly-v1'},{output:capture,attachCamera:stream=>camera.start(stream),frame:max=>camera.snapshot(max),frameSeen:()=>cameraNote('Camera on · Rici received your latest snapshot.'),cameraError:disableCamera,profileReady:()=>joinAvatar(current).catch(err=>{if(current===call)finish(err.message);}),
    line:rows,controls,note:msg=>{if(active)status(msg);},status:msg=>{if(active)status(msg);},
    listening:interrupt,replyStarted:()=>{ignore=false;},replyStopped:type=>{if(active&&type==='output_audio_buffer.cleared')interrupt();},
    ended:msg=>{if(call===current)finish(msg);}});
  call=current;controls();status('Starting your front camera and microphone…');
  try{await current.start(true,true);}catch(err){if(current===call)finish(err.name==='NotAllowedError'?'Allow camera and microphone access in Settings to make a video call. You can also use Live Convo Audio.':err.message);}
}
el('camera').onclick=async()=>{
  if(camera.stream||camera.starting){disableCamera('Camera off. '+cameraHelp);return;}
  const current=call;if(!current?.ready)return;
  cameraNote('Waiting for camera access…');
  try{
    if(await camera.start()&&call===current&&!current.done){
      cameraNote('Camera on · Preparing your first snapshot.');
      if(!current.shareFrame())cameraNote('Camera on · Your next turn will share a snapshot.');
    }
  }catch(e){if(call===current)cameraNote(e.message);}
};

cameraNote(cameraHelp);
el('start').onclick=start;el('end').onclick=()=>finish('Call ended.');el('sound').onclick=sound;
el('mute').onclick=()=>{call?.toggleMic();controls();};
document.addEventListener('visibilitychange',()=>{if(document.hidden&&call)finish('Call ended.');});
window.addEventListener('pagehide',()=>{if(call)finish('Call ended.');});

controls();
if(autoStart)void start();
}
