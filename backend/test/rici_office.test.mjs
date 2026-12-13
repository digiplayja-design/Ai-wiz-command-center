import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OfficeFilm, OfficeScene, businessQuestion} from '../rici_portal/office-stage.js';
import {OfficeTurns} from '../rici_portal/office-turns.js';
import {ReplyAudio} from '../rici_portal/reply-audio.js';
import {officeAccess, mountOfficeRoutes} from '../rici_portal/office_routes.mjs';
import {cutStudioBackdrop, hasPictureDetail, matchesForeground, OfficePortrait} from '../rici_portal/office-portrait.js';

const drain=()=>new Promise(resolve=>setImmediate(resolve));
function fixture() {
  const clips=[], steps=[];
  const view={load:async()=>{},unlock(){},destroy(){},deskPose(){this.desk=true;},stop(){this.current=null;this.desk=false;},
    async play(name,from,began,ended,progress){this.current={name,from,began,ended,progress};clips.push(name);began();}};
  const service={status:async()=>({enabled:true,remainingMs:0}),step:async(...args)=>{steps.push(args);return {granted:true,remainingMs:180000};}};
  return {view,service,clips,steps,scene:new OfficeScene(view,service)};
}

test('business topics and explicit opt-out',()=>{
  assert(businessQuestion('Should we simplify sign-up or extend the free trial?'));
  assert(businessQuestion('Can you consult your boss about this?'));
  assert(!businessQuestion('How are you today?'));assert(!businessQuestion('Do not consult your boss about our budget.'));
});
test('both desks appear while listening and the real face speaks during ordinary replies',async()=>{
  const {scene,view}=fixture();await scene.prepare();assert.equal(view.desk,true);
  scene.answer();assert.equal(view.desk,false);scene.endAnswer();assert.equal(view.desk,true);
  scene.close();assert.equal(view.desk,false);
});
test('compositing preserves the received face and clothing and declines a different backdrop',()=>{
  const w=100,h=80, pixels=new Uint8ClampedArray(w*h*4);
  const at=(x,y)=>(y*w+x)*4, read=(x,y)=>[...pixels.slice(at(x,y),at(x,y)+4)];
  for(let i=0;i<pixels.length;i+=4)pixels.set([223,212,198,255],i);
  for(let y=10;y<h;y++)for(let x=33;x<67;x++)pixels.set([106,65,43,255],at(x,y));
  pixels.set([223,212,198,255],at(50,34));
  pixels.set([222,211,197,255],at(40,34));
  pixels.set([226,215,200,255],at(61,34));
  pixels.set([223,212,198,255],at(50,64));
  assert(cutStudioBackdrop(pixels,w,h));
  assert.equal(read(4,42)[3],0);assert.deepEqual(read(41,40),[106,65,43,255]);
  assert.deepEqual(read(50,34),[223,212,198,255]);assert.deepEqual(read(50,64),[223,212,198,255]);
  assert.deepEqual(read(40,34),[222,211,197,255]);assert.deepEqual(read(61,34),[226,215,200,255]);
  const different=new Uint8ClampedArray(w*h*4).fill(88);
  assert.equal(cutStudioBackdrop(different,w,h),null);assert(different.every(v=>v===88));
});
test('a blank Anam frame with only a provider mark cannot cover Rici with the room',()=>{
  const w=160,h=96;
  for(const backdrop of [[229,218,204],[12,12,12]]) {
    const frame=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
      const mark=x>143 && x%4<2 && y>86 && y<92;
      frame.set(mark?[31,28,25,255]:[...backdrop,255],(y*w+x)*4);
    }
    assert.equal(hasPictureDetail(frame,w,h),false);
    assert.equal(cutStudioBackdrop(frame,w,h),null);
  }
  const shifted=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)
    shifted.set(x>102 && x<136 && y>8?[86,50,34,255]:[229,218,204,255],(y*w+x)*4);
  const matte=cutStudioBackdrop(shifted,w,h);
  assert(matte.center>.72 && matte.center<.77);
});
test('a drawn desk fails the outgoing picture check even when the source matte succeeded',()=>{
  const raster=(width,height,rgb)=>{
    const data=new Uint8ClampedArray(width*height*4);
    for(let i=0;i<data.length;i+=4)data.set([...rgb,255],i);
    return {width,height,data};
  };
  const subject=raster(100,90,[135,82,57]);
  assert(matchesForeground(raster(12,300,[140,85,60]),subject,-111,0,6));
  assert(!matchesForeground(raster(12,300,[67,35,21]),subject,-111,0,6));
});
test('a decoder delay between desk shots never exposes the caller-facing video',async t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'document'),sampled=[];
  const canvas={setAttribute(){},getContext:()=>({drawImage:frame=>sampled.push(frame)})};
  Object.defineProperty(globalThis,'document',{value:{createElement:()=>canvas},configurable:true});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'document',old);else delete globalThis.document;});
  const makeClip=()=>({readyState:3,paused:true,play(){this.paused=false;return Promise.resolve();},
    pause(){this.paused=true;},requestVideoFrameCallback(cb){this.present=cb;}});
  const film=new OfficeFilm({hidden:true,append(){}}),visit=makeClip(),hold=makeClip(),back=makeClip();
  film.clips={visit,hold,return:back};
  const noop=()=>{};
  await film.play('visit',0,noop,noop);visit.onplaying();
  await film.play('hold',0,noop,noop);hold.onplaying();
  assert.equal(sampled.at(-1),visit);assert.equal(canvas.hidden,false);
  visit.present();assert.equal(canvas.hidden,false);assert.equal(film.layer.hidden,false);
  hold.present();assert.equal(canvas.hidden,true);
  await film.play('return',0,noop,noop);assert.equal(sampled.at(-1),hold);assert.equal(canvas.hidden,false);
  back.onplaying();back.present();assert.equal(canvas.hidden,true);assert.equal(film.layer.hidden,false);
});
test('the working room loops silently, resumes after a pause, and releases its movie on hang-up',async t=>{
  const parents=new Map(),elements=[];
  const doc=new EventTarget();doc.hidden=false;
  doc.createElement=tag=>{
    const el={tag,paused:true,setAttribute(){},getContext:()=>({}),remove(){this.removed=true;},
      removeAttribute(key){delete this[key];},load(){},pause(){this.paused=true;},async play(){this.paused=false;}};
    elements.push(el);return el;
  };
  for(const [key,value] of Object.entries({document:doc,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}})){
    parents.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
    Object.defineProperty(globalThis,key,{value,configurable:true});
  }
  t.after(()=>{for(const [key,descriptor] of parents){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
  const portrait=new OfficePortrait({before(){}},{});
  await portrait.start(new Blob(['room'],{type:'video/mp4'}));
  const room=elements[0],url=room.src;
  assert.equal(room.tag,'video');assert(room.muted && room.loop && room.playsInline && !room.paused);
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert(room.paused);
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));assert(!room.paused);
  room.pause();doc.dispatchEvent(new Event('pointerdown'));assert(!room.paused);
  portrait.close();assert(room.paused && room.removed && !room.src);
  await assert.rejects(fetch(url));
  doc.dispatchEvent(new Event('pointerdown'));assert(room.paused);
});
test('listening, speaking and recovery keep a visible Rici until a usable live frame arrives',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document'),doc=new EventTarget();
  const video={paused:true,readyState:3,videoWidth:960,videoHeight:540,ended:false,setAttribute(){},async play(){this.paused=false;},
    pause(){this.paused=true;},load(){},remove(){},removeAttribute(){}};
  const underlay={setAttribute(){},getContext:()=>({drawImage(){}}),remove(){}};
  doc.createElement=tag=>tag==='canvas'?underlay:video;
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;});
  const film=new OfficeFilm({before(){},hidden:true});
  const portrait=film.portrait={mode:'waiting',canvas:{hidden:true},close(){}};
  film.deskPose();film.loadListener(new Blob(['listen']));video.onplaying();
  assert.equal(video.hidden,false);assert.equal(video.paused,false);
  video.paused=video.ended=true;video.onended();video.ended=false;
  assert.equal(video.loop,true);assert.equal(video.hidden,false);assert.equal(video.paused,false);
  video.readyState=1;film.speaking();film.stop();assert.equal(video.hidden,true);
  assert.equal(underlay.hidden,false);assert.equal(portrait.canvas.hidden,true);
  video.readyState=3;video.onplaying();assert.equal(video.hidden,false);
  portrait.mode='office';film.showCaller();assert.equal(video.hidden,true);assert.equal(video.paused,true);
  assert.equal(portrait.canvas.hidden,false);
  film.deskPose();assert.equal(video.hidden,true);
  portrait.mode='waiting';film.showCaller();assert.equal(video.hidden,false);assert.equal(video.paused,false);
  assert.equal(portrait.canvas.hidden,true);
  portrait.mode='native';film.showCaller();assert.equal(video.hidden,true);assert.equal(portrait.canvas.hidden,true);
  portrait.mode='waiting';film.layer.hidden=false;film.showCaller();assert.equal(video.hidden,true);
  film.destroy();
});
test('unmanaged calls cancel unstarted fallback visits and ignore unrelated turns',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const {scene,clips}=fixture();await scene.prepare();
  scene.hearing('a');scene.thinking('a','Should we change our pricing?');t.mock.timers.tick(350);scene.answer();
  t.mock.timers.tick(2000);await drain();assert.deepEqual(clips,[]);
  scene.hearing('b');scene.thinking('b','Hello there');t.mock.timers.tick(1800);await drain();assert.deepEqual(clips,[]);
  scene.hearing('c');scene.thinking('c');scene.transcript('b','change the budget');t.mock.timers.tick(2000);await drain();assert.deepEqual(clips,[]);
  scene.transcript('c','How should my business price the subscription?');t.mock.timers.tick(1);await drain();assert.deepEqual(clips,['cue']);scene.close();
});
test('the first real step starts the lock; a silent consultation returns and a follow-up stays put',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const {view,scene,clips,steps}=fixture();await scene.prepare();await scene.begin(true);assert.equal(scene.remaining(),0);
  await view.current.ended();await drain();assert.deepEqual(clips,['cue','visit']);assert.equal(steps.length,2);assert.equal(steps[0][0],steps[1][0]);assert.equal(steps[1][1],true);
  view.current.progress(1.9);assert.equal(scene.phase,'walking');view.current.progress(2.6);assert.equal(scene.phase,'hold');
  scene.hearing('q');scene.thinking('q','Help with our pricing.');scene.answer();
  assert.deepEqual(clips,['cue','visit','return']);view.current.ended();scene.hearing('f');scene.thinking('f','What about sales?');
  t.mock.timers.tick(179999);await drain();assert.equal(await scene.begin(true),false);
  t.mock.timers.tick(1);await scene.begin(true);assert.equal(clips.at(-1),'cue');scene.close();
});
test('interrupting before the first step releases a late reservation',async()=>{
  const {scene,service}=fixture();const commands=[];let allow;
  service.step=(id,confirm,cancel)=>{ commands.push({id,confirm,cancel});return cancel?Promise.resolve({released:true}):new Promise(resolve=>allow=resolve); };
  await scene.prepare();const begun=scene.begin(true);scene.hearing('interruption');allow({granted:true,remainingMs:180000});await begun;await drain();
  assert.equal(scene.remaining(),0);assert.equal(scene.phase,'idle');assert.equal(commands[1].cancel,true);assert.equal(commands[0].id,commands[1].id);scene.close();
});
test('interruptions, failed media and ending the call cannot restart stale footage',async()=>{
  const {view,scene,clips}=fixture();await scene.prepare();await scene.begin(true);const old=view.current.ended;
  scene.hearing('interruption');old();await drain();assert.deepEqual(clips,['cue']);
  view.play=async()=>{throw Error('Playback blocked');};assert.equal(await scene.begin(true),false);assert.equal(scene.phase,'idle');
  scene.close();assert.equal(await scene.begin(true),false);
});
test('office access is short-lived, scoped to media and bound to an authenticated connection',()=>{
  const user='12345678-00aa-40bb-90cc-1234567890ff';let at=1800000000000;
  const access=officeAccess('test-only-key',()=>at);let cookie;const res={cookie:(name,value,options)=>{cookie={name,value,options};}};
  access.connected(res,user);assert(cookie.options.httpOnly && cookie.options.secure && cookie.options.sameSite==='strict');
  assert.equal(cookie.options.path,'/api/live-convo/avatar-beta/office');
  const request=v=>({get:()=>cookie.name+'='+v});assert.equal(access.read(request(cookie.value)),user);
  assert.equal(access.read(request(cookie.value.replace('12345678','22345678'))),null);
  at+=210001;assert.equal(access.read(request(cookie.value)),null);
});
test('private media is checked for each request, even after a clip has been cached',async()=>{
  const handlers=new Map();const app={use(){},get:(p,fn)=>handlers.set(p,fn),post:(p,fn)=>handlers.set(p,fn)};
  let active=true,reads=0;const db={from(table){const chain={select(){return this;},eq(){return this;},async maybeSingle(){return {data:active?{user_id:'tester'}:null};},async order(){reads++;return {data:[{part:0,payload:Buffer.from('film').toString('base64')}]};}};return chain;}};
  mountOfficeRoutes(app,{database:db,requireUser:async()=>({id:'tester'}),access:{read:()=>null}});
  const handler=handlers.get('/api/live-convo/avatar-beta/office/media/:clip');const req={params:{clip:'visit'},get:k=>k==='Authorization'?'test':null};
  const res={type(value){this.mime=value;return this;},send:v=>v,sendStatus:s=>s};
  assert.equal((await handler(req,res)).toString(),'film');
  req.params.clip='anam-working-room';assert.equal((await handler(req,res)).toString(),'film');assert.equal(res.mime,'video/mp4');
  active=false;assert.equal(await handler(req,res),404);assert.equal(reads,2);
});

function joined(f, completeDraft=true) {
  const messages=[];
  const channel=new EventTarget();channel.readyState='open';
  channel.send=str=>{
    const msg=JSON.parse(str);messages.push(msg);
    if(msg.response?.metadata?.korlix_office_stage==='prepare')queueMicrotask(()=>{
      event({type:'response.created',response:{id:'draft',metadata:msg.response.metadata}});
      if(!completeDraft)return;
      event({type:'response.done',response:{id:'draft',metadata:msg.response.metadata,status:'completed',output:[
        {type:'function_call',name:'prepare_office_reply',call_id:'draft_result',arguments:'{"answer":"Try simplifying sign-up first."}'}
      ]}});
    });
  };
  const event=e=>channel.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(e)}));
  const control=new OfficeTurns(f.scene);control.attach(channel);
  event({type:'session.updated',session:{audio:{input:{turn_detection:{create_response:false}}},tools:[]}});
  const ask=(id,text)=>{
    event({type:'input_audio_buffer.speech_started',item_id:id});
    event({type:'input_audio_buffer.speech_stopped',item_id:id});
    event({type:'input_audio_buffer.committed',item_id:id});
    event({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text});
  };
  return {control,event,ask,replies:()=>messages.filter(x=>x.type==='response.create' && x.response?.metadata?.korlix_office_stage!=='prepare'),messages};
}
test('a spoken business decision automatically completes the visit before any answer and respects the rolling three minutes',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();await f.scene.prepare();const call=joined(f);
  call.ask('first','Should I hire a second employee or double my marketing budget?');
  await drain();assert.deepEqual(f.clips,['cue']);assert.equal(call.replies().length,0);
  const draft=call.messages.find(x=>x.response?.metadata?.korlix_office_stage==='prepare');
  assert.deepEqual(draft.response.output_modalities,['text']);assert.equal(draft.response.tool_choice,'required');
  const result=call.messages.find(x=>x.item?.type==='function_call_output' && x.item.call_id==='draft_result');
  assert.equal(JSON.parse(result.item.output).answer,'Try simplifying sign-up first.');
  f.view.current.ended();await drain();f.view.current.progress(3);
  assert.equal(f.scene.phase,'hold');assert.equal(call.replies().length,0);
  f.view.current.ended();await drain();assert.equal(f.scene.phase,'return');assert.equal(call.replies().length,0);
  f.view.current.ended();await drain();assert.equal(call.replies().length,1);assert.equal(f.scene.phase,'idle');
  t.mock.timers.tick(170000);call.ask('quick','What about our pricing?');await drain();
  assert.deepEqual(f.clips,['cue','visit','return']);assert.equal(call.replies().length,2);
  t.mock.timers.tick(10000);call.ask('again','Which option would you recommend?');await drain();
  assert.deepEqual(f.clips,['cue','visit','return','cue']);assert.equal(call.replies().length,2);
  call.control.close();f.scene.close();
});
test('a delayed private draft releases exactly one spoken answer after the return',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();await f.scene.prepare();const call=joined(f,false);
  call.ask('long','Should we hire another employee or invest in marketing?');await drain();
  for(let i=0;i<3;i++){f.view.current.ended();await drain();}
  assert.equal(f.scene.phase,'idle');assert.equal(call.replies().length,0);
  t.mock.timers.tick(16000);
  assert(call.messages.some(x=>x.type==='response.cancel' && x.response_id==='draft'));
  call.event({type:'response.done',response:{id:'draft',status:'cancelled',output:[],metadata:{korlix_office_turn:'long',korlix_office_stage:'prepare'}}});
  assert.equal(call.replies().length,1);
  call.control.close();f.scene.close();
});
test('a caller adding a detail at the desk keeps the same shot through the return and gets one reply',async()=>{
  const f=fixture();await f.scene.prepare();const call=joined(f);
  call.ask('first','Should we simplify our pricing tiers?');await drain();
  f.view.current.ended();await drain();const shot=f.view.current;
  shot.progress(4);assert.equal(f.scene.phase,'hold');
  call.ask('detail','Most of them use the free trial.');await drain();
  assert.equal(f.view.current,shot);assert.equal(f.scene.phase,'hold');
  f.scene.answer();assert.equal(f.view.current,shot);
  assert.equal(call.replies().length,0);
  shot.ended();await drain();assert.equal(f.scene.phase,'return');
  call.ask('last','And they usually use an iPad.');await drain();
  assert.equal(f.scene.phase,'return');assert.equal(call.replies().length,0);
  f.view.current.ended();await drain();assert.equal(f.scene.phase,'idle');
  assert.deepEqual(f.clips,['cue','visit','return']);
  assert.deepEqual(call.replies().map(x=>x.response.metadata.korlix_office_turn),['last']);
  call.control.close();f.scene.close();
});
test('a model-requested consultation on an implicit decision finishes before the spoken reply',async()=>{
  const f=fixture();await f.scene.prepare();const c=joined(f);
  c.ask('choice','I have two offers in hand and both have strings attached.');await drain();
  assert(c.replies()[0].response.tools.some(x=>x.name==='consult_ricardo'));
  c.event({type:'response.done',response:{status:'completed',metadata:{korlix_office_turn:'choice'},output:[{type:'function_call',name:'consult_ricardo',call_id:'tool_1'}]}});
  await drain();assert.equal(f.scene.phase,'cue');
  for(const phase of ['walking','return','idle']){f.view.current.ended();await drain();assert.equal(f.scene.phase,phase);}
  assert.equal(c.replies().length,2);assert.equal(c.replies()[1].response.tools,undefined);
  assert(c.messages.some(m=>m.item?.type==='function_call_output'&&m.item.call_id==='tool_1'));
  c.control.close();f.scene.close();
});
test('typed business questions, interruptions and pending media never leak a stale reply',async()=>{
  const f=fixture();let loaded;f.view.load=()=>new Promise(resolve=>loaded=resolve);
  const prep=f.scene.prepare();await drain();const c=joined(f);
  assert(c.control.typed('slow','Compare the two pricing tiers.'));assert.equal(c.replies().length,0);
  c.ask('new','Hello');await drain();assert.equal(c.replies().length,1);
  loaded();await prep;await drain();assert.deepEqual(f.clips,[]);
  c.ask('third','Should we change the free trial?');await drain();assert.equal(f.scene.phase,'cue');
  c.ask('interrupt','Thanks');await drain();assert.equal(f.scene.phase,'idle');assert.equal(f.steps.filter(a=>a[2]).length,1);
  assert.deepEqual(c.replies().map(x=>x.response.metadata.korlix_office_turn),['new','interrupt']);
  c.control.close();f.scene.close();
});
test('a missing transcription gets one reply; an opt-out or denied reservation skips the scene',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();f.service.step=async()=>({granted:false,remainingMs:180000});await f.scene.prepare();const c=joined(f);
  c.event({type:'input_audio_buffer.committed',item_id:'unknown'});t.mock.timers.tick(1500);await drain();
  c.event({type:'conversation.item.input_audio_transcription.completed',item_id:'unknown',transcript:'Help with our sales.'});await drain();
  c.ask('skip','Do not consult your boss about my payroll.');c.ask('taken','Should we raise our prices?');await drain();
  assert.deepEqual(c.replies().map(m=>m.response.metadata.korlix_office_turn),['unknown','skip','taken']);
  assert.deepEqual(f.clips,[]);assert.equal(f.scene.remaining(),180000);c.control.close();f.scene.close();
});

test('a deep turn that is still pending when the interval expires visits at the boundary',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();await f.scene.prepare();f.scene.nextVisit=Date.now()+2500;const c=joined(f);
  c.ask('pending','What pricing strategy should we use?');
  c.event({type:'response.created',response:{id:'only-this-reply',metadata:{korlix_office_turn:'pending'}}});
  t.mock.timers.tick(2499);await drain();assert.deepEqual(f.clips,[]);
  t.mock.timers.tick(1);await drain();assert.equal(f.scene.phase,'cue');
  assert(c.messages.some(m=>m.type==='response.cancel'&&m.response_id==='only-this-reply'));
  c.event({type:'response.done',response:{id:'only-this-reply',status:'cancelled',metadata:{korlix_office_turn:'pending'},output:[]}});
  for(let i=0;i<3;i++){f.view.current.ended();await drain();}
  assert.equal(c.replies().length,2);c.control.close();f.scene.close();
});

test('a finalized audio item or transcript starts one audible reply without a separate commit',async()=>{
  const f=fixture();await f.scene.prepare();const c=joined(f);
  c.event({type:'conversation.item.done',item:{type:'message',role:'user',id:'spoken',content:[{type:'input_audio',transcript:'Can you hear me?'}]}});
  c.event({type:'conversation.item.input_audio_transcription.completed',item_id:'spoken',transcript:'Can you hear me?'});
  c.event({type:'input_audio_buffer.committed',item_id:'spoken'});
  await drain();
  assert.equal(c.replies().length,1);
  assert.deepEqual(c.replies()[0].response.output_modalities,['audio']);
  c.event({type:'conversation.item.input_audio_transcription.completed',item_id:'second',transcript:'Hello again.'});
  c.event({type:'conversation.item.input_audio_transcription.completed',item_id:'spoken',transcript:'Can you hear me?'});
  await drain();assert.deepEqual(c.replies().map(m=>m.response.metadata.korlix_office_turn),['spoken','second']);
  c.control.close();f.scene.close();
});
test('a stopped voice turn survives a missing commit and excludes camera or typed items',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();await f.scene.prepare();const c=joined(f);
  c.event({type:'conversation.item.added',item:{type:'message',role:'user',id:'photo',content:[{type:'input_image'}]}});
  c.event({type:'input_audio_buffer.speech_stopped',item_id:'voice'});
  t.mock.timers.tick(1350);await drain();assert.equal(c.replies().length,1);
  c.event({type:'input_audio_buffer.committed',item_id:'voice'});await drain();assert.equal(c.replies().length,1);
  c.control.close();f.scene.close();
});
test('a rejected optional tool request retries once for the same caller and a text-only completion cannot loop',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f=fixture();await f.scene.prepare();const c=joined(f);
  c.ask('mic','I have two offers in hand.');await drain();
  const [request]=c.replies();assert(request.response.tools && request.event_id);
  c.event({type:'error',error:{event_id:request.event_id,code:'invalid_request_error'}});
  t.mock.timers.tick(351);await drain();
  assert.equal(c.replies().length,2);assert.equal(c.replies()[1].response.tools,undefined);
  c.event({type:'response.done',response:{metadata:{korlix_office_turn:'mic'},status:'completed',output:[]}});
  await drain();assert.equal(c.replies().length,2);
  c.control.close();f.scene.close();
});
test('thin curls keep their ink while studio-colored pockets between the curls and jaw are transparent',()=>{
  const w=200,h=130,data=new Uint8ClampedArray(w*h*4),at=(x,y)=>(w*y+x)*4;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)data.set([232,218,205,255],at(x,y));
  for(let y=7;y<h;y++)for(let x=65;x<=134;x++)data.set([142,82,50,255],at(x,y));
  for(let y=35;y<82;y++)for(const x of [53,54,145,146])data.set([49,35,33,255],at(x,y));
  for(const [x,y] of [[86,50],[103,50],[92,106]])data.set([232,218,205,255],at(x,y));
  const m=cutStudioBackdrop(data,w,h);assert(m);assert.equal(m.watermark,false);
  for(const x of [58,140])assert.equal(data[at(x,59)+3],0);
  for(const x of [53,54,145,146])assert.equal(data[at(x,59)+3],255);
  for(const [x,y] of [[86,50],[103,50],[92,106]])assert.deepEqual([...data.slice(at(x,y),at(x,y)+4)],[232,218,205,255]);
});

function replySpeakers() {
  const element=muted=>({muted,paused:false,play:async()=>{},srcObject:{getAudioTracks:()=>[{}]}});
  function node() {
    return {connect(next){return next;},disconnect(){this.disconnected=true;},gain:{value:0},delayTime:{value:0},
      level:0,getFloatTimeDomainData(buffer){buffer.fill(this.level);}};
  }
  const context={currentTime:0,state:'running',destination:node(),createMediaStreamSource:node,createGain:node,
    createDelay:node,createAnalyser:node,resume:async()=>{}};
  const audio=new ReplyAudio(element(true),element(false),context);
  audio.attach();return audio;
}
test('original voice waits for the avatar, survives a silent return and flushes on barge-in',()=>{
  const audio=replySpeakers();
  try{
    audio.expect('first');audio.outputStarted();
    audio.returnMeter.level=.1;audio.check(); // Tail of an earlier reply.
    audio.returnMeter.level=0;audio.originalMeter.level=.2;audio.check();
    audio.context.currentTime=.5;audio.check();assert.equal(audio.gain.gain.value,0);
    audio.context.currentTime=.84;audio.check();
    assert.equal(audio.route,'delayed');assert(audio.avatar.muted);assert(audio.player.muted);
    assert.equal(audio.gain.gain.value,1);const oldDelay=audio.delay;
    audio.interrupt();assert.equal(audio.gain.gain.value,0);assert(oldDelay.disconnected);
    audio.expect('next');assert.equal(audio.gain.gain.value,1);assert(audio.avatar.muted);
  }finally{audio.close();}
});
test('a healthy synchronized return remains the only speaker and suspended audio recovers on the original track',async()=>{
  const audio=replySpeakers();
  try{
    audio.expect('first');audio.outputStarted();audio.originalMeter.level=.15;audio.check();
    audio.context.currentTime=.2;audio.returnMeter.level=.1;audio.check();audio.context.currentTime=1.5;audio.check();
    assert.equal(audio.route,'avatar');assert.equal(audio.gain.gain.value,0);assert(!audio.avatar.muted);
    audio.interrupt();audio.context.state='suspended';audio.expect('next');audio.outputStarted();
    assert.equal(audio.route,'native');assert(audio.avatar.muted);assert(!audio.player.muted);
    audio.interrupt();assert(audio.player.muted);await audio.resume();assert(!audio.player.muted);
  }finally{audio.close();}
});
