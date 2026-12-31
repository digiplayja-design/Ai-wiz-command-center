import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {installMemberReads35} from './routes.mjs';

function fixture(t){
 const routes=new Map(),calls=[];
 const current={id:randomUUID(),email_confirmed_at:new Date().toISOString()};
 const f={current,active:current,calls,rows:[{id:randomUUID(),seq:1}]};
 const service=installMemberReads35({get:(path,fn)=>routes.set(path,fn)},{
   requireUser:async()=>f.active,
   authenticate:async()=>f.current,
   database:{rpc:async(name,body)=>{
     calls.push([name,body]);
     assert.equal(body.p_actor,current.id);
     if(f.deny)return {error:{code:'42501'}};
     return {data:{items:f.rows}};
   }},
   avatars:(_,data)=>data
 });
 t.after(()=>service.stop());
 f.invoke=async(op,query={},onData=()=>false)=>{
   const route=routes.get('/api/social/member35/'+op);
   const res=Object.assign(new EventEmitter(),{
     statusCode:200,frames:[],status(n){this.statusCode=n;return this},set(n,v){this[n]=v},
     json(v){this.body=v},write(s){this.headersSent=true;this.frames.push(s);return onData(service)},end(){this.writableEnded=true}
   });
   await route({method:'GET',query,get:k=>k==='authorization'?'Bearer fixture':null},res);
   assert.equal(res['Cache-Control'],'private, no-store');
   return res;
 };
 f.routes=routes;
 return f;
}
test('member API is read-only and cannot select the private queue, owner data or an actor',async t=>{
 const f=fixture(t);
 assert.deepEqual([...f.routes.keys()].sort(),['capabilities35','discover35','events35','messages35','playback35','wall35'].map(op=>'/api/social/member35/'+op));
 assert.equal((await f.invoke('capabilities35')).body.uploads,false);
 for(const query of [{actor:randomUUID()},{p_actor:randomUUID()},{feed:['all']},{draft:'true'},{session:randomUUID()}]){
   assert.equal((await f.invoke('playback35',query)).statusCode,400);
 }
 f.current={...f.current,is_anonymous:true};
 assert.equal((await f.invoke('wall35')).statusCode,403);
 f.current={...f.current,is_anonymous:false,email_confirmed_at:null};
 assert.equal((await f.invoke('messages35')).statusCode,403);
 assert.equal(f.calls.length,0);
});
test('each feed, group and discovery read uses the signed-in actor and existing visibility checks',async t=>{
 const f=fixture(t),other=randomUUID();
 assert.equal((await f.invoke('wall35',{member:other})).body.items.length,1);
 assert.equal((await f.invoke('messages35',{group:other})).body.items.length,1);
 assert.equal((await f.invoke('discover35')).body.items.length,1);
 assert.deepEqual(f.calls.map(([name,p])=>[name,p.p_action]),[
   ['korlix_social_v1','wall'],['korlix_social_media_chat_v1','group_messages'],['korlix_social_discover_v1','discover_videos']]);
 f.deny=true;
 assert.equal((await f.invoke('messages35',{peer:other})).statusCode,403);
 assert.equal((await f.invoke('playback35',{id:other})).statusCode,403);
});
test('event stream closes without a fresh read after member identity or email changes',async t=>{
 for(const patch of [{id:randomUUID()},{email_confirmed_at:null},{is_anonymous:true}]){
   const f=fixture(t),group=randomUUID();
   const result=await f.invoke('events35',{group},service=>{
     f.active={...f.current,...patch};
     service.changed(f.current.id,'group_send',{group});return true;
   });
   assert.equal(result.writableEnded,true);
   assert.equal(f.calls.length,1);
   assert.equal(result.frames.length,1);
 }
});
