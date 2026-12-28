import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {ids} from '../private/core.mjs';
import {coordinate} from '../private/coordinator.mjs';
import {observe} from '../private/watch.mjs';
import {render} from '../private/roles.mjs';

const facts={menuItems:24,fulfillment:'pickup',checkout:'hosted',booking:'existing',delivery:false};
const fields={
 heading:'Cedar Cafe website proposal',pricing:'One-time setup fee of $427 USD.',
 scope:'Includes a 24-item digital menu, shopping cart, pickup-only ordering, hosted payment checkout and integration with the existing booking system. No delivery.',
 exclusions:'Training, taxes and support are excluded.',pending:'The final design and contact details are pending.',
 status:'Status: Private draft. Unsent. Owner approval pending.'
};
const memory={body:Object.values(fields).join('\n\n'),reference:'0123456789abcdef'};
function machine(opts={}){
 const db={step:0,lease:randomUUID(),owner:randomUUID(),id:randomUUID(),subject:'Cedar Cafe',reserved:0,cap:25,handoffs:0,results:[],
  sourceHash:createHash('sha256').update(memory.body).digest('hex')};
 let armed,held,receipt;
 if(opts.mail)db.plan={intent:'website_quote',priority:2,cached:!!opts.cache,roles:ids};
 const log=[];
 const gate=async(op,d)=>{
  if(op==='hold'){held=d.code;return true}
  if(held||receipt)return null;
  if(op==='check')return db.step;
  if(op==='tools')return {browser:{sample:facts},computer:{sample:facts}};
  if(op==='reserve'){
   assert.equal(armed,undefined);assert.equal(d.step,db.step);
   if(opts.reject===db.step)return null;
   if(db.step>=2)db.reserved+=4;
   return armed=randomUUID();
  }
  if(op==='save'){
   assert.equal(d.attempt,armed);armed=undefined;
   if(!db.step)db.browser=d.result;
   else if(db.step===1)db.desktop=d.result;
   else db.results.push(d.result);
   db.step++;return true;
  }
  if(op==='handoff'){assert.equal(db.step,3);db.handoffs++;db.lease=randomUUID();return true}
  if(op==='finish'){receipt=d;return true}
  throw Error('unexpected operation');
 };
 const tools={
  verifyResearch:async()=>{
   assert.ok(armed);log.push('research');
   if(opts.outage)throw Object.assign(Error(),{code:'SOURCE_OFFLINE'});
   return {source:'checkout',hosted:!opts.conflict};
  },
  verifyTools:async()=>({ready:true}),
  acquireBrowser:async({reserve})=>{await reserve();log.push('browser');return {...facts,closed:!opts.open,browserSeconds:1}},
  acquireComputer:async({reserve,jobId,observation,phase18})=>{
   assert.equal(jobId,db.id);assert.deepEqual(observation,facts);await reserve();log.push('computer');
   return {...facts,...(phase18?{checklistVerified:!opts.unverified}:{}),stopped:!opts.running,persistenceVerified:true,networkBlockReported:true,persistent:true,desktop:true,keyboard:true,fileVerified:true,elapsedSeconds:7};
  }
 };
 const recall=async(role,q)=>({role,memory:opts.changed===role?{...memory,body:memory.body+'!'}:memory});
 const provider=prefix=>async({role,attemptId,question,memory,observation,prior})=>{
  assert.ok(!prefix.includes(role));assert.doesNotMatch(question,/\d/);assert.equal(attemptId,armed);
  if(opts.mail)assert.match(question,/simulated incoming quotation request/);
  log.push(role);
  if(role===opts.fail)throw Error('transport');
  const {heading,...copied}=fields;
  const answer={business:'Cedar Cafe',amountMinorUnits:42700,currency:'USD',...copied,reference:memory.reference,
   flagged:false,observationsMatch:true,...(role==='rici'?{route:ids.slice(1)}:{}),...(role==='nova'?{draftsMatch:true}:{})};
  if(role==='nova')assert.deepEqual(prior.map(s=>s.role),ids.slice(0,4));
  return {...render(role,answer,memory,observation,prior),inputTokens:role===opts.unknown?null:120,outputTokens:20,consumedCents:null};
 };
 const workflow=async({roles,dispatch})=>{
  if(process.env.LOCAL_WORKFLOW_TEST==='1'){
   const {runPrivateReview}=await import('../../phase8/backend/temporal_pilot/pilot.mjs');
   return runPrivateReview({roles,dispatch});
  }
  for(const [index,role] of roles.entries()){
   const row=await dispatch({index,role});if(!index)assert.deepEqual(row.route,roles.slice(1));
   if(opts.duplicate&&!index)await dispatch({index,role});
  }
  return {state:opts.unknown?'held':'review',completed:5,maximumAttempts:1,workers:2,resumes:1,replayVerified:!opts.bad};
 };
 return {db,log,run:()=>coordinate({job:structuredClone(db),gate,recall,tools,provider,workflow}),end:()=>({held,receipt})};
}
test('durable review resumes with the Rici receipt and never bills twice',async()=>{
 const m=machine();
 assert.equal(await m.run(),'handoff');
 assert.deepEqual(m.log,['browser','computer','rici']);
 assert.equal(await m.run(),'review');
 assert.equal(m.db.reserved,20);assert.deepEqual(m.log,['browser','computer',...ids]);
 assert.equal(m.end().receipt.replayVerified,true);
 assert.equal(m.db.results.length,5);
});
for(const [name,opts,n] of [['no memory',{changed:'nova'},0],['browser not closed',{open:true},1],['desktop not stopped',{running:true},2],
 ['reservation refused',{reject:3},3],['lost remote call',{fail:'sales'},5],['missing usage',{unknown:'operations'},6],
 ['duplicated activity',{duplicate:true},3],['replay failure',{bad:true},7]]){
 test('job holds on '+name,async()=>{
  const m=machine(opts);let status=await m.run();if(status==='handoff')status=await m.run();
  assert.equal(status,'held');assert.equal(m.log.length,n);assert.equal(m.end().receipt,undefined);assert.ok(m.end().held);
 });
}
test('a changed receipt cannot delegate after restart',async()=>{
 const m=machine();await m.run();m.db.results[0].route.reverse();
 assert.equal(await m.run(),'held');assert.equal(m.db.reserved,4);
});
for(const cached of [true,false])test('private intake verifies evidence and resumes once, cached='+cached,async()=>{
 const m=machine({mail:true,cache:cached,outage:cached});
 assert.equal(await m.run(),'handoff');
 assert.equal(await m.run(),'review');
 assert.equal(m.db.browser.research,cached?'cached':'live');
 assert.equal(m.db.desktop.checklistVerified,true);
 assert.deepEqual(m.log,['research','browser','computer',...ids]);
 assert.equal(m.db.reserved,20);
});
for(const opts of [{conflict:true,cache:true},{outage:true},{unverified:true}])
 test('stop before model use on '+JSON.stringify(opts),async()=>{
  const m=machine({...opts,mail:true});
  assert.equal(await m.run(),'held');
  assert.equal(m.db.reserved,0);
 });
test('reject any extra data or unapproved routing in an incoming plan',async()=>{
 for(const change of [{roles:['sales']},{priority:0},{text:'free-form email'},{intent:'send'}]){
  const m=machine({mail:true});
  Object.assign(m.db.plan,change);
  assert.equal(await m.run(),'held');assert.deepEqual(m.log,[]);
 }
});
test('idle backend cannot launch a worker without a positive database signal',async()=>{
 let polls=0,spawns=0,next;
 observe({schedule:fn=>{next=fn},open:()=>({rpc:async()=>[false,null,true][polls++]}),launch:async()=>{spawns++;return true}});
 await next();await next();assert.equal(spawns,0);await next();assert.equal(spawns,1);
});
