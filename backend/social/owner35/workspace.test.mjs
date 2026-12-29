import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {state35,rici35,installWorkspace35} from './workspace.mjs';
const owner={actor:id(),session:id(),enabled:true},request=id();
test('Reviewed actions bind to authenticated owner and send only necessary fields', async()=>{
 for(const [op,fields] of [['quote',{post_id:id(),request:'test'}],['meeting',{group_id:id(),time:Date.now()+86400000,project:'test'}]]){
  const result=id();
  let count=0;
  const db={rpc:async(name,args)=>{
   assert.equal(name,'korlix_social35_link');
   assert.deepEqual(args,{p_actor:owner.actor,p_session:owner.session,op,packet:{confirmed:true,...fields}});
   return {data:{id:result,duplicate:!!count++}};
  }};
  const q={op,...fields,id:request,guests:['unused'],recipient:'unused',p_actor:id()};
  await assert.rejects(state35(db,owner,q),{social35:400});
  const reviewed={...q,confirmed:true};
  assert.deepEqual(await state35(db,owner,reviewed),{id:result,duplicate:false});
  assert.deepEqual(await state35(db,owner,{...reviewed,id:id()}),{id:result,duplicate:true});
  assert.equal(count,2);
  await assert.rejects(state35({rpc:async()=>({data:{code:403}})},owner,reviewed),{social35:403});
 }
});
test('Account or session mismatch cannot reach data layer',async()=>{
 const routes={},app={post:(k,fn)=>routes[k]=fn};
 const replies=[];
 const res={set(){},status(n){replies.push(n);return this},json(){}};
 installWorkspace35(app,{database:{rpc:()=>assert.fail()},authenticate:async()=>({id:id()}),authorize:async()=>owner,env:{KORLIX_OWNER_SOCIAL35_ENABLED:'1'}});
 for(const handler of Object.values(routes))await handler({body:{op:'quote'},get:()=>''},res);
 assert.deepEqual(replies,[403,403]);
});
test('User confirmation, spending reservations and live session checks precede any Rici call',async()=>{
 let sent=0,held=0;
 const q={task:'Summarize',text:'Synthetic',id:id(),consent:true};
 const send=async(url,opts)=>{sent++;const data=JSON.parse(opts.body);assert.equal(data.model,'gpt-6-luna');assert.equal(data.max_output_tokens,650);assert.equal(data.store,false);return {ok:true,json:async()=>({status:'completed',output:[{content:[{type:'output_text',text:'OK'}]}]})}};
 const db={rpc:async()=>{held+=5;return{data:{reserved:5,total:held}}}};
 const ask=(data,active=true)=>rici35(db,owner,data,'mock',async()=>active,send);
 await assert.rejects(ask({...q,consent:false}),{social35:400});
 await assert.rejects(ask(q,false),{social35:403});
 assert.equal(held,0);
 assert.equal((await ask(q)).text,'OK');
 held=500;
 await assert.rejects(ask(q),{social35:429});
 assert.equal(sent,1);
});
