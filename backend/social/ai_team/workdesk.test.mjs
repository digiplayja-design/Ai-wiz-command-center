import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installTeam} from './routes.mjs';

const secret=randomBytes(32).toString('hex');
const recipient=randomUUID(),other=randomUUID();
const url='https://private.example.invalid/#daily-log';
const endpoint='/api/social/ai_team/workdesk';
function fixture({actor=recipient,key=secret,link=url,ready=true,pending=2,available=true,approved=true}={}){
  const rpc=[], logs=[], handlers={};
  let authCalls=0,wakes=0,stored=null;
  const app={get(){},post:(route,handler)=>handlers[route]=handler};
  const db={rpc:async(name,p)=>{
    rpc.push([name,p]);
    if(name==='korlix_ai_workdesk_sync_v1'){
      if(!available)return {data:null};
      if(!stored||p.p_version>stored.version)stored={ok:true,version:p.p_version,pending:p.p_pending};
      return {data:{...stored,extra:'do_not_return'}};
    }
    if(name==='korlix_ai_workdesk_notice_v1')return {data:p.p_actor===recipient&&approved?{pending}:null};
    if(name==='korlix_ai_social_v1')return {data:p.p_action==='profiles'?
      {profiles:[{agent_id:'ops01',is_ai:true}],can_message:approved} : {messages:[]}};
    throw Error('Unexpected RPC');
  }};
  installTeam(app,{database:db,authenticate:async(req,res)=>{
    ++authCalls;
    if(actor)return {id:actor};
    res.status(401).json({}); return null;
  },env:{NOVA_WORKDESK_KEY:key,NOVA_WORKDESK_URL:link},pump:{ready,wake(){++wakes;}},
    logger:{info:(...v)=>logs.push(v),warn:(...v)=>logs.push(v)}});
  async function request(body,path=endpoint,authorization='Bearer '+secret,extra={}) {
    const response={code:200,set(k,v){this[k]=v;},status(n){this.code=n;return this;},json(body){this.body=body;}};
    await handlers[path]({headers:{authorization},body,...extra},response);
    assert.equal(response['Cache-Control'],'private, no-store');
    return response;
  }
  return {request,call:body=>request(body,'/api/social/ai_team','Bearer synthetic-user'),
    logs,rpc,authCalls:()=>authCalls,wakes:()=>wakes};
}
const snapshot={version:0,pending:1};

test('service route rejects malformed keys, duplicate credentials, session auth and extra data',async()=>{
  const app=fixture();
  for(const header of ['','Basic '+secret,'Bearer '+secret+'x','Bearer '+randomBytes(32).toString('hex'),'Bearer synthetic-user']) {
    assert.equal((await app.request(snapshot,endpoint,header)).code,401);
  }
  assert.equal((await app.request(snapshot,endpoint,undefined,{headersDistinct:{authorization:['x','x']}})).code,401);
  for(const key of ['', 'a'.repeat(63), 'bad']) assert.equal((await fixture({key}).request(snapshot)).code,401);
  for(const body of [null,{},[],{...snapshot,actor:recipient},{...snapshot,text:'disallowed'},
    {version:-1,pending:0},{version:1,pending:1.5},{version:0,pending:'1'},{version:2**53,pending:0}]) {
    assert.equal((await app.request(body)).code,400);
  }
  assert.equal((await app.request(snapshot,endpoint,undefined,{query:{actor:'invalid'}})).code,400);
  assert.equal(app.rpc.length,0);assert.equal(app.authCalls(),0);assert.equal(app.wakes(),0);
  assert.ok(!JSON.stringify(app.logs).includes(secret));
});

test('service route replies with only effective state. Unbound and malformed snapshots fail closed',async()=>{
  const app=fixture();
  for(const [version,pending,v,n] of [[0,1,0,1],[0,3,0,1],[7,0,7,0],[3,4,7,0]]) {
    const res=await app.request({version,pending});
    assert.equal(res.code,200);assert.deepEqual(res.body,{ok:true,version:v,pending:n});
    assert.deepEqual(app.rpc.at(-1),['korlix_ai_workdesk_sync_v1',{p_version:version,p_pending:pending}]);
  }
  assert.equal((await fixture({available:false}).request(snapshot)).code,503);
  assert.equal(app.authCalls(),0);assert.equal(app.wakes(),0);
  assert.ok(!JSON.stringify(app.logs).includes(secret));
});

test('eligible private notices are separate from profiles and message bodies',async()=>{
  const app=fixture();
  for(const body of [{action:'profiles'},{action:'history',agent_id:'ops01'},{action:'workdesk_notice'}]){
    const res=await app.call(body);
    assert.deepEqual(res.body.workdesk,{pending:2,url});
    assert.deepEqual(app.rpc.at(-1),['korlix_ai_workdesk_notice_v1',{p_actor:recipient}]);
    assert.ok(!JSON.stringify(res.body.messages||res.body.profiles||[]).includes(url));
  }
  const otherThread=await app.call({action:'history',agent_id:'tech01'});
  assert.equal(otherThread.body.workdesk,undefined);
  assert.equal((await app.call({action:'workdesk_notice',actor:recipient})).code,400);
  assert.equal((await app.call({action:'workdesk',...snapshot})).code,400);
  const zero=await fixture({pending:0}).call({action:'workdesk_notice'});
  assert.deepEqual(zero.body,{workdesk:{pending:0}});
  assert.equal(app.wakes(),0);
});

test('wrong user, disabled worker, missing consent, bad links or invalid configuration never expose notice',async()=>{
  for(const settings of [{actor:other},{ready:false},{approved:false},{link:'javascript:invalid'},{link:'https://foo:bar@example.invalid'},{key:''}]){
    const app=fixture(settings);
    for (const body of [{action:'profiles'},{action:'history',agent_id:'ops01'},{action:'workdesk_notice'}]) {
      const result=await app.call(body);
      assert.equal(result.body.workdesk,undefined);
      assert.ok(!JSON.stringify(result.body).includes(url));
    }
  }
  assert.equal((await fixture({actor:null}).call({action:'workdesk_notice'})).code,401);
});
