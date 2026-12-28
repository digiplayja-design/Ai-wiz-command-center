import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runPrivateReview} from './pilot.mjs';
const roles=['lead','first','second','third','review'];
const mock=(steps,hold=-1)=>async ({role,index})=>{
  steps.push(index);
  assert.equal(role,roles[index]);
  return {role,flagged:index===hold,stop:index===hold,route:roles.slice(1),text:'Private. Never return this.'};
};
test('real local Temporal, two workers, one resume, deterministic replay and no repeats',async()=>{
  const steps=[];
  const r=await runPrivateReview({roles,dispatch:mock(steps)});
  assert.deepEqual(steps,[0,1,2,3,4]);
  assert.equal(r.state,'review');assert.equal(r.completed,5);
  assert.equal(r.workers,2);assert.equal(r.resumes,1);assert.ok(r.replayVerified);
  assert.ok(!JSON.stringify(r).includes('Private.'));
});
test('a held coordinator prevents downstream work',async()=>{
  const steps=[];
  const result=await runPrivateReview({roles,dispatch:mock(steps,0)});
  assert.deepEqual(steps,[0]);assert.equal(result.state,'held');
});
test('a worker exception never repeats or forwards customer details',async()=>{
  let calls=0;
  await assert.rejects(runPrivateReview({roles,dispatch:async()=>{calls++;throw Error('customer text')}}),e=>!String(e).includes('customer text'));
  assert.equal(calls,1);
});
