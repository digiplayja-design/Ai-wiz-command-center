import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual as same} from 'node:util';
import {Client, WorkflowIdReusePolicy} from '@temporalio/client';
import {activityInfo} from '@temporalio/activity';
import {DefaultLogger, NativeConnection, Runtime, Worker} from '@temporalio/worker';
import {withService} from './service.mjs';

let initialized=false;
const ensure=v=>{if(!v)throw Error('Private review invariant failed')};
function count(events,field){return events.filter(e=>e[field]).length}
async function checkpoint(handle){
  const deadline=Date.now()+180000;
  while(Date.now()<deadline){
    const {events}=await handle.fetchHistory();
    if(events.some(e=>e.workflowExecutionCompletedEventAttributes||e.workflowExecutionFailedEventAttributes||
                       e.workflowExecutionTimedOutEventAttributes||e.workflowExecutionTerminatedEventAttributes))return false;
    if(count(events,'activityTaskCompletedEventAttributes')===1 && count(events,'timerStartedEventAttributes')===1)return true;
    await delay(500);
  }
  throw Error('Coordinator checkpoint timeout');
}

// Operator-only library. No HTTP endpoint, background listener or job schedule.
// The caller supplies a guarded, idempotent dispatcher. It owns all private state.
export async function runPrivateReview({roles,dispatch}){
  ensure(typeof dispatch==='function' && Array.isArray(roles) && roles.length===5 &&
    roles.every(k=>typeof k==='string'&&k.trim()) && new Set(roles).size===5);
  const roster=[...roles];
  if(!initialized){Runtime.install({logger:new DefaultLogger('ERROR')});initialized=true}
  const workflowBundle={code:await readFile(new URL('./workflow.bundle.js',import.meta.url),'utf8')};
  return await withService(async({conn,address})=>{
    const taskQueue='review-'+randomUUID(), workflowId='private-'+randomUUID();
    const client=new Client({connection:conn,namespace:'default'});
    const handle=await client.workflow.start('privateReview',{
      workflowId,taskQueue,args:[],workflowExecutionTimeout:'15m',
      workflowIdReusePolicy:WorkflowIdReusePolicy.REJECT_DUPLICATE
    });
    const seen=[];
    async function workerStage(stage,until){
      const connection=await NativeConnection.connect({address});
      try{
        const worker=await Worker.create({connection,namespace:'default',taskQueue,workflowBundle,
          identity:'private-worker-'+stage,
          maxConcurrentActivityTaskExecutions:1,maxConcurrentActivityTaskPolls:1,
          maxConcurrentWorkflowTaskExecutions:2,maxConcurrentWorkflowTaskPolls:2,
          maxCachedWorkflows:0,workflowThreadPoolSize:1,shutdownGraceTime:'12s',
          activities:{reviewStep:async index=>{
            try{
              const a=activityInfo();
              ensure(a.workflowExecution?.workflowId===workflowId && a.workflowExecution.runId===handle.firstExecutionRunId &&
                a.taskQueue===taskQueue && a.attempt===1 && index===seen.length && Number.isInteger(index) &&
                index>=0 && index<5 && stage===(index?2:1));
              seen.push(index);
              const r=await dispatch({index,role:roster[index]});
              ensure(r.role===roster[index]&&typeof r.flagged==='boolean'&&typeof r.stop==='boolean');
              return {stop:r.stop,flagged:r.flagged,assigned:index===0&&same(r.route,roster.slice(1))};
            }catch{throw Error('Review blocked. Inspect private audit.')}
          }}
        });
        return await worker.runUntil(until);
      }finally{await connection.close()}
    }
    const restart=await workerStage(1,()=>checkpoint(handle));
    const result=restart ? await workerStage(2,async()=>{
      await handle.signal('resumeAfterHandoff');
      return await handle.result();
    }) : await handle.result();
    const history=await handle.fetchHistory(),events=history.events;
    const scheduled=events.filter(x=>x.activityTaskScheduledEventAttributes);
    const completed=count(events,'activityTaskCompletedEventAttributes');
    const starts=events.filter(e=>e.activityTaskStartedEventAttributes);
    const resumes=count(events,'workflowExecutionSignaledEventAttributes');
    ensure(completed===result.count && completed===seen.length && completed===starts.length &&
      completed===scheduled.length && scheduled.every(e=>e.activityTaskScheduledEventAttributes.retryPolicy.maximumAttempts===1) &&
      starts.every(e=>e.activityTaskStartedEventAttributes.attempt===1) && resumes===Number(restart) &&
      count(events,'workflowExecutionCompletedEventAttributes')===1);
    const identities=new Set(starts.map(e=>e.activityTaskStartedEventAttributes.identity));
    if(result.state==='review')ensure(completed===5&&restart&&identities.size===2);
    // History replay runs deterministic workflow code without registering live activities.
    await Worker.runReplayHistory({workflowBundle},history,workflowId);
    return {state:result.state,completed,workers:identities.size,resumes,
      maximumAttempts:1,historyEvents:events.length,replayVerified:true};
  });
}
