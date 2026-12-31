import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {registerEnterpriseBusinessAccess} from '../enterprise_business_access.mjs';
import {createContactStore} from '../contacts_crm/store.mjs';
import {crmVoiceSessionGuard} from '../contacts_crm/voice.mjs';
import {requireFieldProofEnterprise} from '../fieldproof/access.mjs';
import k135zGate5Contract from '../k135z_zoom/b5b_contract.cjs';
import {assertResponseAuthority,createMeetingResponses} from '../k135z_zoom/meeting_response.cjs';

// Load the production callbacks without starting listeners, schedulers or paid services.
const source=readFileSync(new URL('../server.js',import.meta.url),'utf8');
function code(start,end) {
  const a=source.indexOf(start), b=source.indexOf(end,a+1);
  assert.ok(a>=0 && b>a,start);
  return source.slice(a,b);
}
const gates=vm.runInNewContext(
  code('function createK135zGate5Wiring(', '// K135Z_GATE5_TRUSTED_WIRING_END')+'\ncreateK135zGate5Wiring',
  {k135zGate5Contract,k135zGate5Vault:{UnavailableZoomRepository:class {}}});
const user={id:randomUUID()}, agentId='nova', other=randomUUID();
function fixture(tier='basic') {
  const f={profile:{id:user.id,is_disabled:false,tier},user,agent:{id:agentId,active:true}};
  const requireUser=async()=>f.user;
  const database={from(table){
    assert.equal(table,'user_profiles');
    return {select(columns){
      assert.ok(columns.includes('id') && columns.includes('is_disabled'));
      return {eq(k,v){
        assert.equal(k,'id');assert.equal(v,user.id);
        return {maybeSingle:async()=>({data:f.profile,error:f.error})};
      }};
    }};
  }};
  const map=new Map(),register=(path,fn)=>map.set(path,fn);
  registerEnterpriseBusinessAccess({use:register,post:register},{database,requireUser});
  map.set('crm',crmVoiceSessionGuard({requireUser,database}));
  f.business=async path=>{
    const response={set(){},status(n){this.code=n;return this},json(){}};
    await map.get(path)({method:'POST',body:{business_ids:[other]},query:{crm:'1'}},response,()=>{response.code=200});
    return response.code;
  };
  f.crm=createContactStore(database);
  f.photo=()=>requireFieldProofEnterprise(database,user.id);
  f.zoom=gates({database,authenticateUser:requireUser,loadAgentProfile:async({client,userId,agentId:requested})=>{
    assert.equal(client,database);assert.equal(userId,user.id);
    return requested===agentId?f.agent:null;
  }});
  return f;
}
const features=['/api/inventory','/api/bookkeeping/businesses','/api/bookkeeping/tax-prep','crm'];
for (const tier of ['basic','pro','ultra','enterprise']) {
  test(tier+' members can reach their own business, photo and meeting tools without a change to their plan',async()=>{
    const f=fixture(tier);
    for(const path of features)assert.equal(await f.business(path),200,path);
    assert.ok(await f.crm.enterprise(user.id));
    assert.equal((await f.photo()).tier,tier);
    const req={query:{agentId}};
    const actor=await f.zoom.authenticateRequest(req);
    assert.equal(actor.userId,user.id);
    assert.equal(actor.tenantId,user.id);
    assert.ok(await f.zoom.resolveEnterprise(actor,req));
    assert.ok(await f.zoom.authorizeAgent(actor,req));
    assert.ok(await f.zoom.authorizeStoredIdentity(actor));
    assert.equal(f.profile.tier,tier);
    f.profile.is_disabled=true;
    assert.equal(await f.zoom.authorizeStoredIdentity(actor),false);
  });
}
test('disabled, missing, unverified or mismatched account state fails closed',async()=>{
  const f=fixture(),req={query:{agentId}};
  const actor=await f.zoom.authenticateRequest(req);
  for(const profile of [null,{...f.profile,id:other},{...f.profile,is_disabled:true},{id:user.id}]){
    f.profile=profile;
    for(const path of features)assert.equal(await f.business(path),403,path);
    assert.equal(await f.crm.enterprise(user.id),false);
    await assert.rejects(f.photo(),{status:403});
    assert.equal(await f.zoom.resolveEnterprise(actor,req),false);
  }
  f.error=Error('private');
  for(const path of features)assert.equal(await f.business(path),503,path);
  await assert.rejects(f.photo(),{status:503});
  await assert.rejects(f.zoom.resolveEnterprise(actor,req),{status:503});
});
test('anonymous sign-in, forged tenant, inactive agent, and stolen request identity are rejected',async()=>{
  const f=fixture(),req={query:{agentId}};
  for(const id of [null,{...user,is_anonymous:true}]){
    f.user=id;
    for(const path of features)assert.equal(await f.business(path),401,path);
    await assert.rejects(f.zoom.authenticateRequest(req),{status:401});
  }
  f.user=user;
  for(const extra of [{body:{user_id:other}},{headers:{'x-korlix-tenant-id':other}}]){
    await assert.rejects(f.zoom.authenticateRequest({...req,...extra}),{status:403});
  }
  const actor=await f.zoom.authenticateRequest(req);
  assert.equal(await f.zoom.resolveEnterprise(actor,{...req}),false);
  assert.equal(await f.zoom.authorizeAgent({...actor,agentId:'other'},req),false);
  assert.equal(await f.zoom.authorizeStoredIdentity({...actor,tenantId:other}),false);
  f.agent.active=false;
  assert.equal(await f.zoom.authorizeAgent(actor,req),false);
  assert.equal(await f.zoom.authorizeStoredIdentity(actor),false);
});
test('CRM lookups can only return the current user’s active contacts',async()=>{
  const row={id:randomUUID(),user_id:other,archived_at:null};
  const store=createContactStore({from(name){
    assert.equal(name,'korlix_contacts');
    const filter={};
    return {select(){return this},eq(k,v){filter[k]=v;return this},is(k,v){return this.eq(k,v)},
      async maybeSingle(){return {data:Object.keys(filter).every(k=>row[k]===filter[k])?row:null}}};
  }});
  await assert.rejects(store.get(user.id,row.id),{status:404});
  assert.equal(await store.get(other,row.id),row);
  row.archived_at='yesterday';
  await assert.rejects(store.get(other,row.id),{status:404});
});
test('image access stays available on every plan with its original daily request and credit caps',()=>{
  const limits=vm.runInNewContext(
    code('function getTierLimits(', 'function getMonthKey(')+
    code('function checkUsageAllowed(', 'async function incrementUsage(')+
    code('function hasProUploadAccess(', 'function getUploadMimeType(')+
    '\n({getTierLimits,checkUsageAllowed,hasAdvancedUploadAccess,hasProUploadAccess})',
    {hasUnlimitedAccess:()=>false});
  for(const tier of ['basic','pro','ultra','enterprise']){
    assert.equal(limits.hasAdvancedUploadAccess(tier),true);
    assert.equal(limits.hasProUploadAccess(tier),true);
    const {dailyRequestLimit,dailyCreditLimit}=limits.getTierLimits(tier);
    const allowed=usageCounter=>limits.checkUsageAllowed({profile:{tier},usageCounter,creditsNeeded:1}).allowed;
    assert.equal(allowed({credits_used:dailyCreditLimit-1}),true);
    assert.equal(allowed({credits_used:dailyCreditLimit}),false);
    assert.equal(allowed({standard_generations:dailyRequestLimit}),false);
  }
});
test('meeting responses still require a live capture, listening permission and host authority',()=>{
  const principal={userId:user.id,tenantId:user.id,agentId};
  const context={...principal,generation:1,streamId:'stream',sessionId:'session',meetingUuid:'meeting'};
  const row={validForMs:3000,authority:{viewerAuthorized:true,hostAuthorized:true,listeningAuthorized:true},
    record:{snapshot:{context,state:'listening'}}};
  assertResponseAuthority(principal,context,row,true);
  for(const key of Object.keys(row.authority)){
    assert.throws(()=>assertResponseAuthority(principal,context,{...row,authority:{...row.authority,[key]:false}},true),{status:403});
  }
  assert.throws(()=>assertResponseAuthority(principal,context,row,false),{status:403});
  assert.throws(()=>assertResponseAuthority({...principal,userId:other},context,row,true),{status:409});
});
test('the meeting response limit stops further provider requests',async()=>{
  let calls=0;
  const responses=createMeetingResponses({env:{OPENAI_API_KEY:'dummy'},now:()=>10,fetchImpl:async()=>{
    calls++;
    return Response.json({choices:[{message:{content:'From the recent captions, hello.'},finish_reason:'stop'}]});
  }});
  const principal={userId:user.id,tenantId:user.id,agentId};
  const context={...principal,generation:1,streamId:'stream',sessionId:'session',meetingUuid:'meeting'};
  const run=()=>responses.run({kind:'response',principal,body:{context},signal:new AbortController().signal,
    check:async()=>({bindingRevision:1,authorityRevision:1,record:{snapshot:{revision:1}}}),
    preview:()=>({context,lines:[{speaker:'Test',text:'Hello.'}]})});
  for(let i=0;i<20;i++)await run();
  await assert.rejects(run(),{status:429});
  assert.equal(calls,20);
});
test('business voice checks monthly usage and keeps the company sales line separate',async()=>{
  const f=fixture();
  const meter={remainingSessions:1,remainingSeconds:61,remainingTokens:35};
  let calls=0;
  const db={
    from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:f.profile})})})}),
    rpc:async(name,p)=>{
      calls++;assert.equal(name,'korlix_live_convo_get_usage');
      assert.equal(p.p_user_id,user.id);assert.equal(p.p_tier,f.profile.tier);
      return {data:meter};
    }
  };
  const {voiceAccess}=vm.runInNewContext(
    '({'+code('voiceAccess:async (user,privateSales=false)=>','previewAccess:async user=>')+'})',{
      supabaseAdmin:db,korlixLiveConvoBuild131EntitlementForUser:()=>({unlimited:false}),
      korlixLiveConvoBuild131LimitsForEntitlement:profile=>({tier:profile.tier}),
      korlixLiveConvoBuild129RpcValue:value=>value
    });
  assert.equal((await voiceAccess(user,true)).allowed,false);
  assert.equal(calls,0);
  assert.equal((await voiceAccess(user)).allowed,true);
  meter.remainingSeconds=59;
  assert.equal((await voiceAccess(user)).allowed,false);
  meter.remainingSeconds=120;
  f.profile.tier='enterprise';
  assert.equal((await voiceAccess(user,true)).allowed,true);
  f.profile.is_disabled=true;
  assert.equal((await voiceAccess(user)).allowed,false);
  assert.equal(calls,3);
});
test('FieldProof checks the signed-in account before the original photo review debit',async()=>{
  const f=fixture();
  let count=0;
  const {aiAccess}=vm.runInNewContext('({'+code(
    "aiAccess: async user => {\n    if (!process.env.OPENAI_API_KEY) return {allowed:false,status:503,reason:'KORLIX photo",
    'review: data => reviewEvidence(')+'})',{
    process:{env:{OPENAI_API_KEY:'dummy'}},FIELDPROOF_CREDIT_COST:1,getOrCreateProfile:async()=>f.profile,
    getOrCreateUsageCounter:async id=>{assert.equal(id,user.id);count++;return {id:'counter'}},
    checkUsageAllowed:({profile,usageCounter,creditsNeeded})=>{
      assert.equal(profile,f.profile);assert.equal(usageCounter.id,'counter');assert.equal(creditsNeeded,1);
      return {allowed:false};
    }
  });
  const denied=await aiAccess(user);
  assert.equal(denied.allowed,false);assert.equal(denied.status,429);
  for (const actor of [{...user,is_anonymous:true},{id:other}])assert.equal((await aiAccess(actor)).status,403);
  assert.equal(count,1);
});
