import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import * as XLSX from 'xlsx';
import { analyzeAgentSpreadsheet } from '../agent_spreadsheet_memory.mjs';
import {
  korlixAgentLoadRuntimeMemoriesV1,
  korlixAgentProfileFromRow,
  korlixAgentRuntimeMemories,
  korlixAgentRuntimeView,
  korlixAgentSaveMemoryV1,
} from '../korlix_live_convo_agents.js';

const TABLE = 'korlix_live_convo_agent_memories';
const owner = 'owner-one';
const agent = 'general';
const copy = value => structuredClone(value);
const tokens = value => new Set(String(value || '').toLowerCase()
  .match(/[\p{L}\p{N}]+(?:[-_./][\p{L}\p{N}]+)*/gu) || []);

function row(id, content, overrides = {}) {
  return {
    id, user_id: owner, agent_id: agent, kind: 'fact', content,
    summary: `Record ${id}`, metadata: { tags: [] }, source: 'user_confirmed',
    active: true, enabled: true, forgotten_at: null, deleted_at: null,
    expires_at: null, importance: 3, created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-12-03T00:00:00Z', ...overrides,
  };
}

function database(memories = []) {
  const tables = new Map([[TABLE, copy(memories)]]);
  const calls = [];
  let sequence = 0;
  const db = { tables, calls, extraSearchRows: [], failSearch: false,
    from(table) {
      if (!tables.has(table)) tables.set(table, []);
      const call = { table, filters: [], orders: [], limit: null, mode: 'select' };
      const predicates = [];
      let payload;
      calls.push(call);
      const q = {
        select() { return q; },
        eq(key, value) {
          call.filters.push(['eq', key, value]);
          predicates.push(r => r[key] === value); return q;
        },
        is(key, value) {
          call.filters.push(['is', key, value]);
          predicates.push(r => (r[key] ?? null) === value); return q;
        },
        or(expression) {
          call.or = expression;
          const match = /^expires_at\.is\.null,expires_at\.gt\.(.+)$/.exec(expression);
          assert.ok(match, 'only server-owned expiry grammar is permitted');
          const time = Date.parse(match[1]); assert.ok(Number.isFinite(time));
          predicates.push(r => r.expires_at == null || Date.parse(r.expires_at) > time);
          return q;
        },
        textSearch(column, value, options) {
          call.search = { column, value, options };
          assert.equal(column, 'content');
          assert.deepEqual(options, { type: 'plain', config: 'simple' });
          const required = [...tokens(value)];
          predicates.push(r => required.every(word => tokens(r[column]).has(word)));
          return q;
        },
        order(column, options) { call.orders.push([column, options]); return q; },
        limit(value) { call.limit = value; return q; },
        insert(value) { call.mode = 'insert'; payload = value; return q; },
        update(value) { call.mode = 'update'; payload = value; return q; },
        maybeSingle() { return execute(true); },
        single() { return execute(true); },
        then(resolve, reject) { return execute(false).then(resolve, reject); },
      };
      async function execute(single) {
        if (call.search && db.failSearch) return { data: null, error: { message: 'search unavailable' } };
        let result = tables.get(table).filter(r => predicates.every(p => p(r)));
        if (call.mode === 'insert') {
          result = [{ id: `saved-${++sequence}`, ...copy(payload) }];
          tables.get(table).push(...result);
        } else if (call.mode === 'update') {
          for (const item of result) Object.assign(item, copy(payload));
        }
        for (const [column, options] of [...call.orders].reverse()) {
          result.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) *
            (options.ascending ? 1 : -1));
        }
        if (call.limit !== null) result = result.slice(0, call.limit);
        if (call.search) result = [...result, ...db.extraSearchRows];
        return { data: copy(single ? result[0] || null : result), error: null };
      }
      return q;
    },
  };
  return db;
}

const load = (db, options = {}) => korlixAgentLoadRuntimeMemoriesV1({
  client: db, userId: owner, agentId: agent, ...options,
});

test('an older exact job is recalled beyond 24 and 250 newer high-priority memories', async () => {
  const newer = Array.from({ length: 500 }, (_, n) => row(`new-${n}`,
    `JOB ID: ${900000 + n}; ASSET ID: OTHER-${n}; inspection complete.`, { importance: 5 }));
  const target = row('target-old', 'JOB ID: 001234; ASSET ID: PIT-7B9; needs excavation.', {
    importance: 1, updated_at: '2020-01-01T00:00:00Z',
  });
  const db = database([...newer, target]);
  const baseline = await load(db);
  assert.equal(baseline.length, 24);
  assert.ok(!baseline.some(memory => memory.id === target.id));
  const recalled = await load(db, { queryText: 'What are the notes for job 001234?' });
  assert.equal(recalled[0].id, target.id);
  const searches = db.calls.filter(call => call.search);
  assert.ok(searches.length > 0 && searches.length <= 7);
  assert.ok(searches.every(call => call.limit === 64));
  assert.ok(searches.every(call => call.filters.some(f => f[1] === 'user_id' && f[2] === owner) &&
    call.filters.some(f => f[1] === 'agent_id' && f[2] === agent)));
});

test('the query retrieves an old named asset without loading all saved rows', async () => {
  const db = database([
    ...Array.from({ length: 400 }, (_, n) => row(`noise-${n}`, `Routine work ${n}.`, { importance: 5 })),
    row('specific', 'ASSET NAME: Northgate; requires excavation.', { importance: 1 }),
  ]);
  const recalled = await load(db, { queryText: 'Tell me about Northgate excavation' });
  assert.equal(recalled[0].id, 'specific');
  assert.ok(db.calls.length <= 8);
  assert.ok(db.calls.every(call => call.limit !== null && call.limit <= 64));
});

test('query ranking prefers exact identifiers and cell values over repeated workbook context', () => {
  const recalled = korlixAgentRuntimeMemories([
    row('boilerplate', 'Worksheet: "Jackson 001234"\nColumn context (row 1): A="Jackson" | B="001234"\n' +
      'Row 12: A12="Routine" | B12="991234"\n[Source file: Jackson_001234.xlsx]', { importance: 5 }),
    row('suffix', 'JOB ID: 99001234; other inspection.', { importance: 5 }),
    row('value', 'Worksheet: "Sheet1"\nColumn context (row 1): A="JOB ID" | B="ASSET NAME"\n' +
      'Row 355: A355="001234" | B355="Jackson"', { importance: 1 }),
  ], { queryText: 'What is job 001234 Jackson?', maximumItems: 1 });
  assert.equal(recalled[0].id, 'value');
});

test('query relevance survives the runtime view and instruction projection', async () => {
  const db = database([row('high', 'Always use concise replies.', { importance: 5 }),
    row('low-match', 'JOB ID: 001234; work location is Eastgate.', { importance: 1 })]);
  const recalled = await load(db, { queryText: 'Find job 001234' });
  const profile = korlixAgentProfileFromRow({ agentId: agent, row: { memory_enabled: true } });
  const runtime = korlixAgentRuntimeView({ profile, memories: recalled, persistenceConfigured: true });
  assert.equal(runtime.appliedMemories[0].id, 'low-match');
  assert.ok(runtime.instructions.indexOf('Eastgate') < runtime.instructions.indexOf('concise replies'));
  assert.match(runtime.instructions, /complete saved workbook or memory collection may contain more/);
  assert.ok(!JSON.stringify(recalled).includes('Find job'), 'private query marker is not serialized');
});

test('expired, disabled, forgotten, deleted and other owners/agents never enter recall', async () => {
  const invalid = [
    { active: false }, { enabled: false }, { forgotten_at: '2026-12-01T00:00:00Z' },
    { deleted_at: '2026-12-01T00:00:00Z' }, { expires_at: '2000-01-01T00:00:00Z' },
    { user_id: 'other-owner' }, { agent_id: 'my_assistant' },
  ].map((flags, n) => row(`invalid-${n}`, 'JOB ID: 001234; private invalid record.', { importance: 5, ...flags }));
  // An expired prefix longer than the search limit must not starve a valid match.
  const expired = Array.from({ length: 100 }, (_, n) => row(`expired-${n}`,
    'JOB ID: 001234; old entry.', { importance: 5, expires_at: '2000-01-01T00:00:00Z' }));
  const db = database([...invalid, ...expired, row('valid', 'JOB ID: 001234; approved current entry.', { importance: 1 })]);
  db.extraSearchRows = [row('wrong-binding', 'JOB ID: 001234; foreign.', { user_id: 'other-owner' })];
  const recalled = await load(db, { queryText: 'Find job 001234' });
  assert.deepEqual(recalled.map(memory => memory.id), ['valid']);
  const direct = korlixAgentRuntimeMemories(invalid.slice(0, 5));
  assert.deepEqual(direct, []);
});

test('search input cannot inject PostgREST filters and remains bounded', async () => {
  const db = database([row('owned', 'Alpha 1234 approved.'),
    row('foreign', 'Alpha 1234 approved.', { user_id: 'foreign-owner' })]);
  await load(db, { queryText: '1234),user_id.eq.foreign-owner,%_\\ alpha or not beta ' +
    'word '.repeat(900) });
  assert.ok(db.calls.length <= 8);
  for (const call of db.calls.filter(c => c.search)) {
    assert.match(call.or, /^expires_at\.is\.null,expires_at\.gt\.\d{4}-/);
    assert.ok(!call.or.includes('foreign-owner'));
    assert.equal(call.search.options.type, 'plain');
    assert.equal(call.limit, 64);
  }
});

test('a query with only conversational boilerplate retains the existing single bounded lookup', async () => {
  const db = database([row('one', 'Approved normal memory.')]);
  assert.equal((await load(db, { queryText: 'Nova please tell me what you remember' }))[0].id, 'one');
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].limit, 24);
});

test('an oversized first memory does not block smaller memories and actual serialized lines obey the budget', () => {
  const selected = korlixAgentRuntimeMemories([
    row('too-big', '"\\'.repeat(1000), { importance: 5 }),
    row('fits', 'A concise approved fact.', { importance: 1 }),
  ], { maximumCharacters: 1000 });
  assert.deepEqual(selected.map(memory => memory.id), ['fits']);

  const noisy = Array.from({ length: 10 }, (_, n) => ({
    ...row(`quoted-${n}`, `Record ${n}: ` + '"\\'.repeat(120)),
    tags: ['detail'.repeat(7), 'another-tag'], label: 'Quoted workbook values',
  }));
  const profile = korlixAgentProfileFromRow({ agentId: agent, row: { memory_enabled: true } });
  const runtime = korlixAgentRuntimeView({ profile, memories: noisy,
    memoryOptions: { maximumItems: 24, maximumCharacters: 1200 } });
  const lines = runtime.instructions.split('\n').filter(line => /^\d+\. \{/.test(line));
  assert.ok(lines.length > 0);
  assert.ok(lines.join('\n').length <= 1200, 'budget includes JSON escaping, labels, tags and line prefixes');
});

test('database query errors propagate instead of silently presenting incomplete recall as success', async () => {
  const db = database([row('one', 'JOB ID: 1234; relevant.')]); db.failSearch = true;
  await assert.rejects(load(db, { queryText: 'job 1234' }));
});

test('reapproving identical spreadsheet content updates one scoped memory; changed content remains separate', async () => {
  const db = database();
  const body = { confirmed: true, kind: 'fact', source: 'file_memory:1234567890abcdef',
    content: 'Worksheet: "Sheet1"\nRow 2: A2="001234" | B2="Needs excavation"',
    tags: ['spreadsheet', 'file_memory', 'ext_xlsx'] };
  const save = (overrides = {}) => korlixAgentSaveMemoryV1({
    client: db, userId: owner, agentId: agent, body, ...overrides,
  });
  const first = await save(), second = await save();
  assert.equal(second.id, first.id);
  assert.equal(db.tables.get(TABLE).length, 1);
  assert.match(db.tables.get(TABLE)[0].memory_key, /^spreadsheet:[a-f0-9]{64}$/);
  await save({ body: { ...body, content: body.content.replace('excavation', 'inspection') } });
  await save({ userId: 'another-owner' });
  await save({ agentId: 'my_assistant' });
  assert.equal(db.tables.get(TABLE).length, 4);
});

test('explicit keys, ordinary saves and confirmation requirements retain their existing behavior', async () => {
  const db = database();
  const body = { confirmed: true, kind: 'fact', content: 'Approved source fact.',
    source: 'file_memory:1234567890abcdef', tags: ['file_memory', 'ext_csv'] };
  const save = changed => korlixAgentSaveMemoryV1({ client: db, userId: owner, agentId: agent, body: changed });
  await save({ ...body, memoryKey: 'customer-specified-key' });
  assert.equal(db.tables.get(TABLE)[0].memory_key, 'customer-specified-key');
  await save({ ...body, source: 'user_confirmed' });
  await save({ ...body, source: 'user_confirmed' });
  await save({ ...body, tags: ['ext_pdf'] });
  await save({ ...body, tags: ['ext_pdf'] });
  assert.equal(db.tables.get(TABLE).length, 5, 'only spreadsheet file-memory saves get derived keys');
  await assert.rejects(save({ ...body, confirmed: false }), error => error.code === 'agent_memory_confirmation_required');
});

test('a reviewed two-sheet Excel import persists and recalls all 116 synthetic records after a fresh session without duplicate reuploads', async () => {
  const count = 116;
  const identifiers = Array.from({ length: count }, (_, n) => `JOB-SYN-${String(n + 1).padStart(6, '0')}`);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Category', 'Count'], ['Synthetic field records', count], ['Workbook sheets', 2],
  ]), 'Summary');
  const rows = [['JOB ID', 'ASSET ID', 'ASSET NAME', 'TECHNICIAN', 'NOTES', 'LOCATION', 'METER SIZE', 'CYCLE']];
  for (let n = 0; n < count; n++) {
    rows.push([identifiers[n], 1000 + n, `Synthetic location ${n + 1}`,
      n % 2 ? 'Synthetic technician A' : 'Synthetic technician B',
      `Inspect pit and confirm access before work. This is synthetic record ${n + 1}, with no customer information.`,
      `Synthetic zone ${n % 8 + 1}`, n % 2 ? '1 inch' : '3/4 inch', `SYN-${n % 4 + 1}`]);
  }
  const detail = XLSX.utils.aoa_to_sheet(rows);
  for (let n = 2; n <= count + 1; n++) detail[`B${n}`].z = '000000';
  XLSX.utils.book_append_sheet(book, detail, 'Field Records');
  const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const file = { originalname: 'synthetic_field_records.xlsx', mimetype: 'application/octet-stream', buffer };
  const hash = createHash('sha256').update(buffer).digest('hex');
  const db = database();
  const preview = await analyzeAgentSpreadsheet(file);
  assert.equal(preview.coverage.complete, true);
  assert.equal(preview.coverage.sheetCount, 2);
  assert.equal(preview.coverage.totalRows, count + 4);
  assert.ok(preview.suggestions.length > 1);
  assert.ok(preview.text.length > 12000, 'fixture exceeds the old voice context budget');
  assert.equal(db.tables.get(TABLE).length, 0, 'analysis alone does not persist source data or memories');

  // This is the reviewed body the existing app submits: one confirmed record
  // per selected suggestion, with provenance and no caller-provided memoryKey.
  const approvedBody = suggestion => ({
    confirmed: true, kind: suggestion.kind, label: suggestion.label,
    content: `${suggestion.content}\n\n[Source file: ${file.originalname} | Sheet ${suggestion.sourceSheet} | Row ${suggestion.sourceRow} | MIME: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet | SHA-256: ${hash}]`,
    tags: [...suggestion.tags, 'file_memory', `file_${hash.slice(0, 12)}`, 'ext_xlsx'],
    importance: suggestion.importance, sensitive: suggestion.sensitive,
    source: `file_memory:${hash.slice(0, 16)}`,
  });
  for (const suggestion of preview.suggestions) {
    await korlixAgentSaveMemoryV1({ client: db, userId: owner, agentId: agent, body: approvedBody(suggestion) });
  }
  assert.equal(db.tables.get(TABLE).length, preview.suggestions.length);

  const repeated = await analyzeAgentSpreadsheet(file);
  for (const suggestion of repeated.suggestions) {
    await korlixAgentSaveMemoryV1({ client: db, userId: owner, agentId: agent, body: approvedBody(suggestion) });
  }
  assert.equal(db.tables.get(TABLE).length, preview.suggestions.length, 'identical reapproval creates no duplicate stored chunks');

  // A new DB client/array exercises persisted rows rather than any retained
  // parser preview, query marker, or in-memory conversation state.
  const fresh = database(db.tables.get(TABLE));
  const memories = await load(fresh, { maximumItems: 100, maximumCharacters: 64000 });
  const profile = korlixAgentProfileFromRow({ agentId: agent, row: { memory_enabled: true } });
  const runtime = korlixAgentRuntimeView({ profile, memories, persistenceConfigured: true,
    memoryOptions: { maximumItems: 100, maximumCharacters: 64000 } });
  assert.equal(runtime.memoryCount, preview.suggestions.length);
  assert.ok(runtime.instructions.includes(identifiers[0]));
  assert.ok(runtime.instructions.includes(identifiers.at(-1)));
  const recalledIdentifiers = runtime.instructions.match(/JOB-SYN-\d{6}/g) || [];
  assert.equal(recalledIdentifiers.length, count, 'each source identifier appears once in final runtime instructions');
  assert.deepEqual(new Set(recalledIdentifiers), new Set(identifiers));
  assert.ok(runtime.instructions.includes('Synthetic field records'), 'summary worksheet survives persistence too');
  const memoryLines = runtime.instructions.split('\n').filter(line => /^\d+\. \{/.test(line));
  assert.ok(memoryLines.join('\n').length <= 64000);
  assert.ok(runtime.instructions.length < 90000, 'full instructions fit the updated voice-session cap');
});

test('PostgreSQL simple plain search matches exact numeric identifiers and treats operators as text', async () => {
  const db = new PGlite();
  try {
    await db.exec('create table memory_fixture (id integer, content text)');
    await db.query('insert into memory_fixture values (1,$1),(2,$2),(3,$3)', [
      'Row 2: A2="001234" | B2="PIT-7B9"', 'Row 3: A3="99001234"', 'unrelated private record',
    ]);
    const result = await db.query("select id from memory_fixture where to_tsvector('simple',content) @@ plainto_tsquery('simple',$1)", ['001234']);
    assert.deepEqual(result.rows.map(r => r.id), [1]);
    const injected = await db.query("select id from memory_fixture where to_tsvector('simple',content) @@ plainto_tsquery('simple',$1)", ['001234 | unrelated']);
    assert.deepEqual(injected.rows, []);
  } finally {
    await db.close();
  }
});
