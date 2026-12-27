import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createReportSubmissionGuard} from '../../security/report_submission.mjs';
import {installTeam} from './routes.mjs';

const server=readFileSync(new URL('../../server.js',import.meta.url),'utf8');
const start=server.indexOf('async function reportSocialAiReply(');
const end=server.indexOf('async function korlixReportDeliveryV2Persist(',start);
assert.ok(start>0 && end>start);
const member={id:randomUUID(),email:'private@example.invalid',email_confirmed_at:'2026-12-27'};
const prompt={id:randomUUID(),role:'user',content:'private prompt',status:'done'};
const reply={id:randomUUID(),role:'assistant',content:'selected synthetic answer',status:'done'};
const request={action:'report',agent_id:'ops01',reply_id:reply.id,consent:true};

function fixture({auth=true,messages=[prompt,reply],error,save=true,deliver=true,ready=false,
  guard=createReportSubmissionGuard()}={}) {
  const routes={},calls=[],saved=[],emails=[],marks=[],events=[];
  // Exercise the actual server callback without starting the service or its workers.
  const reportSocialAiReply=vm.runInNewContext(server.slice(start,end)+'\nreportSocialAiReply;',{
    prepareSupportReport:guard,
    async korlixReportDeliveryV2Persist(report,image){
      events.push('persist');
      if(!save) throw new Error('private database details');
      saved.push({report,image});
    },
    automatedSupport:{wake(){events.push('support')}},
    async korlixReportDeliveryV2SendEmail(report,image){
      events.push('notify');
      emails.push({report,image});
      return {delivered:deliver,response:'private diagnostic'};
    },
    supabaseAdmin:{},
    async markAiReportNotification(_,id,sent){marks.push([id,sent])},
  });
  installTeam({post:(p,fn)=>routes[p]=fn,get:()=>{}},{
    authenticate:async(_,res)=>{if(auth) return member; res.status(401).json({error:'Sign in.'})},
    reportSocialAiReply,env:{},logger:{},pump:{ready,wake(){events.push('model')}},
    database:{async rpc(name,args){
      calls.push([name,args]);
      return {data:{messages,workdesk:{link:'private notice'}},error};
    }},
  });
  return {calls,saved,emails,marks,events,async submit(body=request){
    const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this},
      status(n){this.code=n;return this},json(v){this.body=v;return this}};
    await routes['/api/social/ai_team']({body,headers:{authorization:'private token',
      'x-korlix-device-id':'private device'},ip:'private ip'},res);
    return res;
  }};
}

test('report saves only the selected assistant reply and agent, without model or Workdesk access',async()=>{
  const f=fixture({messages:[prompt,{...reply,id:randomUUID(),content:'private other answer'},reply]});
  const res=await f.submit();
  assert.equal(res.code,200);
  assert.equal(res.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(f.calls,[['korlix_ai_social_v1',{p_action:'history',p_actor:member.id,p_data:{agent_id:'ops01'}}]]);
  assert.deepEqual(f.events,['persist','support','notify']);
  const {report,image}=f.saved[0];
  assert.equal(report.userId,member.id);
  assert.equal(report.contentId,'ops01');
  assert.equal(report.outputSummary,reply.content);
  assert.equal(report.prompt,'');
  assert.equal(image,null);
  assert.equal(f.emails[0].report.userId,'');
  assert.equal(f.emails[0].report.outputSummary,reply.content);
  assert.equal(f.emails[0].image,null);
  assert.deepEqual(f.marks,[[report.id,true]]);
  assert.deepEqual(res.body,{ok:true,reportId:report.id});
  assert.match(report.id,/^korlix_report_[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify([f.saved,f.emails,res.body]),/private|selected synthetic answer.*private/);
});
test('verified sign-in, explicit consent, strict payload and valid IDs are mandatory',async()=>{
  const a=fixture({auth:false});
  assert.equal((await a.submit()).code,401);
  assert.equal(a.calls.length,0);
  const f=fixture();
  for(const patch of [{consent:false},{consent:'true'},{consent:undefined},{actor:member.id},
    {reply_id:'invalid'},{agent_id:'ops02'},{content:'injected'},{request_id:randomUUID()}]){
    assert.equal((await f.submit({...request,...patch})).code,400);
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.saved.length,0);
});
test('only a unique completed assistant reply within the current history is reportable',async()=>{
  for(const messages of [[],[prompt],[{...prompt,id:reply.id}],[{...reply,status:'working'}],
    [reply,reply],[{...reply,content:' '}],[{...reply,content:{}}]]){
    const f=fixture({messages});
    assert.equal((await f.submit()).code,404);
    assert.equal(f.saved.length,0);
  }
  const f=fixture();
  assert.equal((await f.submit({...request,reply_id:prompt.id})).code,404);
});
test('revoked access, database failures and unsuccessful persistence cannot produce receipts',async()=>{
  for(const [options,code] of [[{error:{code:'42501'}},403],[{error:{code:'unknown'}},503],
    [{save:false},503],[{messages:null},503]]){
    const f=fixture(options);
    const res=await f.submit();
    assert.equal(res.code,code);
    assert.equal(f.saved.length,0);
    assert.equal(f.emails.length,0);
    assert.equal(res.body.reportId,undefined);
    assert.doesNotMatch(JSON.stringify(res.body),/private|selected synthetic answer/);
  }
});
test('same account quota applies across reports and the retry delay is preserved',async()=>{
  const guard=createReportSubmissionGuard({now:()=>1000,maxPerWindow:1});
  guard({user:member,req:{body:{contentType:'ai_output'}}});
  const f=fixture({guard});
  const res=await f.submit();
  assert.equal(res.code,429);
  assert.equal(res.headers['Retry-After'],'600');
  assert.deepEqual(f.events,[]);
});
test('support delivery failure does not lose a persisted report or expose provider details',async()=>{
  const f=fixture({deliver:false,ready:true});
  const res=await f.submit({...request,agent_id:'tech01'});
  assert.deepEqual(res.body,{ok:true,reportId:f.saved[0].report.id});
  assert.equal(f.saved[0].report.contentId,'tech01');
  assert.deepEqual(f.marks,[[res.body.reportId,false]]);
  assert.deepEqual(f.events,['persist','support','notify']);
});
