import test from 'node:test';
import assert from 'node:assert/strict';
import {refreshAvailability} from '../private/availability.mjs';
const spec={slug:'sample-consult',date:'2030-02-01'};
const first=()=>Response.json({context_token:'a'.repeat(64)},{headers:{'set-cookie':'korlix_sched_browser='+'b'.repeat(64)+'; HttpOnly'}});
test('calendar uses only two fixed local availability paths and never books',async()=>{
 const calls=[];
 const ok=await refreshAvailability({...spec,url:'https://example.invalid',book:true},{port:'8080',request:async(...args)=>{
   calls.push(args);return calls.length===1?first():Response.json({});
 }});
 assert.equal(ok,true);
 assert.deepEqual(calls.map(c=>c[0]),['context','slots'].map(k=>'http://127.0.0.1:8080/api/scheduling/public/sample-consult/'+k));
 assert.deepEqual(JSON.parse(calls[1][1].body),{date:spec.date,context_token:'a'.repeat(64)});
 assert.ok(calls.every(c=>c[1].redirect==='error'&&!c[1].headers.authorization));
 assert.ok(!calls[0][1].headers.cookie);
});
test('no redirects, outside destination, malformed credentials or automatic retries',async()=>{
 let n=0;
 const request=async()=>{n++;return Response.json({context_token:'unsafe'})};
 for(const slug of ['../book','some/path','x?query','https://bad.invalid'])assert.equal(await refreshAvailability({...spec,slug},{request}),false);
 assert.equal(await refreshAvailability(spec,{port:'123/api',request}),false);
 assert.equal(n,0);
 assert.equal(await refreshAvailability(spec,{request}),false);assert.equal(n,1);
 const down=async()=>{n++;if(n===2)return first();throw Error()};
 assert.equal(await refreshAvailability(spec,{request:down}),false);assert.equal(n,3);
});
