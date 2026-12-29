import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createIndex} from './feed.mjs';
test('An expired message leaves the full chat window as a new one arrives',async()=>{
 const rows=Array.from({length:51},(_,i)=>({id:randomUUID(),seq:i+1,body:'Example'}));
 const peer=randomUUID(),actor=randomUUID(),c=createIndex();
 let dumped_ids=[];
 const db={rpc:async()=>({data:{items:rows.slice(-51),dumped_ids}})};
 const first=await c.messages(db,actor,{peer});
 const removed=rows[10].id;
 dumped_ids=[removed];
 rows.push({id:randomUUID(),seq:52,body:'New'});
 const next=await c.messages(db,actor,{peer,after:first.after,revision:first.revision});
 assert.equal(next.reset,true);
 assert.equal(next.items.length,50);
 assert.equal(next.items.at(-1).seq,52);
 assert.equal(next.items.some(row=>row.id===removed),false);
});
