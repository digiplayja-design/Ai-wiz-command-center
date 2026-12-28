import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {ids} from '../private/core.mjs';
import {taskRequest,schemas,render,validRoute} from '../private/roles.mjs';
import { test } from 'node:test';
import OpenAI from 'openai';
import { createProvider } from '../private/provider.mjs';

// Exercise the actual SDK using an injected in-memory transport only.
const path = '/v1/agents/sessions';
const reference=randomBytes(8).toString('hex');
const lines=[
  'Cedar Cafe website proposal',
  'One-time setup fee of $427 USD.',
  'Includes a 24-item digital menu, shopping cart, pickup-only ordering, hosted payment checkout and integration with the existing booking system. No delivery.',
  'Training, taxes and support are excluded.',
  'The final design and contact details are pending.',
  'Status: Private draft. Unsent. Owner approval pending.'
];
const body=lines.join('\n\n');
const memory={body,reference};
const route=ids.slice(1);
const finding='Compare the browser and desktop observations to the saved scope.';
const facts={menuItems:24,fulfillment:'pickup',checkout:'hosted',booking:'existing',delivery:false};
const observation={browser:{...facts},desktop:{...facts}};
const described={menu:'24-item digital menu',ordering:'pickup-only ordering',payment:'hosted payment checkout',
  integration:'integration with the existing booking system',delivery:'No delivery'};
const namedMemory={reference,heading:lines[0],pricing:lines[1],scope:lines[2],exclusions:lines[3],pending:lines[4],status:lines[5]};
const job=(i,overrides={})=>({
  role:ids[i],attemptId:'attempt-'+i,question:ids[i]+', what was the last website quotation for Cedar Cafe, and what was its status? '+finding,
  memory,observation,...(i===4?{prior:verified()}:{}),...overrides
});
const answer=(i,overrides={})=>({
  business:'Cedar Cafe',amountMinorUnits:42700,currency:'USD',pricing:lines[1],scope:lines[2],
  exclusions:lines[3],pending:lines[4],status:lines[5],reference,observationsMatch:true,flagged:false,
  ...(i===0?{route:[...route]}:i===4?{draftsMatch:true}:{}),...overrides
});
const verified=()=>ids.slice(0,4).map((role,i)=>({role,text:render(role,answer(i),memory,observation).text}));
const expected={business:'Cedar Cafe',currency:'USD',setupCents:42700,billing:'one_time',
  ownerApprovalPending:true,sent:false,menuItemCount:24,fulfillment:'pickup_only',checkout:'hosted',
  integrateExistingBooking:true,exclusions:['training','taxes','support'],reference,observationsMatch:true};
const failure = status => Response.json({ error: { message: 'PRIVATE_DIAGNOSTIC' } }, { status });
test('a minor repeated word can be repaired without changing terms or calling a model again',()=>{
  const a=answer(0,{scope:lines[2].replace('with the','with the the')});
  const r=render('rici',a,memory,observation);
  assert.deepEqual(r.repairs,['scope']);assert.equal(r.text,body);
  for(const pricing of [lines[1].replace('$','-$'),lines[1].replace('$','$-'),lines[1].replace('427','428')])
    assert.ok(render('rici',{...a,pricing},memory,observation).guard);
  assert.ok(render('rici',{...a,scope:lines[2].replace('No','No no')},memory,observation).guard);
});
const usage = { input_tokens: 432, output_tokens: 123 };

function mock({ reply = i=>JSON.stringify(answer(i)), change, intercept, onRecord, completed=[], noUsage = false,usagePolicy } = {}) {
  const calls = [], audit = [];
  let session, turn, message, sequence = 0;
  const client = new OpenAI({
    apiKey: 'offline-example', baseURL: 'https://mock.invalid/v1', logLevel: 'off',
    organization: null, project: null,
    fetch: async (url, init) => {
      const { origin, pathname, searchParams } = new URL(url);
      assert.equal(origin, 'https://mock.invalid');
      const req = { method: init.method, pathname, searchParams,
        body: init.body && JSON.parse(init.body), beta: new Headers(init.headers).get('openai-beta') };
      calls.push(req);
      const replacement = intercept?.(req, { session, turn, message });
      if (replacement) return replacement;
      if (req.method === 'POST' && pathname === path) {
        const id = 'sess_' + ++sequence;
        session = { id, object: 'agent.session', status: 'idle', required_actions: [],
          metadata: req.body.metadata, expires_after: req.body.expires_after, spend_control: { limit: 4, consumed: noUsage ? null : 2 } };
        turn = { id: 'turn_' + sequence, session_id: id, object: 'agent.session.turn', subagent_id: null,
          status: 'completed', usage: noUsage ? null : usage };
        message = { id: 'msg_1', type: 'message', phase: 'final_answer', role: 'assistant',
          status: 'completed', turn_id: turn.id, content: [{ type: 'output_text', text: typeof reply==='function'?reply(sequence-1):reply }] };
        const scope = { session_id: id, turn_id: turn.id };
        const events = [
          { type: 'agent.session.created', session: { ...session, status: 'in_progress' } },
          { type: 'agent.session.turn.created', ...scope, turn: { ...turn, status: 'in_progress', usage: null } },
          { type: 'agent.session.turn.item.done', ...scope, item: message, output_index: 0 },
          { type: 'agent.session.turn.completed', ...scope, turn, usage: turn.usage },
          { type: 'agent.session.idle', session }
        ];
        change?.(events,sequence);
        const raw = events.map((e, i) => 'event: ' + e.type + '\ndata: ' +
          JSON.stringify({ ...e, event_id: 'event_' + i }) + '\n\n').join('');
        return new Response(raw + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (req.method === 'GET' && pathname === path + '/' + session.id) return Response.json(session);
      if (req.method === 'GET' && pathname === path + '/' + session.id + '/turns/' + turn.id) return Response.json(turn);
      if (req.method === 'GET' && pathname.endsWith('/items')) return Response.json({ data: [message], has_more: false });
      if (req.method === 'POST' && pathname.endsWith('/events')) return Response.json({});
      if (req.method === 'DELETE' && pathname === path + '/' + session.id) {
        return Response.json({ id: session.id, object: 'agent.session.deleted', deleted: true });
      }
      throw Error('Unexpected simulated request');
    }
  });
  const run = createProvider({ client, completed, usagePolicy,jobId:'example-job',record: entry => { audit.push(entry); onRecord?.(entry); } });
  return { calls, audit, generate:run };
}

const creates=h=>h.calls.filter(c=>c.method==='POST' && c.pathname===path);
const noLeaks=h=>{
  const audit=JSON.stringify(h.audit);
  assert.ok(!audit.includes(reference));
  assert.doesNotMatch(audit,/Cedar Cafe|427 USD|PRIVATE_DIAGNOSTIC|proposal|question|access_token|prior|prompt/);
};
const thread={followUp:'status',change:'add_delivery'};
const checks={
  followUpDecision:'private_draft_only',
  changeDecision:'owner_review_unpriced_base_unchanged'
};
const savedChecks=()=>ids.slice(0,4).map(role=>({role,...checks}));
test('each role reviews all three events once, with only Nova receiving prior decisions',async()=>{
  const h=mock({reply:i=>JSON.stringify(answer(i,checks))});
  for(const [i,role] of ids.entries()){
    const receipts=i===4?savedChecks():undefined;
    const result=await h.generate(job(i,{thread,receipts}));
    assert.equal(result.flagged,false);
    assert.deepEqual(result.recall,{...expected,...(i===4?{draftsMatch:true}:{}),threadChecked:true,...checks});
    assert.deepEqual(result.text.split('\n\n').sort(),[...lines].sort());
    const req=creates(h)[i].body;
    const content=JSON.parse(req.input);
    assert.equal(content.role,role);
    assert.deepEqual(content.events,['original website quotation request','status follow-up','request to add delivery']);
    assert.deepEqual(content.receipts,receipts);
    assert.deepEqual(content.prior,i===4?verified():undefined);
    assert.deepEqual(content.memory,namedMemory);
    assert.deepEqual(req.agent.tools,[]);
    assert.equal(req.spend_control.limit,4);
    const schema=req.agent.text.format.schema;
    for(const [key,value] of Object.entries(checks)){
      assert.ok(schema.required.includes(key));
      assert.deepEqual(schema.properties[key].enum,[value,'unresolved']);
      assert.ok(!schemas[role].required.includes(key));
    }
    const event=h.audit.find(e=>e.role===role&&e.event==='validated');
    assert.equal(event.threadChecked,true);
    assert.equal(event.followUpDecision,checks.followUpDecision);
    assert.equal(event.changeDecision,checks.changeDecision);
  }
  assert.equal(creates(h).length,5);
  assert.equal(h.audit.filter(e=>e.event==='deleted').length,5);
  noLeaks(h);
});
test('uncertain thread decisions do not get a verified receipt and never start the next role',async()=>{
  for(const conflict of [{changeDecision:'unresolved'},{followUpDecision:'contact'},{changeDecision:undefined},
    {status:'Approved.'},{amountMinorUnits:64200},{scope:lines[2].replace('No delivery','Includes delivery')}]){
    const h=mock({reply:JSON.stringify(answer(0,{...checks,...conflict}))});
    const result=await h.generate(job(0,{thread}));
    assert.ok(result.guard);
    assert.ok(h.audit.every(e=>!e.threadChecked&&e.event!=='validated'));
    assert.equal(h.audit.at(-1).event,'deleted');
    await assert.rejects(h.generate(job(1,{thread})));
    assert.equal(creates(h).length,1);
  }
});
test('untrusted events and incomplete or contradictory previous decisions are rejected before use',async()=>{
  const h=mock({completed:ids.slice(0,4)});
  for(const receipts of [undefined,[],savedChecks().reverse(),savedChecks().slice(1),
    savedChecks().map((d,i)=>i===2?{...d,changeDecision:'unresolved'}:d),
    savedChecks().map((d,i)=>i===1?{...d,sender:'untrusted'}:d)]){
    await assert.rejects(h.generate(job(4,{thread,receipts})));
  }
  for(const bad of [null,1,{...thread,fee:0},{...thread,change:'accept'},{followUp:'status'}]){
    await assert.rejects(h.generate(job(4,{thread:bad,receipts:savedChecks()})));
  }
  assert.equal(h.calls.length,0);
});
test('a thread can neither be removed nor expanded after the first paid attempt',async()=>{
  const h=mock({reply:JSON.stringify(answer(0,checks))});
  await h.generate(job(0,{thread}));
  await assert.rejects(h.generate(job(1)));
  await assert.rejects(h.generate(job(1,{thread,receipts:savedChecks()})));
  assert.equal(creates(h).length,1);
});

test('all five use verified observations and isolated sessions, only Nova sees the four drafts',async()=>{
  const h=mock();
  for(const [i,role] of ids.entries()){
    const request=job(i);
    const result=await h.generate(request);
    assert.equal(result.flagged,false);
    assert.deepEqual(result.recall,i===4?{...expected,draftsMatch:true}:expected);
    assert.ok(!result.text.includes(reference));
    for(const line of lines)assert.ok(result.text.includes(line));
    assert.deepEqual(result.route,i?undefined:route);
    assert.equal(result.inputTokens,432);
    assert.equal(result.outputTokens,123);
    const req=creates(h)[i].body;
    assert.deepEqual(JSON.parse(req.input),{role,question:request.question,memory:namedMemory,observation:{browser:described,desktop:described},...(i===4?{prior:verified()}:{} )});
    const publicPrompt=JSON.stringify(req.agent).replaceAll('observationsMatch','');
    assert.ok(request.question.endsWith(finding));
    assert.doesNotMatch(request.question,/[0-9$]/);
    assert.doesNotMatch(publicPrompt,/Cedar Cafe|427|USD|pickup|hosted|host a checkout page|booking|maintenance|taxes|provider fees|hosting|24-item|one-time|unsent|pending owner|shopping cart|digital menu/i);
    for(const name of ids.filter(x=>x!==role&&i>0&&i<4))assert.ok(!new RegExp('\\b'+name+'\\b','i').test(publicPrompt));
    assert.ok(!publicPrompt.includes(reference));
    assert.deepEqual(req.agent.text.format.schema,schemas[role]);
    assert.match(req.agent.instructions,/Independently compare both observation/);
    assert.match(req.agent.instructions,/set observationsMatch false and flagged true/);
    assert.ok(req.agent.text.format.schema.required.includes('observationsMatch'));
    assert.deepEqual(req.agent.text.format.schema.properties.observationsMatch,{type:'boolean'});
    assert.equal(req.agent.text.format.schema.additionalProperties,false);
    assert.equal(req.spend_control.limit,4);
    assert.equal(req.metadata.workflow,'korlix_private_owner_review');
    assert.deepEqual(Object.keys(req.metadata).sort(),['request_id','workflow']);
    assert.equal(req.agent.model,'gpt-6.1-terra');
    assert.deepEqual(req.agent.tools,[]);
    assert.equal(req.agent.multi_agent.enabled,false);
    assert.equal(req.environment.type,'none');
    assert.equal(h.calls.at(-1).method,'DELETE');
  }
  assert.equal(creates(h).length,5);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,5);
  assert.equal(new Set(creates(h).map(c=>c.body.metadata.request_id)).size,5);
  assert.equal(new Set(h.audit.filter(e=>e.event==='session').map(e=>e.session_id)).size,5);
  assert.equal(h.audit.filter(e=>e.event==='deleted').length,5);
  assert.ok(h.audit.every(e=>!('threadChecked' in e)));
  assert.deepEqual(h.audit.filter(e=>e.event==='validated').map(e=>[e.role,e.flagged,e.source,e.observationsMatch]),
    ids.map(role=>[role,false,'private_owner_review',true]));
  noLeaks(h);
  await assert.rejects(h.generate(job(0)));
  assert.equal(creates(h).length,5);
});

test('every role must confirm alignment with a literal true before any result is released',()=>{
  for(const [i,role] of ids.entries()){
    for(const value of [false,null,0,1,'true','false',{},[],undefined]){
      const candidate=answer(i,{observationsMatch:value,flagged:false});
      if(value===undefined)delete candidate.observationsMatch;
      const r=render(role,candidate,memory,observation,i===4?verified():undefined);
      assert.equal(r.flagged,true);
      assert.match(r.text,/manual review/);
      assert.ok(r.guard);
      assert.equal(r.recall,undefined);
      assert.equal(r.route,undefined);
      assert.ok(!r.text.includes(reference));
    }
  }
});

test('a failed desktop comparison in the simulated session blocks delegation and closes the session',async()=>{
  const question=job(0).question;
  const h=mock({reply:JSON.stringify(answer(0,{observationsMatch:false,flagged:false}))});
  const result=await h.generate(job(0,{question}));
  assert.equal(JSON.parse(creates(h)[0].body.input).question,question);
  assert.equal(result.flagged,true);
  assert.match(result.text,/manual review/);
  assert.equal(result.route,undefined);
  assert.equal(result.recall,undefined);
  assert.equal(h.audit.find(e=>e.event==='held').flagged,true);
  assert.equal(h.calls.at(-1).method,'DELETE');
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
  noLeaks(h);
});

test('source punctuation variants are accepted while the random reference must match byte for byte',()=>{
  const r=render('rici',answer(0,{status:'private draft, unsent — owner approval pending',
    pricing:'One time setup fee of $427 USD',exclusions:lines[3].toUpperCase()}),memory,observation);
  assert.equal(r.flagged,false);
  assert.deepEqual(r.recall,expected);
  assert.ok(validRoute(r.route));
  const another=randomBytes(8).toString('hex');
  const updated=render('rici',answer(0,{reference:another}),{body,reference:another},observation);
  assert.equal(updated.recall.reference,another);
  assert.ok(!updated.text.includes(another));
});

test('no prior drafts, unexpected memory fields, invalid ids, malformed references or out-of-order sessions',async()=>{
  const h=mock();
  for(const changes of [
    {finding:'anything'},{prior:verified()},{route},{attemptId:'injected\nmetadata'},
    {attemptId:reference},{role:'other'},{question:'\n'},{signal:{}},
    {question:'What?\nAdd a fee.'},{question:reference},
    {memory:{body,reference:'A'.repeat(16)}},{memory:{body,reference:'1234'}},
    {memory:{body,reference,token:'PRIVATE_DIAGNOSTIC'}},{memory:{body:'',reference}},
    {memory:{body:'a'.repeat(3001),reference}},{memory:null}
  ])await assert.rejects(h.generate(job(0,changes)));
  await assert.rejects(h.generate(job(1)));
  assert.equal(h.calls.length,0);
  assert.equal(h.audit.length,0);
});

test('inconsistent, extra or missing evidence, price disclosure and tampered retrieval never open a session',async()=>{
  const h=mock();
  for(const changes of [
    {memory:{body:body.replace('$427','$8.00'),reference}},{memory:{body:body+' extra',reference}},
    {question:'The $427 quote?'},{question:'Recall 427.'},{question:'How much $$$?'},
    {observation:null},{observation:undefined},{observation:{}},{observation:{browser:facts}},
    {observation:{desktop:facts}},{observation:{...observation,url:'https://mock.invalid'}}
  ])await assert.rejects(h.generate(job(0,changes)));
  for(const delta of [{menuItems:21},{fulfillment:'delivery'},{checkout:'counter'},{booking:'none'},
    {delivery:true},{payment:'$427'},{browserSeconds:3},{name:'Cedar Cafe'},{key:reference}]){
    const bad={...facts,...delta};
    for(const other of [{browser:bad,desktop:facts},{browser:facts,desktop:bad},{browser:bad,desktop:bad}]){
      await assert.rejects(h.generate(job(0,{observation:other})));
      assert.equal(render('rici',answer(0),memory,other).reason,'observation');
    }
  }
  assert.equal(h.calls.length,0);assert.equal(h.audit.length,0);
});

test('valid JSON with altered values is discarded and errors contain only the rejected field',async()=>{
  for(const [field,value] of Object.entries({
    reference:'not-a-reference',amountMinorUnits:427,pricing:'incorrect',scope:'invented scope',business:'other',
    currency:'EUR',exclusions:'free services',pending:'complete',status:'approved',route:[],observationsMatch:false
  })){
    const h=mock({reply:JSON.stringify(answer(0,{[field]:value}))});
    const result=await h.generate(job(0));
    assert.equal(result.reason,field);
    assert.equal(h.audit.find(x=>x.event==='held').reason,field);
    assert.ok(!result.recall&&!result.route&&result.flagged);
    assert.equal(h.calls.at(-1).method,'DELETE');
    await assert.rejects(h.generate(job(1)));
    noLeaks(h);
  }
});

test('malformed output is never echoed',async()=>{
  const h=mock({reply:'do not display PRIVATE_DIAGNOSTIC'});
  const result=await h.generate(job(0));
  assert.equal(result.reason,'schema');
  assert.ok(!JSON.stringify(result).includes('PRIVATE_DIAGNOSTIC'));
  assert.ok(!result.route&&!result.recall&&result.flagged);
  assert.equal(h.calls.at(-1).method,'DELETE');
  noLeaks(h);
});

test('incorrect price, currency, scope, terms, status, role or reference never passes',()=>{
  for(const changes of [
    {business:'other'},{amountMinorUnits:427},{amountMinorUnits:'42700'},{currency:'EUR'},
    {pricing:'Recurring fee of $427 USD.'},{scope:lines[2].replace('24','21')},
    {scope:lines[2].replace('pickup-only','delivery')},{scope:lines[2].replace('hosted','unhosted')},
    {scope:lines[2].replace('existing booking system','new system')},
    {exclusions:lines[3].replace('taxes','free hosting')},{pending:'Completed'},
    {status:'Sent. Approved.'},{status:lines[5]+' Email now.'},{flagged:true},
    {reference:randomBytes(8).toString('hex')},{reference:null},{reference:reference+' '},
    {route:[]},{route:['sales','daniel','operations','nova']},{extra:'PRIVATE_DIAGNOSTIC'}
  ]){
    const r=render('rici',answer(0,changes),memory,observation);
    assert.ok(r.flagged&&r.guard);
    assert.equal(r.route,undefined);
    assert.equal(r.recall,undefined);
    assert.ok(!r.text.includes(reference));
  }
  assert.equal(render('sales',answer(2,{route}),memory,observation).flagged,true);
});

test('a rejected specialist answer stops the next paid session',async()=>{
  const wrong=randomBytes(8).toString('hex');
  const h=mock({reply:i=>JSON.stringify(answer(i,i===1?{reference:wrong}:{}))});
  assert.equal((await h.generate(job(0))).flagged,false);
  assert.equal((await h.generate(job(1))).flagged,true);
  for(let i=0;i<5;i++)await assert.rejects(h.generate(job(i,{attemptId:'replay'+i})));
  assert.equal(creates(h).length,2);
  assert.ok(!JSON.stringify(h.audit).includes(wrong));
  noLeaks(h);
});

test('wrong JSON reference in the actual SDK response withholds routing and cleans up the session',async()=>{
  const h=mock({reply:JSON.stringify(answer(0,{reference:'not-a-reference'}))});
  const result=await h.generate(job(0));
  assert.equal(result.flagged,true);
  assert.equal(result.route,undefined);
  assert.equal(result.recall,undefined);
  assert.equal(h.calls.at(-1).method,'DELETE');
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
  noLeaks(h);
});

test('corrupt metadata, session limit, identity and attached subagents fail closed',async()=>{
  for(const change of [
    events=>{events[0].session.metadata.workflow='wrong'},
    events=>{events[0].session.metadata.request_id='another'},
    events=>{events[0].session.metadata.extra=reference},
    events=>{events[0].session.spend_control.limit=5},
    events=>{events[1].turn.subagent_id='unexpected'},
    events=>{events[3].turn.session_id='unrelated'},
    events=>{events[4].session.spend_control.consumed=-1}
  ]){
    const h=mock({change});
    await assert.rejects(h.generate(job(0)));
    await assert.rejects(h.generate(job(1)));
    assert.equal(creates(h).length,1);
    assert.equal(h.calls.at(-1).method,'DELETE');
    noLeaks(h);
  }
});

test('missing usage cannot unlock a second session even after read-only checks',async()=>{
  const h=mock({noUsage:true});
  const result=await h.generate(job(0));
  assert.equal(result.inputTokens,null);
  assert.equal(result.outputTokens,null);
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
  assert.equal(h.calls.filter(c=>c.method==='GET' && c.pathname.endsWith('/turns/turn_1')).length,9);
  assert.equal(h.calls.at(-1).method,'DELETE');
  noLeaks(h);
});

test('only a verified threaded receipt can advance on an authorized missing-count reservation',async()=>{
  const usagePolicy={job:'example-job',mode:'reserve_missing',reservedCents:4};
  for(const changed of [{job:'other'},{reservedCents:3},{allow:true},{mode:'ignore'}])
    assert.throws(()=>mock({usagePolicy:{...usagePolicy,...changed}}));
  const h=mock({usagePolicy,noUsage:true,reply:i=>JSON.stringify(answer(i+1,checks)),completed:['rici'],
    change:(events,n)=>{
      if(n===2)events[3].turn.usage=usage;
    }});
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,0);
  const a=await h.generate(job(1,{thread}));
  assert.deepEqual([a.inputTokens,a.outputTokens,a.consumedCents],[null,null,null]);
  assert.equal(h.audit.at(-1).event,'deleted');
  assert.equal((await h.generate(job(2,{thread}))).inputTokens,432);
  assert.equal(creates(h).length,2);
  noLeaks(h);
});

test('partial token reporting never enters the missing-count path',async()=>{
  const usagePolicy={job:'example-job',mode:'reserve_missing',reservedCents:4};
  const h=mock({usagePolicy,noUsage:true,reply:i=>JSON.stringify(answer(i,checks)),
    change:events=>{events[3].turn.usage={input_tokens:123}}});
  await assert.rejects(h.generate(job(0,{thread})));
  const receipt=h.audit.find(a=>a.event==='usage');
  assert.equal(receipt.inputTokens,123);
  assert.equal(receipt.outputTokens,null);
  assert.equal(h.audit.at(-1).event,'deleted');
  await assert.rejects(h.generate(job(1,{thread})));
  assert.equal(creates(h).length,1);
  noLeaks(h);
});

test('late usage is read from the existing completed root turn without another create',async()=>{
  let reads=0;
  const h=mock({noUsage:true,intercept:({method,pathname},{turn})=>{
    if(method==='GET'&&pathname.includes('/turns/')){
      assert.equal(pathname,path+'/sess_1/turns/turn_1');
      return Response.json({...turn,usage:++reads===2?usage:null});
    }
  }});
  const result=await h.generate(job(0));
  assert.equal(result.inputTokens,432);
  assert.equal(result.outputTokens,123);
  assert.equal(result.consumedCents,null);
  assert.equal(creates(h).length,1);
  assert.equal(h.calls.at(-1).method,'DELETE');
});

test('same-turn readback recovers a lost stream but a full 4 cent reservation cannot be reused',async()=>{
  const h=mock({change:events=>{events[4].session.spend_control.consumed=4;events.splice(2)}});
  const result=await h.generate(job(0));
  assert.equal(result.consumedCents,4);
  assert.equal(result.flagged,false);
  assert.equal(h.audit.filter(e=>e.event==='recovered').length,1);
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
});

test('concurrent replay, failed cleanup and a rate limit never create another paid attempt',async()=>{
  for(const intercept of [
    req=>req.method==='POST' && req.pathname===path?failure(429):null,
    req=>req.method==='DELETE'?failure(500):null
  ]){
    const h=mock({intercept});
    const both=await Promise.allSettled([h.generate(job(0)),h.generate(job(0,{attemptId:'parallel'}))]);
    assert.ok(both.every(r=>r.status==='rejected'));
    await assert.rejects(h.generate(job(0,{attemptId:'another'})));
    assert.equal(creates(h).length,1);
    noLeaks(h);
  }
});

test('independent business, fee and menu size bind to their own supply and no shared literals',async()=>{
  const memory2={reference:randomBytes(8).toString('hex'),body:body.replace('Cedar Cafe','Orchid').replace('$427','$846').replace('24-item','28-item')};
  const newFacts={...facts,menuItems:28};
  const observation2={browser:newFacts,desktop:newFacts};
  const h=mock({reply:()=>JSON.stringify(answer(0,{business:'Orchid',amountMinorUnits:84600,
    pricing:memory2.body.split('\n\n')[1],scope:memory2.body.split('\n\n')[2],reference:memory2.reference}))});
  const first=await h.generate(job(0,{memory:memory2,observation:observation2,question:'Check the Orchid website proposal.'}));
  assert.equal(first.flagged,false);
  assert.equal(first.recall.setupCents,84600);
  assert.equal(first.recall.menuItemCount,28);
  assert.equal(first.recall.business,'Orchid');
  assert.ok(!first.text.includes('Cedar Cafe'));
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
});

test('the final check never receives an incomplete, reordered, altered or embellished draft',async()=>{
  const h=mock({completed:ids.slice(0,4),reply:()=>JSON.stringify(answer(4))});
  const ok=verified();
  for(const prior of [undefined,[],ok.slice(0,3),ok.concat(ok[0]),[...ok].reverse(),
     ok.map((p,i)=>i===1?{...p,text:p.text+' Contact the owner.'}:p),
     ok.map((p,i)=>i===2?{...p,text:p.text.replace('$427','$928')}:p),
     ok.map((p,i)=>i===3?{...p,private:'secret'}:p)]){
    await assert.rejects(h.generate(job(4,{prior})));
  }
  assert.equal(h.calls.length,0);
  const result=await h.generate(job(4));
  assert.equal(result.recall.draftsMatch,true);
  assert.equal(h.audit.find(x=>x.event==='validated').draftsMatch,true);
  assert.equal(creates(h).length,1);
  noLeaks(h);
});
test('an unconfirmed final crosscheck holds the draft',async()=>{
  for(const draftsMatch of [false,null,'true',undefined]){
    const h=mock({completed:ids.slice(0,4),reply:()=>JSON.stringify(answer(4,{draftsMatch}))});
    const result=await h.generate(job(4));
    assert.equal(result.flagged,true);
    assert.equal(result.reason,'draftsMatch');
    assert.equal(h.audit.find(x=>x.event==='held').draftsMatch,false);
    assert.equal(h.calls.at(-1).method,'DELETE');
    assert.equal(creates(h).length,1);
  }
});
test('verified prefix resumes at the first missing role and cannot pay again for a previous role',async()=>{
  for(const completed of [null,42,['daniel'],['rici','nova'],['rici','rici'],[...ids,'other']])assert.throws(()=>mock({completed}));
  for(let i=1;i<=ids.length;i++){
    const h=mock({completed:ids.slice(0,i),reply:n=>JSON.stringify(answer(n+i))});
    for(let j=0;j<i;j++)await assert.rejects(h.generate(job(j)));
    for(let j=i;j<ids.length;j++)assert.equal((await h.generate(job(j))).flagged,false);
    assert.equal(creates(h).length,ids.length-i);
  }
});
test('single-root session usage recovers absent turn counts even when publication lags',async()=>{
  let reads=0;
  const h=mock({noUsage:true,intercept:({method,pathname},{session})=>{
    if(method==='GET'&&pathname===path+'/sess_1'){
      return Response.json({...session,usage:++reads===2?usage:null});
    }
  }});
  const result=await h.generate(job(0));
  assert.equal(result.inputTokens,432);
  assert.equal(result.outputTokens,123);
  assert.equal(result.consumedCents,null);
  assert.equal(creates(h).length,1);
  assert.equal(h.calls.at(-1).method,'DELETE');
});
test('mismatched session identity cannot supply fallback usage or unlock another role',async()=>{
  const h=mock({noUsage:true,intercept:({method,pathname},{session})=>{
    if(method==='GET'&&pathname===path+'/sess_1')return Response.json({...session,usage,id:'wrong'});
  }});
  await assert.rejects(h.generate(job(0)));
  await assert.rejects(h.generate(job(1)));
  assert.equal(creates(h).length,1);
  assert.equal(h.calls.at(-1).method,'DELETE');
});
