import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {ids} from '../private/core.mjs';
import {coordinate} from '../private/coordinator.mjs';
import {observe} from '../private/watch.mjs';
import {workerRpc} from '../private/access.mjs';
import {render} from '../private/roles.mjs';

const facts={menuItems:24,fulfillment:'pickup',checkout:'hosted',booking:'existing',delivery:false};
const fields={
 heading:'Cedar Cafe website proposal',pricing:'One-time setup fee of $427 USD.',
 scope:'Includes a 24-item digital menu, shopping cart, pickup-only ordering, hosted payment checkout and integration with the existing booking system. No delivery.',
 exclusions:'Training, taxes and support are excluded.',pending:'The final design and contact details are pending.',
 status:'Status: Private draft. Unsent. Owner approval pending.'
};
const memory={body:Object.values(fields).join('\n\n'),reference:'0123456789abcdef'};
const threadPlan={followUp:'status',change:'add_delivery'};
const decisions={followUpDecision:'private_draft_only',changeDecision:'owner_review_unpriced_base_unchanged'};
function machine(opts={}){
 const db={step:0,lease:randomUUID(),owner:randomUUID(),id:randomUUID(),subject:'Cedar Cafe',reserved:0,cap:25,handoffs:0,results:[],
  sourceHash:createHash('sha256').update(memory.body).digest('hex')};
 let armed,held,receipt;
 if(opts.mail)db.plan={intent:'website_quote',priority:2,cached:!!opts.cache,roles:ids};
 if(opts.thread)db.plan.thread=threadPlan;
 if(opts.reserveMissing)db.usagePolicy={job:db.id,mode:'reserve_missing',reservedCents:4};
 const log=[];
 const receipts=[];
 const gate=async(op,d)=>{
  if(op==='hold'){held=d.code;return true}
  if(held||receipt)return null;
  if(op==='check')return opts.revoke===db.step?null:db.step;
  if(op==='thread'){
   assert.equal(db.step,6);assert.equal(armed,undefined);
   assert.deepEqual(receipts,ids.slice(0,4).map(role=>({role,...decisions})));
   return opts.incomplete?receipts.slice(1):receipts;
  }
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
 const recall=async(role,q)=>{
  assert.doesNotMatch(q,/follow-up|add delivery|simulated/);
  return {role,memory:opts.changed===role?{...memory,body:memory.body+'!'}:memory};
 };
 const provider=(prefix,policy)=>async({role,attemptId,question,memory,observation,prior,thread,receipts:priorReceipts})=>{
  assert.deepEqual(policy,db.usagePolicy);
  assert.ok(!prefix.includes(role));assert.doesNotMatch(question,/\d/);assert.equal(attemptId,armed);
  if(opts.mail)assert.match(question,/simulated incoming quotation request/);
  if(opts.thread){
   assert.deepEqual(thread,threadPlan);
   assert.match(question,/status follow-up.*add delivery/);
   assert.deepEqual(priorReceipts,role==='nova'?receipts:undefined);
  }
  log.push(role);
  if(role===opts.fail)throw Error('transport');
  const {heading,...copied}=fields;
  const answer={business:'Cedar Cafe',amountMinorUnits:42700,currency:'USD',...copied,reference:memory.reference,
   flagged:false,observationsMatch:true,...(role==='rici'?{route:ids.slice(1)}:{}),...(role==='nova'?{draftsMatch:true}:{})};
  if(role==='nova')assert.deepEqual(prior.map(s=>s.role),ids.slice(0,4));
  if(thread)Object.assign(answer,decisions);
  const draft=render(role,answer,memory,observation,prior,thread,priorReceipts);
  if(draft.recall?.threadChecked){
   const {followUpDecision,changeDecision}=draft.recall;
   receipts.push({role,followUpDecision,changeDecision});
   if(opts.unchecked===role)delete draft.recall.threadChecked;
  }
  if(opts.noCounts?.includes(role))return {...draft,inputTokens:null,outputTokens:null,consumedCents:null};
  if(opts.reading?.role===role)return {...draft,...opts.reading};
  return {...draft,inputTokens:role===opts.unknown?null:120,outputTokens:20,consumedCents:null};
 };
 const workflow=async({roles,dispatch})=>{
  if(process.env.LOCAL_WORKFLOW_TEST==='1'){
   const {runPrivateReview}=await import('../../phase8/backend/temporal_pilot/pilot.mjs');
   return runPrivateReview({roles,dispatch});
  }
  let stop=false;
  for(const [index,role] of roles.entries()){
   const row=await dispatch({index,role});if(!index)assert.deepEqual(row.route,roles.slice(1));
   stop ||= row.stop;
   if(opts.duplicate&&!index)await dispatch({index,role});
  }
  return {state:stop?'held':'review',completed:5,maximumAttempts:1,workers:2,resumes:1,replayVerified:!opts.bad};
 };
 return {db,log,run:()=>coordinate({job:structuredClone(db),gate,recall,tools,provider,workflow}),end:()=>({held,receipt}),
  simulateClaim:()=>{held=undefined;db.lease=randomUUID()}};
}
test('all five reservations survive absent counts and replay without repeating an action',async()=>{
 const m=machine({mail:true,thread:true,reserveMissing:true,noCounts:ids});
 assert.equal(await m.run(),'handoff');
 const lead=structuredClone(m.db.results[0]);
 assert.equal(await m.run(),'review');
 assert.deepEqual(m.db.results[0],lead);
 assert.deepEqual(m.log,['research','browser','computer',...ids]);
 assert.equal(m.db.reserved,20);
 assert.equal(m.end().receipt.replayVerified,true);
 for(const row of m.db.results){
  assert.equal(row.flagged,true);assert.equal(row.dispatchStop,true);
  assert.deepEqual(row.usage,{input:null,output:null,consumed:null});
 }
});
test('a reservation policy is scoped to the exact job, amount and owner-selected mode',async()=>{
 for(const edit of [d=>d.usagePolicy.job=randomUUID(),d=>d.usagePolicy.mode='ignore',d=>d.usagePolicy.reservedCents=5,
    d=>d.usagePolicy.extra=true,d=>d.usageReview={},d=>d.operationsReview={},d=>delete d.plan.thread]){
  const m=machine({mail:true,thread:true,reserveMissing:true,noCounts:ids});
  edit(m.db);
  assert.equal(await m.run(),'held');
  assert.deepEqual(m.log,[]);
 }
});
test('metered, partially reported, or unvalidated results cannot use a missing-count exception',async()=>{
 for(const usage of [{inputTokens:10},{outputTokens:10},{consumedCents:0},{consumedCents:4},
    {inputTokens:20000,outputTokens:50},{inputTokens:20,outputTokens:15,consumedCents:4}]){
  const m=machine({mail:true,thread:true,reserveMissing:true,
   reading:{role:'daniel',inputTokens:null,outputTokens:null,consumedCents:null,...usage}});
  assert.equal(await m.run(),'handoff');
  assert.equal(await m.run(),'held');
  assert.equal(m.db.reserved,8);assert.equal(m.log.at(-1),'daniel');
 }
 for(const [extra,role] of [[{incomplete:true},'operations'],[{unchecked:'sales'},'sales']]){
  const m=machine({mail:true,thread:true,reserveMissing:true,noCounts:ids,...extra});
  assert.equal(await m.run(),'handoff');
  assert.equal(await m.run(),'held');
  assert.equal(m.log.at(-1),role);
 }
});
test('a replay needs the same policy and correct stored receipt for an unmetered coordinator',async()=>{
 for(const edit of [d=>delete d.usagePolicy,d=>d.results[0].matched=false,d=>d.results[0].usage.input=10,
   d=>d.results[0].dispatchStop=false,d=>d.results[0].route.reverse()]){
  const m=machine({mail:true,thread:true,reserveMissing:true,noCounts:ids});
  assert.equal(await m.run(),'handoff');
  edit(m.db);assert.equal(await m.run(),'held');
  assert.equal(m.log.at(-1),'rici');assert.equal(m.db.reserved,4);
 }
});
test('a transient status read can recover once on the same lease',async()=>{
 for(const op of ['check','thread']){
  const lease=randomUUID(),calls=[],backoff=[];
  const db={rpc(name,args){
   calls.push({...args});
   return {abortSignal:async()=>{
    if(calls.length===2)return {data:5};
    if(op==='thread')throw Object.assign(Error(),{cause:{code:'ECONNRESET'}});
    return {status:503,error:{}};
   }};
  }};
  const rpc=workerRpc(db,'test',ms=>backoff.push(ms));
  assert.equal(await rpc(op,lease),5);assert.deepEqual(backoff,[250]);assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);assert.equal(calls[1].p_lease,lease);
 }
});
test('no recovery for writes, tools, policy denials or a second outage',async()=>{
 for(const op of ['claim','tools','calendar','times','reserve','save','hold','handoff','finish','scan','check','thread']){
  for(const status of [401,403,503]){
   let count=0;
   const db={rpc:()=>({abortSignal:async()=>{count++;return {error:{},status}}})};
   await assert.rejects(workerRpc(db,'test',()=>{})(op,randomUUID()));
   assert.equal(count,status===503&&['check','thread'].includes(op)?2:1);
  }
 }
});
async function usageHold(extra={}){
 // Model a durable fixture with no fourth reservation or attempt.
 const resumed=machine({thread:true,mail:true,unknown:'sales',...extra});
 assert.equal(await resumed.run(),'handoff');assert.equal(await resumed.run(),'held');
 const prior=resumed.db.results[2];
 prior.usage.output=null;
 resumed.db.usageReview={job:resumed.db.id,role:'sales',attempt:prior.attemptId,reservedCents:4};
 resumed.simulateClaim();
 return resumed;
}
async function finalHold(extra={}){
 const m=await usageHold({noCounts:['operations'],...extra});
 assert.equal(await m.run(),'held');
 assert.equal(m.db.reserved,16);
 assert.equal(m.log.at(-1),'operations');
 m.db.operationsReview={job:m.db.id,role:'operations',attempt:m.db.results[3].attemptId,
   reservedCents:4,novaIfMissing:true};
 m.simulateClaim();return m;
}
for(const unknown of [true,false])test('final review runs once with missing final counts '+unknown,async()=>{
 const m=await finalHold({noCounts:unknown?['operations','nova']:['operations']});
 const prefix=structuredClone(m.db.results);
 assert.equal(await m.run(),'review');
 assert.deepEqual(m.db.results.slice(0,4),prefix);
 assert.equal(m.db.results[4].flagged,unknown);
 assert.deepEqual(m.log,['research','browser','computer',...ids]);
 assert.equal(m.db.reserved,20);
});
test('a changed or partial review cannot start the last provider call',async()=>{
 for(const edit of [db=>delete db.operationsReview,db=>delete db.usageReview,
  db=>db.operationsReview.attempt=randomUUID(),db=>db.operationsReview.job=randomUUID(),
  db=>db.operationsReview.novaIfMissing=false,db=>db.operationsReview.reservedCents=3,
  db=>db.results[3].usage.input=45,db=>db.results[3].usage.consumed=5,db=>db.results[3].matched=false]){
   const m=await finalHold();edit(m.db);assert.equal(await m.run(),'held');
   assert.equal(m.log.at(-1),'operations');assert.equal(m.db.reserved,16);
 }
});
test('a partial usage report still stops the final review',async()=>{
 const m=await finalHold({unknown:'nova',noCounts:['operations','sales']});
 assert.equal(await m.run(),'held');
 assert.equal(m.end().receipt.state,'held');
 assert.equal(m.db.reserved,20);
});
test('verified usage continuation replays without repeating an earlier paid action',async()=>{
 const m=await usageHold();
 const before=structuredClone(m.db.results[2]);
 assert.equal(await m.run(),'review');
 assert.deepEqual(m.log,['research','browser','computer',...ids]);
 assert.deepEqual(m.db.results[2],before);
 assert.equal(m.db.reserved,20);
});
test('reject unauthorized or mismatched usage reviews',async()=>{
 for(const edit of [db=>delete db.usageReview,db=>db.usageReview.job=randomUUID(),db=>db.usageReview.attempt=randomUUID(),
   db=>db.usageReview.reservedCents=3,db=>db.results[2].usage.consumed=7,db=>db.results[2].matched=false]){
    const m=await usageHold();edit(m.db);
    assert.equal(await m.run(),'held');assert.equal(m.db.reserved,12);
 }
});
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
test('quotation, follow-up and change share one route and five isolated attempts',async()=>{
 const m=machine({mail:true,thread:true});
 assert.equal(await m.run(),'handoff');
 assert.equal(await m.run(),'review');
 assert.deepEqual(m.log,['research','browser','computer',...ids]);
 assert.equal(m.db.reserved,20);
 for(const row of m.db.results){
  assert.deepEqual(row.text.split('\n\n').sort(),Object.values(fields).sort());
  assert.equal(row.approvedAt,undefined);
  assert.equal(row.attempts,1);
  assert.ok(!('thread' in row||'receipts' in row));
 }
});
test('malformed or expanded event summaries cannot start tools or reserve a session',async()=>{
 for(const thread of [null,undefined,{},[],{...threadPlan,change:'included'},{...threadPlan,raw:'input'}]){
  const m=machine({mail:true});m.db.plan.thread=thread;
  assert.equal(await m.run(),'held');assert.deepEqual(m.log,[]);assert.equal(m.db.reserved,0);
 }
});
test('removing or adding a change after handoff does not unlock another paid step',async()=>{
 for(const thread of [true,false]){
  const m=machine({mail:true,thread});
  assert.equal(await m.run(),'handoff');
  if(thread)delete m.db.plan.thread;
  else m.db.plan.thread=threadPlan;
  assert.equal(await m.run(),'held');assert.equal(m.db.reserved,4);
 }
});
for(const [name,opts,cents] of [
 ['permission withdrawn',{revoke:3},4],['decision omitted',{unchecked:'sales'},12],['missing receipt',{incomplete:true},16]
])test('stop three-event work on '+name,async()=>{
 const m=machine({mail:true,thread:true,...opts});
 assert.equal(await m.run(),'handoff');
 assert.equal(await m.run(),'held');
 assert.equal(m.db.reserved,cents);
 assert.ok(!m.log.includes('nova'));
 assert.equal(m.end().receipt,undefined);
});
