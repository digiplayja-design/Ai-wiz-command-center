import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPlayback, validateWav} from './playback.mjs';

function syntheticWav(size = 48_044) {
  const b = Buffer.alloc(size);
  b.write('RIFF'); b.writeUInt32LE(size - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24_000, 24); b.writeUInt32LE(48_000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(size - 44, 40);
  return b;
}

const body = {lesson: 'sample item', step: 0};
const clip = 'a'.repeat(64);
const audio = syntheticWav();
const profile = 'user_profiles';
const mapping = 'korlix_guide177_map';
const lines = 'korlix_guide177_lines';

function fixture() {
  const f = {
    user: {id: 'synthetic'}, queries: [],
    rows: {
      [profile]: {id: 'synthetic', is_disabled: false},
      [mapping]: {...body, clip},
      [lines]: {clip, wav: audio.toString('base64')},
    },
  };
  const database = {from(table) {
    const query = {table, filters: {}};
    f.queries.push(query);
    return {
      select(fields) { query.fields = fields; return this; },
      eq(key, value) { query.filters[key] = value; return this; },
      async maybeSingle() {
        if (table === f.unavailable) throw Error('internal-only');
        if (table === f.failed) return {error: {message: 'internal-only'}};
        return {data: f.rows[table]};
      },
    };
  }};
  let handler;
  registerPlayback({post(path, fn) {
    assert.equal(path, '/api/guides/rici30');
    handler = fn;
  }}, {database, requireUser: async () => {
    if (f.authError) throw Error('internal-only');
    return f.user;
  }});
  f.send = async (input = body, json = true) => {
    const res = {
      headers: {}, code: 200,
      set(key, value) { this.headers[key] = value; return this; },
      status(code) { this.code = code; return this; },
      type(mime) { this.mime = mime; return this; },
      send(data) { this.data = data; },
      json(data) { this.problem = data; },
    };
    await handler({body: input, is: type => json && type === 'application/json'}, res);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
    if (res.code !== 200) {
      assert.equal(res.data, undefined);
      assert.deepEqual(res.problem, {error: 'Tutorial audio unavailable.'});
    }
    return res;
  };
  return f;
}

test('serves the mapped binary WAV and rechecks access on every step and replay', async () => {
  const f = fixture();
  for (const step of [0, 1, 2, 2]) {
    f.rows[mapping].step = step;
    const result = await f.send({...body, step});
    assert.equal(result.code, 200);
    assert.equal(result.mime, 'audio/wav');
    assert.deepEqual(result.data, audio);
    assert.deepEqual(f.queries.splice(0), [
      {table: profile, fields: 'id,is_disabled', filters: {id: f.user.id}},
      {table: mapping, fields: 'lesson,step,clip', filters: {...body, step}},
      {table: lines, fields: 'clip,wav', filters: {clip}},
    ]);
  }
  f.rows[profile].is_disabled = true;
  assert.equal((await f.send()).code, 403);
  assert.equal(f.queries.length, 1);
});

test('rejects custom text, extra fields, bad media types and invalid steps before reads', async () => {
  const f = fixture();
  for (const input of [null, [], {}, {step: 0}, {...body, text: 'example'}, {...body, clip},
    ...[null, {}, '', ' SAMPLE', 'Mixed', 'sample\nitem', 'a'.repeat(96)].map(lesson => ({...body, lesson})),
    ...[-1, 0.1, 3, '0', true, null].map(step => ({...body, step}))]) {
    assert.equal((await f.send(input)).code, 400);
  }
  assert.equal((await f.send(body, false)).code, 400);
  assert.equal(f.queries.length, 0);
});

test('requires a signed-in nonanonymous user and an explicitly active matching profile', async () => {
  const f = fixture();
  for (const user of [null, {}, {id: ''}, {id: 'synthetic', is_anonymous: true}]) {
    f.user = user;
    assert.equal((await f.send()).code, 401);
  }
  f.authError = true;
  assert.equal((await f.send()).code, 401);
  assert.equal(f.queries.length, 0);
  const g = fixture();
  for (const row of [null, {id: 'synthetic'}, {id: 'synthetic', is_disabled: true},
    {id: 'other', is_disabled: false}]) {
    g.rows[profile] = row;
    assert.equal((await g.send()).code, 403);
  }
  assert.ok(g.queries.every(q => q.table === profile));
});

test('missing, mismatched and incomplete clips never return data or initiate generation', async () => {
  for (const row of [null, {...body, clip, step: 1}, {...body, clip, lesson: 'other'}]) {
    const f = fixture();
    f.rows[mapping] = row;
    assert.equal((await f.send()).code, 404);
    assert.equal(f.queries.length, 2);
  }
  const f = fixture();
  f.rows[mapping].clip = 'invalid';
  assert.equal((await f.send()).code, 503);
  assert.equal(f.queries.length, 2);
  for (const row of [null, {clip, wav: null}, {clip, wav: 'abcd'},
    {...f.rows[lines], clip: 'b'.repeat(64)}, {clip, wav: f.rows[lines].wav + '!'},
    {clip, wav: 'A'.repeat(2_666_669)}]) {
    const g = fixture();
    g.rows[lines] = row;
    assert.equal((await g.send()).code, 503);
    assert.equal(g.queries.length, 3);
  }
});

test('database errors fail closed without leaking exception details', async () => {
  for (const table of [profile, mapping, lines]) {
    for (const failure of ['failed', 'unavailable']) {
      const f = fixture();
      f[failure] = table;
      assert.equal((await f.send()).code, 503);
    }
  }
});

test('checks RIFF sizes, PCM layout, complete samples and client response bounds', () => {
  for (const size of [46, 48_044, 2_000_000]) {
    const wav = syntheticWav(size);
    assert.equal(validateWav(wav), wav);
  }
  for (const invalid of [null, 'wav', new Uint8Array(audio), Buffer.alloc(8),
    syntheticWav(44), syntheticWav(47), syntheticWav(2_000_002)]) {
    assert.throws(() => validateWav(invalid), /Invalid tutorial audio/);
  }
  for (let index = 0; index < 44; index++) {
    const data = Buffer.from(audio);
    data[index] ^= 0x80;
    assert.throws(() => validateWav(data), /Invalid tutorial audio/);
  }
});
