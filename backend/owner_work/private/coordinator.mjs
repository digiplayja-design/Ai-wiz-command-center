// Only trusted owner authorizations can reach this dispatcher. One durable
// reservation precedes each non-replayable action. Receipts cross restarts.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {ids,roles,price} from './core.mjs';
import {validRoute,validThread,decisions,taskRequest} from './roles.mjs';

const must=x=>{if(!x)throw Error('Owner review stopped')};
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const fields=({menuItems,fulfillment,checkout,booking,delivery})=>({menuItems,fulfillment,checkout,booking,delivery});
const duties=[
 'Verify the price and pending details, then assign the review.',
 'Check the customer experience and menu against the saved scope.',
 'Check the one-time fee and exclusions. Keep the draft private.',
 'Check the ordering, payment and booking terms and open items.',
 'Check the previous four drafts against the saved quote and verify approval is pending.'
];
const byParagraph=text=>text.split('\n\n').sort();
const threadQuestion=' Assess the status follow-up and then the request to add delivery. Keep both pending owner review.';
const passedUsage=({input,output,consumed})=>Number.isSafeInteger(input)&&input>0&&Number.isSafeInteger(output)&&output>0&&
 (consumed===null||Number.isSafeInteger(consumed)&&consumed>=0&&consumed<price)&&2.5*input+5*output<price*10000;

export async function coordinate({job,gate,recall,tools,provider,workflow}){
 let stage='config',step=job.step;
 try{
  must(price===4&&job.cap===25&&uuid(job.id)&&uuid(job.owner)&&uuid(job.lease)&&/^[A-Za-z][A-Za-z -]{0,55}$/.test(job.subject));
  must(Number.isInteger(step)&&step>=0&&step<=7&&job.results.length===Math.max(0,step-2)&&job.reserved===price*job.results.length);
  must([0,1].includes(job.handoffs)&&(job.handoffs?step>=3:step<=3));
  const proactive=job.plan!==undefined;
  const thread=job.plan?.thread;
  if(proactive){
    const {priority,cached}=job.plan;
    if(Object.hasOwn(job.plan,'thread'))must(validThread(thread));
    must([1,2,3].includes(priority)&&typeof cached==='boolean'&&
      same(job.plan,{intent:'website_quote',roles:ids,priority,cached,...(thread?{thread}:{})}));
  }
  const results=structuredClone(job.results);
  // A server-only continuation pins each completed, audited attempt.
  // Preserve the usage hold on its stored result. Never synthesize token counts.
  const accepted=job.usageReview!==undefined;
  const finalOnly=job.operationsReview!==undefined;
  const reserveMissing=Object.hasOwn(job,'usagePolicy');
  if(reserveMissing){
    must(thread&&!accepted&&!finalOnly&&same(job.usagePolicy,{
      job:job.id,mode:'reserve_missing',reservedCents:price
    }));
  }
  const missing=row=>row?.flagged===true&&row.dispatchStop===true&&
    same(row.usage,{input:null,output:null,consumed:null});
  if(accepted){
    const previous=results[2];
    must(thread&&job.handoffs===1&&step>=5&&step<=7&&previous?.role==='sales'&&
      previous.flagged===true&&previous.dispatchStop===true&&
      same(previous.usage,{input:null,output:null,consumed:null})&&
      same(job.usageReview,{job:job.id,attempt:previous.attemptId,role:'sales',reservedCents:price}));
  }
  if(finalOnly){
    const prior=results[3];
    must(accepted&&step>=6&&prior?.role==='operations'&&missing(prior)&&
      same(job.operationsReview,{job:job.id,attempt:prior.attemptId,role:'operations',
        reservedCents:price,novaIfMissing:true}));
  }
  const reviewed=(i,row)=>missing(row)&&(reserveMissing||(i===2&&accepted)||(i>=3&&i<=4&&finalOnly));
  const check=async()=>must(await gate('check')===step);
  let attempt=null;
  const reserve=async()=>{
    must(attempt===null);
    attempt=await gate('reserve',{step});
    must(uuid(attempt));
    return true;
  };
  const save=async result=>{
    must(uuid(attempt));
    if(await gate('save',{attempt,result})!==true){stage='receipt';throw Error()}
    step++;attempt=null;
  };
  const memory=async role=>{
   await check();
   const question=roles[role].name+', check the saved '+job.subject+' website proposal. '+duties[ids.indexOf(role)];
   const found=await recall(role,question);
   must(found?.role===role&&typeof found.memory?.body==='string'&&sha(found.memory.body)===job.sourceHash&&
     found.memory.body.split('\n')[0]===job.subject+' website proposal'&&/^[a-f0-9]{16}$/.test(found.memory.reference));
   // Only the fixed intent and verified facts reach the model. No sender or email text.
   return {question:question+(proactive?' Review this private draft for a simulated incoming quotation request.':'')+
      (thread?threadQuestion:''),memory:{body:found.memory.body,reference:found.memory.reference},...(thread?{thread}:{})};
  };
  stage='memory';
  const lead=await memory('rici');
  if(step===0){
   for(const role of ids.slice(1))must(same((await memory(role)).memory,lead.memory));
  }
  let browser=job.browser,desktop=job.desktop;
  if(step<2){
   stage='config';
   const keys=await gate('tools');
   const sample=keys.browser.sample;
   taskRequest({role:'rici',attemptId:'preflight',...lead,observation:{browser:sample,desktop:sample}});
   must((await tools.verifyTools(keys))?.ready===true);
   if(step===0){
    stage='browser';
    let research;
    const start=async()=>{
      await reserve();
      if(proactive){
        must(sample.checkout==='hosted');
        let evidence;
        try{evidence=await tools.verifyResearch()}
        catch(error){
          // Only a transport outage permits a recent independent, pinned reading.
          // A conflicting page never falls back to an earlier positive result.
          must(job.plan.cached&&error?.code==='SOURCE_OFFLINE');
          research='cached';
        }
        if(!research){
          must(same(evidence,{source:'checkout',hosted:true}));
          research='live';
        }
        await check();
      }
      return true;
    };
    browser=await tools.acquireBrowser({browser:keys.browser,reserve:start});
    if(proactive){must(research);browser={...browser,research}}
    must(browser.closed===true&&same(fields(browser),sample));
    await save(browser);
   }
   stage='computer';
   must(step===1&&browser.closed===true&&same(fields(browser),sample));
   desktop=await tools.acquireComputer({computer:keys.computer,observation:fields(browser),jobId:job.id,reserve,phase18:proactive});
   if(proactive)must(desktop.checklistVerified===true);
   must(desktop.stopped===true&&desktop.networkBlockReported===true&&same(fields(desktop),sample));
   await save(desktop);
  }
  stage='recovery';
  if(proactive)must(desktop.checklistVerified===true&&
    (browser.research==='live'||(browser.research==='cached'&&job.plan.cached)));
  must(browser.closed===true&&['stopped','persistent','persistenceVerified','keyboard','fileVerified','networkBlockReported','desktop'].every(k=>desktop[k]===true));
  const observation={browser:fields(browser),desktop:fields(desktop)};
  must(same(observation.browser,observation.desktop));
  const validStep=(s,i)=>{
    must(s?.role===ids[i]&&s.matched===true&&uuid(s.attemptId)&&s.attempts===1&&!s.approvedAt&&
      results.slice(0,i).every(r=>r.attemptId!==s.attemptId)&&
      s.question.endsWith(threadQuestion)===Boolean(thread)&&
      s.flagged===s.dispatchStop&&(!s.flagged||i===4||reviewed(i,s))&&s.flagged===!passedUsage(s.usage)&&
      same(byParagraph(s.text),byParagraph(lead.memory.body)));
    if(i===0)must(validRoute(s.route));
  };
  results.forEach(validStep);
  const generate=provider(results.map(s=>s.role),job.usagePolicy);
  let busy=false;
  async function run(index){
   must(!busy&&index===results.length&&step===index+2&&index<5);
   busy=true;
   const role=ids[index];
   stage='memory';
   const lookup=await memory(role);
   must(same(lookup.memory,lead.memory));
   const request={role,...lookup,observation,...(role==='nova'?{prior:results.map(({role,text})=>({role,text}))}:{})};
   // Read four independent decisions from the job's validated audit entries.
   // No current memory or default decision can stand in for a missing receipt.
   if(thread&&role==='nova')request.receipts=await gate('thread');
   taskRequest({...request,attemptId:'preflight'});
   stage='agent';
   await reserve();
   await check();
   const answer=await generate({...request,attemptId:attempt});
   must(!answer.guard&&answer.flagged===false&&answer.recall?.observationsMatch===true&&
     (!thread||(answer.recall.threadChecked===true&&Object.entries(decisions).every(([k,v])=>answer.recall[k]===v)))&&
     answer.recall.reference===lead.memory.reference&&answer.recall.ownerApprovalPending===true&&answer.recall.sent===false&&
     (role!=='nova'||answer.recall.draftsMatch===true));
   const usage={input:answer.inputTokens,output:answer.outputTokens,consumed:answer.consumedCents};
   const flagged=!passedUsage(usage);
   const row={role,attemptId:attempt,attempts:1,question:lookup.question,text:answer.text,feedback:'',matched:true,
    flagged,dispatchStop:flagged,usage,...(index?{}:{route:answer.route})};
   const block=flagged&&!reviewed(index,row);
   if(!block||index===4)validStep(row,index);
   stage=block?'usage':'receipt';
   await save(row);
   must(!block||index===4);
   results.push(row);busy=false;
  }
  if(step===2)await run(0);
  if(step===3&&job.handoffs===0){
   // End this process at the coordinator boundary. A fresh process must
   // re-claim the assignment and verify the persisted route and source.
   must(await gate('handoff')===true);
   return 'handoff';
  }
  stage='workflow';
  let next=0;
  const proof=await workflow({roles:ids,dispatch:async request=>{
    const {role,index}=request;
    must(!busy&&index===next&&Number.isInteger(index)&&role===ids[index]&&same(request,{index,role}));
    next++;
    await check();
    if(!results[index])await run(index);
    const row=results[index];
    validStep(row,index);
    // Temporal controls continuation only. Durable evidence retains the flag,
    // missing counts and full reservation even on the coordinator handoff.
    const covered=reviewed(index,row);
    return {role,stop:row.dispatchStop&&!covered,flagged:row.flagged&&!covered,...(index?{}:{route:row.route})};
  }});
  stage='receipt';
  must(next===5&&step===7&&results.length===5&&proof.completed===5&&proof.maximumAttempts===1&&
   proof.workers===2&&proof.resumes===1&&proof.replayVerified===true&&
   proof.state===(results[4].flagged&&!reviewed(4,results[4])?'held':'review'));
  must(await gate('finish',proof)===true);
  return proof.state;
 }catch{
  // Never repair a failed remote call by invoking it again. An expired
  // in-flight reservation is quarantined by the database if reporting fails.
  await gate('hold',{code:stage}).catch(()=>{});
  return 'held';
 }
}
