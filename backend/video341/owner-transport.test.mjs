import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {gate,installStudio341} from './studio.mjs';
import {installSocial35} from '../social/owner35/routes.mjs';
import {installWorkspace35} from '../social/owner35/workspace.mjs';

const mobile='http://127.0.0.1:46127',site='https://www.korlixdeveloper.com';
const identity = {actor:randomUUID(),session:randomUUID(),enabled:true};
const token='Bearer '+'t'.repeat(32), device='a'.repeat(64);
function fixture(t) {
  const state={owner:identity,verified:0,reads:0,parsed:0};
  for (const [key,value] of Object.entries({
    SUPABASE_URL:'https://db.invalid', SUPABASE_ANON_KEY:'stub',SUPABASE_SERVICE_ROLE_KEY:'stub',
    KORLIX_GAS2_MOBILE_OWNER_ORIGIN:mobile
  })) {
    const saved=process.env[key];process.env[key]=value;
    t.after(()=>{if(saved===undefined) delete process.env[key];else process.env[key]=saved});
  }
  t.mock.method(globalThis,'fetch',async (url,request)=>{
    const body=JSON.parse(request.body);
    if(url==='https://db.invalid/rest/v1/rpc/korlix_video341_gate'){
      state.verified++;
      assert.equal(request.headers.authorization,token);
      assert.equal(body.device341,device);
      return Response.json(state.owner);
    }
    assert.equal(url,'https://db.invalid/rest/v1/rpc/korlix_video341_ledger');
    assert.equal(body.o,identity.actor);assert.equal(body.sid341,identity.session);
    assert.equal(body.device341,device);assert.equal(body.op,'list');
    state.reads++;
    return Response.json({held:0,jobs:[]});
  });
  const routes=new Map();
  const app={get:(k,...fn)=>routes.set(k,fn),post:(k,...fn)=>routes.set(k,fn)};
  installStudio341(app,{json:()=>((_req,_res,next)=>{state.parsed++;next()})});
  const deps={database:{},authenticate:async req=>({id:req.actor}),authorize:gate,
    env:{KORLIX_OWNER_SOCIAL35_ENABLED:'1'},autoStart:false};
  const social=installSocial35(app,deps);
  installWorkspace35(app,deps);
  t.after(()=>social.stop());
  state.invoke=async(path,{origin=mobile,bearer=token,id=identity.actor,deviceId=device}={})=>{
    const res={code:200,locals:{},set(k,v){this[k]=v},status(n){this.code=n;return this},json(x){this.body=x}};
    const req={method:path.endsWith('capabilities35')?'GET':'POST',actor:id,
      query:{},body:{op:'list',project:randomUUID()},
      get:k=>({origin,authorization:bearer,'x-korlix-device':deviceId})[k]};
    assert.ok(routes.has(path));
    for(const step of routes.get(path)){
      let go=false;await step(req,res,()=>{go=true});if(!go)break;
    }
    assert.equal(res['Cache-Control'],'private, no-store');
    return res;
  };
  return state;
}
const studio='/api/studio341',social='/api/social/capabilities35',workspace='/api/social/state35';

test('configured owner app and website both verify identity before access',async t=>{
  const f=fixture(t);
  for(const origin of [mobile,site,'https://korlixdeveloper.com']){
    assert.equal((await f.invoke(studio,{origin})).body.enabled,true);
    assert.equal((await f.invoke(social,{origin})).body.version,35);
  }
  assert.equal(f.verified,6);assert.equal(f.reads,3);assert.equal(f.parsed,3);
});
test('missing mobile configuration or unsupported transport is denied before parsing',async t=>{
  const f=fixture(t);
  for (const path of [studio,social,workspace]){
    for(const origin of ['http://localhost:46127','http://127.0.0.1:46128','https://example.invalid',null,'null']){
      assert.equal((await f.invoke(path,{origin})).code,403);
    }
    for(const setting of ['', 'true', 'http://localhost:46127']){
      process.env.KORLIX_GAS2_MOBILE_OWNER_ORIGIN=setting;
      assert.equal((await f.invoke(path)).code,403);
    }
    process.env.KORLIX_GAS2_MOBILE_OWNER_ORIGIN=mobile;
    assert.equal((await f.invoke(path,{bearer:null})).code,403);
    assert.equal((await f.invoke(path,{deviceId:''})).code,403);
  }
  assert.equal(f.verified,0);assert.equal(f.reads,0);assert.equal(f.parsed,0);
  delete process.env.KORLIX_GAS2_MOBILE_OWNER_ORIGIN;
  assert.equal((await f.invoke(studio,{origin:site})).code,200);
});
test('an unverified owner, a revoked session or a mismatched Social identity never sees private data',async t=>{
  const f=fixture(t);
  for(const path of [studio,social,workspace]){
    for(const owner of [null,{actor:identity.actor},{session:identity.session}]){
      f.owner=owner;
      assert.equal((await f.invoke(path)).code,403);
    }
  }
  for(const path of [social,workspace]){
    f.owner=identity;
    assert.equal((await f.invoke(path,{id:randomUUID()})).code,403);
    f.owner={...identity,enabled:false};
    assert.equal((await f.invoke(path)).code,403);
  }
  assert.equal(f.reads,0);assert.equal(f.parsed,0);
});
