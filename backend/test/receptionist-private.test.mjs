import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { registerPrivateTrial } from '../receptionist/private-trial.mjs';

const events = '/api/receptionist/trial/events';
const completions = '/api/receptionist/trial/model/chat/completions';
const reserve = 'korlix_live_convo_reserve_session';
const report = 'korlix_live_convo_report_usage';
const sales = '/api/receptionist/trial/sales';
const saveLead = 'korlix_save_private_sales_request';
const root = 'https://sales.example.test';

function fixture(register = registerPrivateTrial, generate) {
  const opens = Date.now();
  const clock = { ms: opens + 1000 };
  const owner = randomUUID(), business = randomUUID(), phone = randomUUID();
  const number = '+12025550123', caller = '+12025550145';
  const secret = randomBytes(32).toString('hex');
  const environment = {
    KORLIX_TRIAL_TAG: randomUUID(),
    KORLIX_TRIAL_BUSINESS_ID: business, KORLIX_TRIAL_PHONE_ID: phone,
    KORLIX_TRIAL_NUMBER: number, KORLIX_TRIAL_CALLER: caller,
    KORLIX_TRIAL_SESSION_ID: randomUUID(), KORLIX_TRIAL_OPENS_AT: new Date(opens).toISOString(),
    KORLIX_RECEPTIONIST_PUBLIC_URL: root,
    KORLIX_VAPI_SERVER_SECRET: secret
  };
  const settings = {
    enabled: false, processing_consent: true, booking_enabled: false, event_ids: [],
    monthly_minutes: 60, max_call_minutes: 5, voice: 'coral', language: 'English',
    greeting: 'What would you like to build?', knowledge: 'We build custom business software.'
  };
  const rows = {
    korlix_directory_businesses: {
      id: business, owner_id: owner, state: 'published', verification_state: 'approved',
      published: { name: 'Test Business', category: 'Technology' }
    },
    korlix_receptionist_settings: {
      business_id: business, owner_id: owner, settings, version: 4, consent_at: new Date(opens).toISOString()
    },
    korlix_receptionist_lines: null,
    user_profiles: { id: owner, tier: 'enterprise', is_disabled: false }
  };
  const access = {
    allowed: true, remainingSeconds: 300,
    limits: { tier: 'enterprise', monthlySeconds: 3600, monthlyTokens: 100000, monthlySessions: 50 }
  };
  const writes = [], rpcs = [], consumed = new Set();
  const leadReply = { data: { saved: true }, error: null };
  const database = {
    from(table) {
      const filters = [];
      const mutation = () => { writes.push(table); throw new Error('Unexpected table mutation'); };
      return {
        select() { return this; },
        eq(field, value) { filters.push([field, value]); return this; },
        async maybeSingle() {
          const row = rows[table];
          const matches = row && filters.every(([key, value]) => row[key] === value);
          return { data: matches ? structuredClone(row) : null, error: null };
        },
        insert: mutation, update: mutation, upsert: mutation, delete: mutation
      };
    },
    async rpc(name, params) {
      rpcs.push({ name, params });
      if (name === reserve) {
        const key = params.p_session_id ?? params.p_id ?? params.p_call_id;
        assert.ok(key, 'session key required');
        if (consumed.has(key)) return { data: { allowed: false, reason: 'duplicate' }, error: null };
        consumed.add(key);
      } else if (name === saveLead && environment.KORLIX_TRIAL_SALES === 'true') {
        return structuredClone(leadReply);
      } else if (name !== report) {
        writes.push(name);
        throw new Error('Unexpected RPC');
      }
      return { data: { allowed: true, remainingSeconds: 300, reservedSeconds: 300 }, error: null };
    }
  };
  const handlers = new Map();
  function boot(env = environment) {
    handlers.clear();
    const app = { get() {}, post(path, handler) { handlers.set(path, handler); } };
    register(app, {
      database, environment: env, now: () => clock.ms, autoStart: false, ...(generate ? { generate } : {}),
      voiceAccess: async () => access
    });
  }
  async function send(path, headers, body) {
    const res = {
      statusCode: 200, body: undefined, headersSent: false, destroyed: false,
      status(code) { this.statusCode = code; return this; },
      set() { return this; },
      json(data) { this.body = data; this.headersSent = true; return this; },
      write(data) { this.body = (this.body ?? '') + data; this.headersSent = true; return true; },
      end(data = '') { this.write(data); return this; }
    };
    assert.ok(handlers.has(path), 'Missing handler at ' + path);
    await handlers.get(path)({ headers, body }, res);
    return res;
  }
  const request = (id = randomUUID()) => ({
    message: {
      type: 'assistant-request',
      call: { id, type: 'inboundPhoneCall', phoneNumberId: phone, customer: { number: caller } },
      phoneNumber: { id: phone, number }
    }
  });
  const headers = { authorization: 'Bearer ' + secret, 'x-korlix-trial': environment.KORLIX_TRIAL_TAG };
  const ring = (body = request(), auth = headers) => send(events, auth, body);
  return { boot, handlers, request, ring, headers, send, rows, settings, access, environment, clock, opens,
    rpcs, writes, secret, consumed, leadReply };
}

test('disabled by default with no trial configuration', () => {
  const f = fixture();
  f.boot({});
  assert.equal(f.handlers.size, 0);
});

for (const [scenario, change] of [
  ['different caller', (_, m) => { m.call.customer.number = '+12025550199'; }],
  ['missing caller', (_, m) => { delete m.call.customer; }],
  ['wrong phone', (_, m) => { m.phoneNumber.id = m.call.phoneNumberId = randomUUID(); }],
  ['inconsistent phone identifiers', (_, m) => { m.phoneNumber.id = randomUUID(); }],
  ['wrong destination', (_, m) => { m.phoneNumber.number = '+12025550188'; }],
  ['outbound call', (_, m) => { m.call.type = 'outboundPhoneCall'; }],
  ['before opening', f => { f.clock.ms = f.opens - 1; }],
  ['expired trial', f => { f.clock.ms = f.opens + 600001; }],
  ['no processing consent', f => { f.settings.processing_consent = false; f.rows.korlix_receptionist_settings.consent_at = null; }],
  ['missing consent record', f => { f.rows.korlix_receptionist_settings.consent_at = null; }],
  ['withdrawn consent', f => { f.settings.processing_consent = false; }],
  ['withdrawn verification', f => { f.rows.korlix_directory_businesses.verification_state = 'pending'; }],
  ['unpublished listing', f => { f.rows.korlix_directory_businesses.published = null; }],
  ['other business owner', f => { f.rows.korlix_receptionist_settings.owner_id = randomUUID(); }],
  ['insufficient voice minutes', f => { f.access.remainingSeconds = 119; }],
  ['insufficient monthly cap', f => { f.settings.monthly_minutes = 1; }],
  ['insufficient call duration', f => { f.settings.max_call_minutes = 1; }],
  ['no voice allowance', f => { f.access.allowed = false; f.access.remainingSeconds = 0; }],
  ['already live', f => { f.settings.enabled = true; }],
  ['line already bound', f => { f.rows.korlix_receptionist_lines = {
    business_id: f.environment.KORLIX_TRIAL_BUSINESS_ID, provider_id: f.environment.KORLIX_TRIAL_PHONE_ID,
    number: f.environment.KORLIX_TRIAL_NUMBER
  }; }]
]) {
  test('no assistant or reservation for ' + scenario, async () => {
    const f = fixture();
    f.boot();
    const body = f.request();
    change(f, body.message);
    const res = await f.ring(body);
    assert.equal(res.statusCode, 403);
    assert.ok(!res.body?.assistant);
    assert.equal(f.rpcs.length, 0);
    assert.deepEqual(f.writes, []);
  });
}

test('requires both the configured Bearer credential and the current trial tag', async () => {
  const f = fixture();
  f.boot();
  const { authorization } = f.headers;
  const tag = f.environment.KORLIX_TRIAL_TAG;
  for (const headers of [
    {}, { authorization }, { 'x-korlix-trial': tag },
    { authorization, 'x-korlix-trial': randomUUID() },
    { 'x-korlix-trial': tag, authorization: 'Bearer ' + randomUUID() },
    { 'x-korlix-trial': tag, authorization: f.secret },
    { 'x-korlix-trial': tag, 'x-vapi-secret': f.secret }
  ]) {
    const res = await f.ring(f.request(), headers);
    assert.equal(res.statusCode, 403);
    assert.ok(!res.body?.assistant);
  }
  assert.equal(f.rpcs.length, 0);
  assert.deepEqual(f.writes, []);
});

function checkManagedAssistant(f, a) {
  assert.ok(a.firstMessage.includes(f.settings.greeting));
  assert.match(a.firstMessage, /test|preview/i);
  assert.equal(a.model.provider, 'openai');
  assert.equal(a.model.model, 'gpt-4o-mini');
  const system = a.model.messages[0];
  assert.equal(system.role, 'system');
  assert.ok(system.content.includes(f.settings.knowledge));
  assert.match(system.content, /preview|test|simulat/i);
  assert.match(system.content, /no real messages or bookings are possible/i);
  assert.match(system.content, /no message was saved/i);
  for (const key of ['url', 'headers', 'tools', 'toolIds']) assert.equal(a.model[key], undefined);
  assert.equal(a.voice.provider, 'vapi');
  assert.equal(a.voice.voiceId, 'Savannah');
  assert.equal(a.voice.version, 2);
  assert.equal(a.transcriber.provider, 'deepgram');
  assert.equal(a.transcriber.model, 'nova-3');
  assert.equal(a.server.url, root + events);
  assert.ok(a.server.headers['x-korlix-trial-end']);
  assert.deepEqual(a.serverMessages, ['status-update']);
  assert.equal(JSON.stringify(a).includes(f.secret), false, 'no master credential sent back');
  assert.equal(a.artifactPlan.recordingEnabled, false);
  assert.equal(a.artifactPlan.transcriptPlan.enabled, false);
  assert.equal(a.artifactPlan.loggingEnabled, false);
  assert.equal(a.artifactPlan.videoRecordingEnabled, false);
  assert.equal(a.artifactPlan.pcapEnabled, false);
  assert.equal(a.analysisPlan.summaryPlan.enabled, false);
  assert.equal(a.analysisPlan.structuredDataPlan.enabled, false);
  assert.equal(a.analysisPlan.successEvaluationPlan.enabled, false);
  assert.equal(a.maxDurationSeconds, 120);
}

test('one inbound call uses a managed preview and leaves public settings paused', async () => {
  const f = fixture();
  f.boot();
  assert.equal(f.handlers.has(completions), false);
  const res = await f.ring();
  assert.equal(res.statusCode, 200);
  checkManagedAssistant(f, res.body.assistant);
  assert.ok(f.consumed.has(f.environment.KORLIX_TRIAL_SESSION_ID));
  assert.deepEqual(f.rpcs.map(r => r.name), [reserve]);
  assert.equal(f.rpcs[0].params.p_max_session_seconds, 120);
  assert.equal(f.settings.enabled, false);
  assert.deepEqual(f.writes, []);
});

test('a dedicated trial origin can be used without setting the shared public URL', async () => {
  const f = fixture();
  const env = { ...f.environment, KORLIX_TRIAL_ORIGIN: root };
  delete env.KORLIX_RECEPTIONIST_PUBLIC_URL;
  f.boot(env);
  assert.equal((await f.ring()).body.assistant.server.url, root + events);
});

test('a second distinct call cannot reuse the trial after a restart', async () => {
  const f = fixture();
  f.boot();
  assert.ok((await f.ring()).body?.assistant);
  assert.ok(!(await f.ring()).body?.assistant);
  f.boot();
  assert.ok(!(await f.ring()).body?.assistant);
  assert.equal(f.consumed.size, 1);
  assert.deepEqual(f.writes, []);
});

test('private credentials and window must be valid before registering a route',()=>{
  const f=fixture();
  for (const overrides of [
    {KORLIX_VAPI_SERVER_SECRET:''}, {KORLIX_TRIAL_TAG:''},
    {KORLIX_TRIAL_TAG:f.environment.KORLIX_TRIAL_SESSION_ID},
    {KORLIX_TRIAL_TAG:'invalid'}, {KORLIX_TRIAL_TAG:randomUUID().replace(/(?<=^.{14})4/, '1')},
    {KORLIX_TRIAL_CALLER:''},
    {KORLIX_RECEPTIONIST_PUBLIC_URL:'http://sales.example.test'},
    {KORLIX_TRIAL_OPENS_AT:'tomorrow'}, {KORLIX_TRIAL_SESSION_ID:'wrong'}
  ]) {
    f.boot({...f.environment,...overrides});
    assert.equal(f.handlers.size,0);
  }
});

test('only one concurrent inbound request can reserve a session',async()=>{
  const f=fixture(); f.boot();
  const results=await Promise.all([f.ring(),f.ring(),f.ring()]);
  assert.equal(results.filter(r=>r.body.assistant).length,1);
  assert.equal(f.rpcs.filter(o=>o.name===reserve).length,1);
});

test('the full call must fit inside the test window',async()=>{
  const f=fixture();f.boot();f.clock.ms=f.opens+481000;
  assert.equal((await f.ring()).statusCode,403);
  assert.equal(f.rpcs.length,0);
});

test('only an authenticated end status for the same call meters usage with zero tokens', async () => {
  const f = fixture();
  f.boot();
  const id = randomUUID();
  const { assistant: a } = (await f.ring(f.request(id))).body;
  const end = { message: { type: 'status-update', status: 'ended', call: { id } } };
  const headers = a.server.headers;
  const wrongCall = structuredClone(end);
  wrongCall.message.call.id = randomUUID();
  assert.equal((await f.send(events, {}, end)).statusCode, 403);
  assert.equal((await f.send(events, { 'x-korlix-trial-end': randomUUID() }, end)).statusCode, 403);
  assert.equal((await f.send(events, headers, wrongCall)).statusCode, 403);
  const ongoing = { message: { ...end.message, status: 'in-progress' } };
  assert.equal((await f.send(events, headers, ongoing)).statusCode, 200);
  assert.deepEqual(f.rpcs.map(r => r.name), [reserve]);
  f.clock.ms += 9200;
  assert.equal((await f.send(events, headers, end)).statusCode, 200);
  assert.deepEqual(f.rpcs.map(r => r.name), [reserve, report]);
  const p = f.rpcs[1].params;
  assert.equal(p.p_session_id, f.environment.KORLIX_TRIAL_SESSION_ID);
  assert.equal(p.p_duration_seconds, 10);
  assert.equal(p.p_ended, true);
  assert.equal(p.p_input_tokens, 0);
  assert.equal(p.p_output_tokens, 0);
  assert.equal(p.p_total_tokens, 0);
  assert.equal(p.p_response_count, 0);
  for (const key of ['p_input_audio_tokens', 'p_output_audio_tokens', 'p_image_tokens', 'p_transcription_tokens']) {
    assert.equal(p[key], 0);
  }
  await f.send(events, headers, end);
  assert.equal((await f.ring()).statusCode, 403);
  assert.equal(f.rpcs.filter(r => r.name === report).length, 1);
  assert.deepEqual(f.writes, []);
});

test('the managed preview exposes no booking or messaging actions, even with published events', async () => {
  const f = fixture();
  f.settings.booking_enabled = true;
  f.settings.event_ids = [randomUUID()];
  f.boot();
  const a = (await f.ring()).body.assistant;
  checkManagedAssistant(f, a);
  assert.equal(JSON.stringify(a).includes(f.settings.event_ids[0]), false);
  assert.deepEqual(f.writes, []);
});

test('the full receptionist registers the private trial without a local generator', async () => {
  const { registerReceptionist } = await import('../receptionist/routes.mjs');
  const f = fixture(registerReceptionist);
  f.boot();
  assert.ok(f.handlers.has(events));
  assert.equal(f.handlers.has(completions), false);
  const payload = f.request();
  payload.message.customer = payload.message.call.customer;
  delete payload.message.call.customer;
  const res = await f.ring(payload);
  assert.equal(res.statusCode, 200);
  checkManagedAssistant(f, res.body.assistant);
  assert.deepEqual(f.writes, []);
});

test('managed calls never invoke a registered custom generator', async () => {
  const { registerReceptionist } = await import('../receptionist/routes.mjs');
  let generated = 0;
  const f = fixture(registerReceptionist, async () => { generated++; throw Error('unexpected generation'); });
  f.boot();
  assert.equal(f.handlers.has(completions), false);
  checkManagedAssistant(f, (await f.ring()).body.assistant);
  assert.equal(generated, 0);
  assert.deepEqual(f.writes, []);
});

test('normal receptionist endpoints remain registered without any private test settings',async()=>{
  const {registerReceptionist}=await import('../receptionist/routes.mjs');
  const f=fixture(registerReceptionist,async()=>{throw Error('unused');});
  f.boot({});
  assert.ok(f.handlers.has('/api/receptionist/provider/events'));
  assert.ok(f.handlers.has('/api/receptionist/model/chat/completions'));
  assert.equal(f.handlers.has(events),false);
  assert.equal(f.handlers.has(completions),false);
  assert.equal(f.rpcs.length,0);
});

test('a changed caller number between fields is denied',async()=>{
  const f=fixture();f.boot();const e=f.request();e.message.customer={number:'+12025550111'};
  assert.equal((await f.ring(e)).statusCode,403);
  assert.equal(f.rpcs.length,0);
});

const lead = {
  name: 'Pat Test', business: 'Test Co', phone: '2025550147', project: 'A dispatch app',
  callback: true, window: 'Monday 2 PM Eastern'
};

async function salesCall(register = registerPrivateTrial, generate) {
  const f = fixture(register, generate);
  f.environment.KORLIX_TRIAL_SALES = 'true';
  f.boot();
  const id = randomUUID();
  const a = (await f.ring(f.request(id))).body.assistant;
  const tool = a.model.tools[0];
  const headers = tool.server.headers;
  const payload = (overrides = {}) => ({ message: {
    type: 'tool-calls',
    call: { id, phoneNumberId: f.environment.KORLIX_TRIAL_PHONE_ID },
    toolCallList: [{ id: 'call_123', type: 'function', function: {
      name: 'save_test_lead', arguments: { ...lead, consent: 'Yes, save it', ...overrides }
    } }]
  } });
  const submit = (body = payload(), auth = headers) => f.send(sales, auth, body);
  const saves = () => f.rpcs.filter(r => r.name === saveLead);
  return { f, a, tool, id, headers, payload, submit, saves };
}

function checkToolResponse(res, key) {
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.results.length, 1);
  const result = res.body.results[0];
  assert.equal(result.toolCallId, 'call_123');
  assert.equal(typeof result[key], 'string');
  assert.ok(result[key].trim());
  assert.doesNotMatch(result[key], /[\r\n]/);
  assert.equal(result[key === 'result' ? 'error' : 'result'], undefined);
}

test('private sales requires explicit opt-in', async () => {
  for (const setting of [undefined, 'false', '0']) {
    const f = fixture();
    if (setting !== undefined) f.environment.KORLIX_TRIAL_SALES = setting;
    f.boot();
    assert.equal(f.handlers.has(sales), false);
    checkManagedAssistant(f, (await f.ring()).body.assistant);
  }
});

test('only a scoped, synchronous sales function is exposed in the two-minute test', async () => {
  const { f, a, tool, headers } = await salesCall();
  assert.equal(a.maxDurationSeconds, 120);
  assert.equal(a.model.provider, 'openai');
  assert.equal(a.model.url, undefined);
  assert.equal(a.model.tools.length, 1);
  assert.equal(a.voice.provider, 'vapi');
  assert.equal(a.voice.voiceId, 'Savannah');
  assert.equal(a.transcriber.provider, 'deepgram');
  assert.equal(tool.type, 'function');
  assert.equal(tool.async ?? false, false);
  assert.equal(tool.function.name, 'save_test_lead');
  assert.ok(tool.function.parameters.required.includes('consent'));
  assert.equal(tool.server.url, root + sales);
  assert.ok(headers['x-korlix-trial-tool']);
  assert.notEqual(headers['x-korlix-trial-tool'], a.server.headers['x-korlix-trial-end']);
  assert.equal(JSON.stringify(a).includes(f.secret), false);
  assert.equal(JSON.stringify(a).includes(f.environment.KORLIX_TRIAL_CALLER), false);
  assert.ok(a.serverMessages.includes('tool-calls'));
  assert.equal(a.artifactPlan.recordingEnabled, false);
  assert.equal(a.artifactPlan.transcriptPlan.enabled, false);
  assert.equal(a.artifactPlan.loggingEnabled, false);
  assert.deepEqual(f.rpcs.map(r => r.name), [reserve]);
});

test('a consented callback sends only the sanitized lead and current session to storage', async () => {
  const { registerReceptionist } = await import('../receptionist/routes.mjs');
  let generated = 0;
  const { f, payload, submit, saves } = await salesCall(registerReceptionist, async () => { generated++; });
  const body = payload();
  body.message.artifact = { messages: ['unrelated conversation'] };
  checkToolResponse(await submit(body), 'result');
  assert.equal(saves().length, 1);
  assert.deepEqual(saves()[0].params, {
    p_business: f.environment.KORLIX_TRIAL_BUSINESS_ID,
    p_session: f.environment.KORLIX_TRIAL_SESSION_ID,
    p_version: f.rows.korlix_receptionist_settings.version,
    p_request: { ...lead, phone: '+12025550147' }
  });
  assert.equal(f.settings.enabled, false);
  assert.equal(generated, 0);
  assert.deepEqual(f.writes, []);
});

test('sales cannot use the phone credential, the end-event credential, or a different call', async () => {
  const { f, a, submit, payload, saves } = await salesCall();
  for (const headers of [{}, f.headers, a.server.headers, { 'x-korlix-trial-tool': randomUUID() }]) {
    assert.equal((await submit(payload(), headers)).statusCode, 403);
  }
  for (const field of ['id', 'phoneNumberId']) {
    const body = payload();
    body.message.call[field] = randomUUID();
    assert.equal((await submit(body)).statusCode, 403);
  }
  assert.equal(saves().length, 0);
  assert.deepEqual(f.writes, []);
});

test('sales requests are blocked both after hangup and at the duration limit', async () => {
  for (const hangup of [true, false]) {
    const { f, a, id, submit, saves } = await salesCall();
    if (hangup) {
      const end = { message: { type: 'status-update', status: 'ended', call: { id } } };
      assert.equal((await f.send(events, a.server.headers, end)).statusCode, 200);
    } else {
      f.clock.ms += 120001;
    }
    assert.equal((await submit()).statusCode, 403);
    assert.equal(saves().length, 0);
  }
});

for (const [scenario, overrides] of [
  ['missing consent', { consent: undefined }],
  ['negative consent', { consent: 'No, do not save it' }],
  ['boolean refusal', { consent: false }],
  ['invalid callback number', { phone: '123' }]
]) {
  test('no sales request or notification for ' + scenario, async () => {
    const { f, submit, payload, saves } = await salesCall();
    const body = JSON.parse(JSON.stringify(payload(overrides)));
    checkToolResponse(await submit(body), 'error');
    assert.equal(saves().length, 0);
    assert.deepEqual(f.writes, []);
  });
}

test('redelivery of the same tool call cannot duplicate the lead or alert', async () => {
  const { submit, saves } = await salesCall();
  checkToolResponse(await submit(), 'result');
  const second = await submit();
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.results[0].toolCallId, 'call_123');
  assert.equal(saves().length, 1);
});

test('a failed sales save returns a tool error without exposing the database message', async () => {
  const { f, submit, saves } = await salesCall();
  f.leadReply.data = null;
  f.leadReply.error = { message: 'internal database detail' };
  const res = await submit();
  checkToolResponse(res, 'error');
  assert.equal(saves().length, 1);
  assert.equal(JSON.stringify(res.body).includes(f.leadReply.error.message), false);
});

test('an actual refusal vetoes a model-generated positive confirmation', async () => {
  const {submit,payload,saves}=await salesCall();
  const body=payload();
  body.message.artifact={messages:[{role:'user',message:'No, do not save it.'}]};
  checkToolResponse(await submit(body),'error');
  assert.equal(saves().length,0);
});

test('alternate tool format supports a private inquiry without a callback', async () => {
  const {submit,payload,saves}=await salesCall();
  const body=payload({callback:false,consent:'Yes, save it.'});
  const call=body.message.toolCallList[0];
  call.function.arguments=JSON.stringify(call.function.arguments);
  body.message.toolWithToolCallList=[{toolCall:call}];
  delete body.message.toolCallList;
  checkToolResponse(await submit(body),'result');
  assert.equal(saves()[0].params.p_request.window,'');
  assert.equal(saves()[0].params.p_request.callback,false);
});

test('a new contact cannot displace the first confirmed request', async () => {
  const {submit,payload,saves}=await salesCall();
  checkToolResponse(await submit(),'result');
  checkToolResponse(await submit(payload({name:'New person'})),'error');
  assert.equal(saves().length,1);
});

test('concurrent delivery, callbacks and repeated events still generate just one owner alert', async () => {
  const {submit,saves}=await salesCall();
  const replies=await Promise.all([submit(),submit(),submit()]);
  for(const reply of replies) checkToolResponse(reply,'result');
  assert.equal(saves().length,1);
});
