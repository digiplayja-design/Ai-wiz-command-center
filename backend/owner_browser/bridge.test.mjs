import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {inspectApprovedSample,checkBrowser} from './bridge.mjs';
import {readSample} from './sample.mjs';

test('an anonymous or malformed identity never accesses the private binding',async()=>{
 let calls=0;
 const db={rpc:async()=>{calls++;return {data:null}}};
 for(const user of [null,{id:'test'},{id:randomUUID(),is_anonymous:true}]){
   assert.equal(await checkBrowser({db,user}),false);
   await assert.rejects(inspectApprovedSample({db,user}));
 }
 assert.equal(calls,0);
});
test('a denied owner, disabled project or wrong plan cannot open a browser',async()=>{
 for(const record of [null, {ready:false}, {ready:true,plan:'other',project:randomUUID()}]){
   const user={id:randomUUID()};let calls=0;
   const db={async rpc(name,{p_owner}){calls++;assert.equal(name,'korlix_browser_config_v1');assert.equal(p_owner,user.id);return {data:record}}};
   await assert.rejects(inspectApprovedSample({db,user}),/stopped at configuration/);
   assert.equal(calls,1);
 }
});
test('sample fields may not introduce network destinations or markup',async()=>{
 let calls=0;
 const page={async goto(){calls++}};
 for(const fulfillment of ['<script>','https://example.invalid','',null]){
   await assert.rejects(readSample(page,{menuItems:2,fulfillment,checkout:'counter',booking:'none',delivery:false}));
 }
 assert.equal(calls,0);
});
test('a mismatch in the open section fails verification',async()=>{
 const sample={menuItems:2,fulfillment:'delivery',checkout:'counter',booking:'none',delivery:true};
 let expanded=false;
 const page={async goto(v){assert.ok(v.startsWith('data:text/html'));assert.ok(!v.includes('secret'))},
   locator(){return {async click(){expanded=true}}},async evaluate(){return expanded?{...sample,menuItems:3}:true}};
 await assert.rejects(readSample(page,{...sample,private:'secret'}));assert.equal(expanded,true);
});
