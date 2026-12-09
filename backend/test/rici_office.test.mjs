import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OfficeScene, businessQuestion} from '../rici_portal/office-stage.js';
import {officeAccess, mountOfficeRoutes} from '../rici_portal/office_routes.mjs';
import {cutStudioBackdrop, OfficePortrait} from '../rici_portal/office-portrait.js';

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
  pixels.set([223,212,198,255],at(50,64));
  assert(cutStudioBackdrop(pixels,w,h));
  assert.equal(read(4,42)[3],0);assert.deepEqual(read(41,40),[106,65,43,255]);
  assert.deepEqual(read(50,34),[223,212,198,255]);assert.deepEqual(read(50,64),[223,212,198,255]);
  const different=new Uint8ClampedArray(w*h*4).fill(88);
  assert.equal(cutStudioBackdrop(different,w,h),null);assert(different.every(v=>v===88));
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
test('fast or unrelated replies never start a visit; a delayed business turn can',async t=>{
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
  view.current.progress(2.6);assert.equal(scene.phase,'hold');scene.hearing('q');scene.thinking('q','Help with our pricing.');scene.answer();
  assert.deepEqual(clips,['cue','visit','return']);view.current.ended();scene.hearing('f');scene.thinking('f','What about sales?');
  t.mock.timers.tick(179999);await drain();assert.equal(await scene.begin(true),false);
  t.mock.timers.tick(1);await scene.begin(true);assert.equal(clips.at(-1),'cue');scene.close();
});
test('interrupting before the first step releases a late reservation',async()=>{
  const {scene,view,service}=fixture();const commands=[];let allow;
  service.step=(id,confirm,cancel)=>{ commands.push({id,confirm,cancel});return cancel?Promise.resolve({released:true}):new Promise(resolve=>allow=resolve); };
  await scene.prepare();await scene.begin(true);view.current.ended();scene.hearing('interruption');allow({granted:true,remainingMs:180000});await drain();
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
