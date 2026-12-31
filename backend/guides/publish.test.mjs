import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {ledger} from '../gas2/core/ledger.mjs';
import {publicationStore,verifyLines,publishOnce} from './publish.mjs';

const approval='publication:guides177';
const digest='85886cc9ac0daf0bfd9b6a5aecef5971c56055a5cb7e1b73af733f10fdb8a9ba';
const lineRule=(scope,id)=>({scope,id,paused:false,concurrent:1,dailyUsd:1.62,monthlyUsd:1.62});
const user={id:'rici-guides'};
const rules=[lineRule('feature','narration'),lineRule('background','*')];

export function fixture(){
  const secret=randomBytes(32).toString('hex');
  const policy={version:1,policies:[lineRule('global','*'),lineRule('agent','tech01'),
    lineRule('provider','openai'),...rules.map(x=>({...x,paused:true,concurrent:0,dailyUsd:0,monthlyUsd:0}))]};
  const grant={digest,active:true,expires:Date.now()+100000,cap:1620000,reserved:0,policyVersion:1,policyRevision:1,rules};
  const state={policy:{v:policy,rev:1},[approval]:{v:structuredClone(grant),rev:1}};
  const store={
    async read(keys){return structuredClone(Object.fromEntries(keys.filter(k=>state[k]).map(k=>[k,state[k]])));},
    async commit(expected,pending){
      for(const [k,v] of Object.entries(expected))if((state[k]?.rev??0)!==v)return false;
      for(const [k,v] of Object.entries(pending)){
        assert.ok(Object.hasOwn(expected,k));
        state[k]={rev:expected[k]+1,v:structuredClone(v)};
      }
      return true;
    }
  };
  const config={secret,developer:()=>false,marginPilot:true,
    cards:{narration:{approved:true,providers:{openai:500},maxUnits:40}},
    defaultUser:{paused:false,concurrent:1,dailyUsd:1.62,monthlyUsd:1.62}};
  const regular=ledger({...config,store});
  const scoped=ledger({...config,store:publicationStore(store)});
  const reserve=(key,book=scoped)=>book.reserve({user,agent:'tech01',feature:'narration',
    worker:true,background:true,planGrant:0,units:40,key:'fixed-step:'+key,
    fingerprint:book.digest('fixed-step',key)});
  const finish=hold=>regular.finish({id:hold.id,user,outcome:'completed'});
  return {state,store,secret,regular,reserve,finish};
}
test('one-time grant cannot be used by other workers or reused after 81 reservations',async()=>{
  const f=fixture();
  const policy=structuredClone(f.state.policy);
  await assert.rejects(f.reserve('x',f.regular),{code:'paused'});
  for(let i=0;i<81;i++){
    const h=await f.reserve(i);
    await f.finish(h);
    const r=f.state['run:'+h.id].v;
    assert.equal(r.used,0);
    assert.equal(r.rate.total,20000);
    assert.equal(r.cost,null);
    assert.equal(r.status,'completed');
  }
  await assert.rejects(f.reserve(82),{code:'closed'});
  assert.equal(f.state[approval].v.reserved,1620000);
  assert.equal(f.state[approval].v.active,false);
  assert.deepEqual(f.state.policy,policy);
});
test('duplicate and concurrent reservations do not cause a second spend',async()=>{
  const f=fixture();
  const results=await Promise.allSettled([f.reserve(1),f.reserve(1)]);
  const wins=results.filter(x=>x.status==='fulfilled');
  assert.equal(wins.length,1);
  await f.finish(wins[0].value);
  await assert.rejects(f.reserve(1),{code:'duplicate'});
  assert.equal(f.state[approval].v.reserved,20000);
});
test('disabled or unavailable company guards, changed grant, and stale approvals block sponsor holds',async()=>{
  for(const change of [
    s=>s.policy.v.policies[0].paused=true,s=>s.policy.v.policies[1].concurrent=0,
    s=>s.policy.v.policies[2].dailyUsd=0,s=>s.policy.v.policies.shift(),
    s=>s.policy.v.policies.pop(),s=>s[approval].v.expires=0,s=>s.policy.rev++,
    s=>s[approval].v.cap++,s=>s[approval].v.active=false,s=>s[approval].v.rules[0].dailyUsd++,
    s=>s['margin-stop:narration']={rev:1,v:{until:Date.now()+60000}}
  ]){
    const f=fixture();
    change(f.state);
    await assert.rejects(f.reserve('blocked'));
    assert.equal(f.state[approval].v.reserved,0);
  }
});
test('no provider requests from missing approvals, disabled enforcement, or arbitrary content',async()=>{
  const f=fixture();
  let attempted=0;
  const args={...f,database:{from(){throw Error('unexpected read');}},gas:{mode:()=> 'enforce'},speak:()=>{attempted++;}};
  await assert.rejects(publishOnce({...args,gas:{mode:()=> 'shadow'}}));
  delete f.state[approval];
  await publishOnce(args);
  assert.throws(()=>verifyLines(Array.from({length:81},()=>({clip:'0'.repeat(64),script:'example'}))));
  assert.equal(attempted,0);
});
