import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { registerRiciSales } from '../receptionist/rici-sales.mjs';

const events = '/api/receptionist/rici/events';
const sales = '/api/receptionist/rici/sales';
const origin = 'https://reception.example.test';
const lead = {
  name: 'Sam Example', business: 'Sample Studio', phone: '2025550147',
  project: 'New website for a studio', callback: true, window: 'Monday 2 PM Eastern',
  consent: 'Yes, save it'
};

function fixture() {
  const business = randomUUID(), owner = randomUUID(), phone = randomUUID();
  const number = '+12025550123', caller = '+12025550145';
  const secret = randomBytes(32).toString('hex');
  const environment = {
    KORLIX_RICI_PHONE_ID: phone, KORLIX_RICI_NUMBER: number,
    KORLIX_RICI_BUSINESS_ID: business, KORLIX_VAPI_SERVER_SECRET: secret,
    KORLIX_RICI_ORIGIN: origin
  };
  const clock = { ms: Date.now() };
  const settings = {
    enabled: true, processing_consent: true, booking_enabled: false, event_ids: [],
    monthly_minutes: 60, max_call_minutes: 5, voice: 'coral', language: 'English'
  };
  const rows = {
    korlix_directory_businesses: {
      id: business, owner_id: owner, state: 'published', verification_state: 'approved',
      published: { name: 'Example Business' }
    },
    korlix_receptionist_settings: {
      business_id: business, owner_id: owner, settings, version: 3,
      consent_at: new Date(clock.ms).toISOString()
    },
    korlix_receptionist_lines: { business_id: business, provider_id: phone, number }
  };
  const access = {
    allowed: true, remainingSeconds: 3600,
    limits: { tier: 'enterprise', monthlySeconds: 3600, monthlyTokens: 100000, monthlySessions: 50 }
  };
  const calls = new Map(), handlers = new Map(), commands = [], writes = [];
  const reply = { data: { saved: true }, error: null };
  const database = {
    from(table) {
      const filters = [];
      return {
        select() { return this; },
        eq(k, v) { filters.push([k, v]); return this; },
        async maybeSingle() {
          const row = rows[table];
          return { data: row && filters.every(([k, v]) => row[k] === v) ? structuredClone(row) : null };
        }
      };
    },
    async rpc(name, params) {
      writes.push({ name, params });
      if (name !== 'korlix_save_rici_sale') throw Error('Unexpected RPC');
      return structuredClone(reply);
    }
  };
  async function command(user, action, id, params = {}) {
    commands.push({ user, action, id, params });
    if (action === 'line_lookup') return rows.korlix_receptionist_lines;
    if (action === 'start' && !calls.has(id)) {
      if (!settings.enabled || !settings.processing_consent) throw Error('Paused');
      calls.set(id, {
        id, business_id: business, owner_id: owner, provider_phone_id: phone, state: 'active',
        max_seconds: 300, started_at: new Date(clock.ms).toISOString(),
        snapshot: { settings: structuredClone(settings) }
      });
    }
    const call = calls.get(id);
    if (!call) throw Error('No call');
    if (action === 'start' || action === 'call_get') return structuredClone(call);
    if (action === 'end') { call.state = 'ended'; return { ok: true }; }
    throw Error('Unexpected command');
  }
  registerRiciSales({ post(path, handler) { handlers.set(path, handler); } }, {
    environment, database, command, voiceAccess: async () => access, now: () => clock.ms, rate() {}
  });
  const send = async (path, message, headers) => {
    const res = {
      statusCode: 200,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }
    };
    assert.ok(handlers.has(path), 'Missing handler ' + path);
    await handlers.get(path)({ body: { message }, headers }, res);
    assert.ok(res.body, 'Handler must send a response');
    return res;
  };
  const request = () => ({
    type: 'assistant-request',
    call: { id: randomUUID(), type: 'inboundPhoneCall', phoneNumberId: phone, customer: { number: caller } },
    phoneNumber: { id: phone, number }
  });
  const ring = (message = request(), headers = { authorization: 'Bearer ' + secret }) =>
    send(events, message, headers);
  const actions = name => commands.filter(c => c.action === name);
  return { settings, access, secret, caller, phone, rows, clock, calls, handlers, writes,
    reply, request, ring, send, actions };
}

async function connected() {
  const f = fixture(), message = f.request();
  const { body, statusCode } = await f.ring(message);
  assert.equal(statusCode, 200);
  assert.ok(body.assistant, 'Expected an inbound sales assistant');
  const a = body.assistant, tool = a.model.tools[0];
  const call = message.call;
  const payload = (args = {}, last = 'Yes, save it') => ({
    call, type: 'tool-calls',
    artifact: { messages: [{ role: 'user', message: last }] },
    toolCallList: [{ id: 'sale_1', type: 'function', function: {
      name: 'save_sales_request', arguments: { ...lead, ...args }
    } }]
  });
  const submit = (m = payload(), headers = tool.server.headers) => f.send(sales, m, headers);
  const status = (state, headers = a.server.headers) =>
    f.send(events, { type: 'status-update', status: state, call }, headers);
  return { ...f, a, call, tool, payload, submit, status };
}

test('opening requires the Vapi server bearer credential', async () => {
  const f = fixture();
  for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: f.secret }]) {
    const res = await f.ring(f.request(), headers);
    assert.ok(!res.body.assistant);
  }
  assert.equal(f.actions('start').length, 0);
  assert.deepEqual(f.writes, []);
});

for (const [reason, change] of [
  ['another phone line', (_, m) => { m.phoneNumber.id = m.call.phoneNumberId = randomUUID(); }],
  ['inconsistent line identifiers', (_, m) => { m.phoneNumber.id = randomUUID(); }],
  ['another destination number', (_, m) => { m.phoneNumber.number = '+12025550199'; }],
  ['outbound calls', (_, m) => { m.call.type = 'outboundPhoneCall'; }],
  ['web calls', (_, m) => { m.call.type = 'webCall'; }],
  ['owner pause', f => { f.settings.enabled = false; }],
  ['withdrawn processing consent', f => { f.settings.processing_consent = false; }],
  ['missing consent record', f => { f.rows.korlix_receptionist_settings.consent_at = null; }],
  ['unverified business', f => { f.rows.korlix_directory_businesses.verification_state = 'pending'; }],
  ['mismatched owner', f => { f.rows.korlix_receptionist_settings.owner_id = randomUUID(); }],
  ['less than one minute available', f => { f.access.remainingSeconds = 59; }],
  ['exhausted voice allowance', f => { f.access.allowed = false; f.access.remainingSeconds = 0; }]
]) {
  test('rejects ' + reason + ' without admitting a call', async () => {
    const f = fixture(), message = f.request();
    change(f, message);
    const res = await f.ring(message);
    assert.ok(!res.body.assistant);
    assert.equal(f.calls.size, 0);
    assert.deepEqual(f.writes, []);
  });
}

test('Rici uses managed speech and model, caps calls at 300 seconds and exposes only the sales tool', async () => {
  const f = await connected(), { a, tool } = f;
  assert.equal(a.maxDurationSeconds, 300);
  assert.match(a.firstMessage, /Ri[cs]i/i);
  assert.match(a.firstMessage, /\bAI\b/i);
  assert.doesNotMatch(a.firstMessage, /K-Nova|private test/i);
  assert.match(a.model.messages[0].content, /\$99/);
  assert.equal(a.voice.provider, 'vapi');
  assert.equal(a.model.provider, 'openai');
  assert.equal(a.transcriber.provider, 'deepgram');
  for (const provider of [a.model, a.voice, a.transcriber]) {
    for (const key of ['url', 'headers', 'credentialId', 'apiKey']) assert.equal(provider[key], undefined);
  }
  assert.deepEqual([...f.handlers.keys()].sort(), [events, sales]);
  assert.equal(a.model.tools.length, 1);
  assert.equal(tool.function.name, 'save_sales_request');
  assert.ok(tool.function.parameters.required.includes('consent'));
  assert.equal(tool.server.url, origin + sales);
  assert.equal(a.server.url, origin + events);
  assert.ok(a.serverMessages.includes('status-update'));
  assert.notDeepEqual(tool.server.headers, a.server.headers);
  assert.equal(a.artifactPlan.recordingEnabled, false);
  assert.equal(a.artifactPlan.transcriptPlan.enabled, false);
  assert.equal(a.artifactPlan.loggingEnabled, false);
  assert.equal(JSON.stringify(a).includes(f.secret), false);
  assert.equal(JSON.stringify(a).includes(f.caller), false);
  const [start] = f.actions('start');
  assert.equal(start.user, null);
  assert.equal(start.id, f.call.id);
  assert.equal(start.params.provider_id, f.phone);
  assert.equal(start.params.caller_number, '');
  assert.deepEqual(start.params.limits, f.access.limits);
  assert.equal(start.params.remaining_seconds, 300);
  assert.deepEqual(f.writes, []);
});

test('a lower remaining allowance limits both the reservation and the assistant', async () => {
  const f = fixture();
  f.access.remainingSeconds = 124;
  const { body } = await f.ring();
  assert.equal(body.assistant.maxDurationSeconds, 124);
  assert.equal(f.actions('start')[0].params.remaining_seconds, 124);
});

test('authenticated end accounts for actual connected time, capped at five minutes', async () => {
  for (const [elapsed, expected] of [[17000, 17], [330000, 300]]) {
    const f = await connected();
    f.clock.ms += elapsed;
    await f.status('ended', {});
    await f.status('ended', f.tool.server.headers);
    await f.status('in-progress');
    assert.deepEqual(f.actions('end'), []);
    assert.equal((await f.status('ended')).statusCode, 200);
    await f.status('ended');
    const ended = f.actions('end');
    assert.equal(ended.length, 1);
    assert.equal(ended[0].id, f.call.id);
    assert.equal(ended[0].params.seconds, expected);
  }
});

test('a new caller outside the old trial window gets distinct call credentials', async () => {
  const f = await connected();
  await f.status('ended');
  f.clock.ms += 12 * 3600000;
  const next = f.request();
  next.call.customer.number = '+12025550190';
  const { body: { assistant } } = await f.ring(next);
  assert.equal(assistant.maxDurationSeconds, 300);
  assert.notDeepEqual(assistant.server.headers, f.a.server.headers);
  assert.notDeepEqual(assistant.model.tools[0].server.headers, f.tool.server.headers);
  await f.submit({ ...f.payload(), call: next.call });
  assert.deepEqual(f.writes, []);
});

test('owner pause between calls prevents the next admission', async () => {
  const f = await connected();
  await f.status('ended');
  f.settings.enabled = false;
  assert.ok(!(await f.ring()).body.assistant);
  assert.equal(f.calls.size, 1);
});

test('incorrect tool credentials and inconsistent line identifiers cannot save a request', async () => {
  const f = await connected();
  for (const headers of [{}, f.a.server.headers, { authorization: 'Bearer ' + f.secret }]) {
    await f.submit(f.payload(), headers);
  }
  await f.submit({ ...f.payload(), call: { ...f.call, phoneNumberId: randomUUID() } });
  assert.deepEqual(f.writes, []);
});

test('unexpected actions, batched calls and unapproved fields do not reach storage', async () => {
  const f = await connected();
  const other = f.payload();
  other.toolCallList[0].function.name = 'other_action';
  const batch = f.payload();
  batch.toolCallList.push({ ...batch.toolCallList[0], id: 'sale_2' });
  for (const m of [other, batch, f.payload({ owner_id: randomUUID() }), f.payload({ phone: '' }),
    f.payload({ callback: 'false' }), f.payload({ project: 'Project 0000000000000000' })]) {
    await f.submit(m);
  }
  assert.deepEqual(f.writes, []);
});

test('the tool rejects missing consent, refusal, ambiguous replies and a conflicting final user turn', async () => {
  const f = await connected();
  for (const m of [f.payload({ consent: '' }), f.payload({ consent: 'No' }),
    f.payload({ consent: 'maybe' }), f.payload({}, 'Do not save it')]) {
    const { body } = await f.submit(m);
    assert.ok(!body.results?.[0]?.result);
  }
  assert.deepEqual(f.writes, []);
});

for (const callback of [true, false]) {
  test('saves only agreed fields for a ' + (callback ? 'callback request' : 'lead without a callback'), async () => {
    const f = await connected();
    const { body, statusCode } = await f.submit(f.payload({ callback }));
    assert.equal(statusCode, 200);
    const result = body.results[0];
    assert.equal(result.toolCallId, 'sale_1');
    assert.ok(result.result && !result.error);
    assert.equal(f.writes.length, 1);
    const [{ name, params }] = f.writes;
    assert.equal(name, 'korlix_save_rici_sale');
    const { consent, ...fields } = lead;
    assert.deepEqual(params.p_request, {
      ...fields, phone: '+12025550147', callback, window: callback ? lead.window : ''
    });
    assert.equal(params.p_call, f.call.id);
    assert.equal(params.p_line, f.phone);
    assert.equal(params.p_business, f.rows.korlix_directory_businesses.id);
    assert.equal(JSON.stringify(params).includes(f.caller), false);
    assert.equal(JSON.stringify(params).includes(consent), false);
  });
}

test('a failed save is never reported as success and storage errors stay private', async () => {
  const f = await connected();
  f.reply.data = null;
  f.reply.error = { message: 'internal database explanation' };
  const { body } = await f.submit();
  assert.equal(f.writes.length, 1);
  assert.ok(body.results[0].error && !body.results[0].result);
  assert.doesNotMatch(JSON.stringify(body), /internal database explanation/);
});

test('an ended call rejected by the atomic save operation is never reported as saved', async () => {
  const f = await connected();
  await f.status('ended');
  assert.equal(f.calls.get(f.call.id).state, 'ended');
  f.reply.data = { saved: false };
  const { body } = await f.submit();
  assert.ok(body.results[0].error && !body.results[0].result);
});
