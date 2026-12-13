import { registerAppStudio } from '../app_studio/routes.mjs';
import { payment } from '../app_studio/data.mjs';
import { verifyDesign } from '../app_studio/verification.mjs';
let builds, usage, provider, answers, created, deleted, cancelled, uploaded;
const complete = (spec = template('crm')) => ({ status: 'completed', output_text: JSON.stringify(spec) });
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import sharp from 'sharp';
import { registerAppPortals } from '../app_studio/portal.mjs';
import { template } from '../app_studio/model.mjs';
let db, server, base, service, owner, customer, other, staff, unverified, banned, objects;
const actors = new Map();
const database = {
  rpc: async (name, p) => {
    try {
      assert.ok(
        ['korlix_app_portal_v1', 'korlix_app_studio_v1', 'korlix_studio_job', 'korlix_studio_data'].includes(
          name,
        ),
      );
      return {
        data: (
          await db.query('select public.' + name + '($1,$2,$3,$4) r', [
            p.p_actor,
            p.p_action,
            p.p_id,
            p.p_data,
          ])
        ).rows[0].r,
      };
    } catch (error) {
      if (process.env.APP_DEBUG) console.error(error.message, error.where);
      return { error };
    }
  },
  storage: {
    from(bucket) {
      assert.equal(bucket, 'korlix-app-portals');
      return {
        upload: async (path, bytes) => {
          objects.set(path, Buffer.from(bytes));
          return { data: { path } };
        },
        download: async (path) => ({
          data: objects.has(path) ? new Blob([objects.get(path)]) : null,
          error: objects.has(path) ? null : Error('Missing'),
        }),
        remove: async (paths) => {
          for (const p of paths) objects.delete(p);
          return {};
        },
      };
    },
  },
};
async function user(n, { verified = true, ban = false } = {}) {
  const id = randomUUID(),
    session = randomUUID(),
    email = n + '.' + id.slice(0, 7) + '@example.test',
    token =
      'fixture.' + Buffer.from(JSON.stringify({ session_id: session })).toString('base64url') + '.fixture';
  await db.query(
    "insert into auth.users(id,email,email_confirmed_at,banned_until)values($1,$2,case when $3 then now() else null end,case when $4 then now()+interval '1 day' else null end)",
    [id, email, verified, ban],
  );
  await db.query('insert into auth.sessions(id,user_id)values($1,$2)', [session, id]);
  const u = { id, email, session, token };
  actors.set(token, u);
  return u;
}
async function api(
  path = '',
  { actor = owner, method = 'GET', body, status = 200, runtimeToken, raw = false } = {},
) {
  const headers = {};
  if (runtimeToken) headers.Authorization = 'Portal ' + runtimeToken;
  else if (actor) headers.Authorization = 'Bearer ' + actor.token;
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + path, {
    method,
    headers,
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  });
  assert.equal(r.status, status, await (async () => (r.status === status ? '' : r.clone().text()))());
  if (raw) return r;
  const d = await r.json();
  return d;
}
async function project() {
  const id = randomUUID();
  await db.query("select public.korlix_app_studio_v1($1,'create',$2,$3)", [
    owner.id,
    id,
    { name: 'Fixture Portal', brief: { idea: 'Customer portal' }, spec: template('crm') },
  ]);
  return id;
}
async function publish(id, extra = {}, status = 200) {
  return api('/projects/' + id + '/portal', {
    method: 'PUT',
    body: {
      version: 0,
      project_version: 1,
      name: 'Fixture business',
      description: 'Private customer support',
      payment_url: '',
      published: true,
      confirmed: true,
      ...extra,
    },
    status,
  });
}
async function invite(id, u = customer, role = 'customer') {
  return api('/portals/' + id + '/invites', {
    method: 'POST',
    body: { email: u.email, role, expires_days: 7 },
    status: 201,
  });
}
async function join(id, u = customer, role = 'customer') {
  const i = await invite(id, u, role);
  return api('/portals/join', { actor: u, method: 'POST', body: { code: i.code, portal_id: id } });
}
async function launch(id, u = owner) {
  const d = await api('/portals/' + id + '/session', { actor: u, method: 'POST' });
  assert.match(d.launch_url, new RegExp('/portals/' + id + '/#launch='));
  return new URL(d.launch_url).hash.slice(8);
}
async function session(id, u = owner) {
  const code = await launch(id, u);
  return (await api('/portals/' + id + '/runtime/exchange', { actor: null, method: 'POST', body: { code } }))
    .token;
}
async function request(id, token, extra = {}) {
  return (
    await api('/portals/' + id + '/runtime/requests', {
      runtimeToken: token,
      method: 'POST',
      body: {
        request_key: randomUUID(),
        title: 'Replace a fixture',
        description: 'Please review the attached photo.',
        ...extra,
      },
      status: 201,
    })
  ).request;
}
const runpath = (id, p = '') => '/portals/' + id + '/runtime' + p;
test.before(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create role supabase_auth_admin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key,bucket_id text,name text);alter table storage.objects enable row level security;grant select,insert on storage.objects to anon,authenticated;grant usage on schema storage to anon,authenticated;create policy legacy_wide on storage.objects for all to anon,authenticated using(true) with check(true);create table public.usage_counters(id uuid primary key,user_id uuid,credits_used integer default 0,standard_generations integer default 0,live_search_generations integer default 0,pdf_generations integer default 0,updated_at timestamptz default now());grant all on usage_counters to service_role;grant usage on schema auth to supabase_auth_admin;grant select,delete on auth.users to supabase_auth_admin;`,
  );
  const dir = new URL('../../supabase/migrations/', import.meta.url),
    names = await readdir(dir);
  for (const suffix of [
    '_app_studio_projects.sql',
    '_app_studio_customer_portals.sql',
    '_app_studio_builds.sql',
  ])
    await db.exec(
      await readFile(
        new URL(
          names.find((n) => n.endsWith(suffix)),
          dir,
        ),
        'utf8',
      ),
    );
  const app = express();
  app.use(express.json());
  builds = registerAppStudio(app, {
    database,
    requireUser: async (q) => actors.get(q.headers.authorization?.slice(7)),
    autoStart: false,
    clientFactory: () => provider,
    generate: async () => template('crm'),
    aiAccess: async () => ({ allowed: true, usageId: usage, creditLimit: 15, requestLimit: 15 }),
  });
  service = registerAppPortals(app, {
    database,
    requireUser: async (q) => actors.get(q.headers.authorization?.slice(7)),
    autoStart: false,
    logger: { warn() {} },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port + '/api/app-studio';
});
test.beforeEach(async () => {
  await db.exec('reset role');
  objects = new Map();
  owner = await user('owner');
  customer = await user('customer');
  other = await user('other');
  staff = await user('staff');
  unverified = await user('pending', { verified: false });
  banned = await user('banned', { ban: true });
  await db.exec('set role service_role');
  usage = randomUUID();
  await db.query('insert into usage_counters(id,user_id)values($1,$2)', [usage, owner.id]);
  answers = [];
  created = [];
  deleted = [];
  cancelled = [];
  uploaded = [];
  provider = {
    responses: {
      create: async (body) => {
        created.push(body);
        return answers.shift() || complete();
      },
      retrieve: async (id) => {
        assert.equal(id, 'resp_hidden');
        return answers.shift() || complete();
      },
      cancel: async (id) => cancelled.push(id),
      delete: async (id) => deleted.push(id),
    },
    files: {
      create: async (opt) => {
        uploaded.push(opt);
        return { id: 'file_hidden' };
      },
      delete: async (id) => deleted.push(id),
    },
  };
});
test.after(async () => {
  builds?.stop();
  service?.stop();
  server?.closeAllConnections();
  if (server) await new Promise((r) => server.close(r));
  await db?.close();
});

const build = (id, extra = {}, status = 202) =>
  api('/projects/' + id + '/build', {
    method: 'POST',
    status,
    body: {
      version: 1,
      mode: 'professional',
      consent: true,
      request_key: randomUUID(),
      message: 'Build my contacts',
      ...extra,
    },
  });
async function settle() {
  for (let i = 0; builds.active.size && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(builds.active.size, 0);
}
async function pro() {
  const id = await project();
  await build(id);
  await settle();
  return id;
}
const used = async () =>
  (await db.query('select credits_used from usage_counters where id=$1', [usage])).rows[0].credits_used;
test('Professional validates, repairs and retests, and a lost acknowledgement costs one credit', async () => {
  const id = await project(),
    request_key = randomUUID();
  const broken = template('crm');
  broken.collections[0].id = 'home';
  answers.push(complete(broken), complete());
  await build(id, { request_key });
  await settle();
  const { run, project: p } = await api('/projects/' + id);
  assert.equal(p.spec.buildMode, 'professional');
  assert.equal(run.repairs, 1);
  assert.equal(run.state, 'completed');
  assert.equal(run.checks.length, 5);
  assert.equal(created.length, 2);
  assert.match(created[1].input, /reserved identifiers/);
  await build(id, { request_key }, 200);
  await build(id, { request_key, mode: 'quick' }, 409);
  assert.equal(await used(), 1);
  const zip = await api('/projects/' + id + '/release?version=2', { raw: true });
  const data = Buffer.from(await zip.arrayBuffer());
  assert.equal(data.readUInt16LE(0), 0x4b50);
  for (const file of [
    'icons/1024.png',
    'listing/store-draft.json',
    'native.mjs',
    'screenshots.mjs',
    'www/index.html',
  ])
    assert.ok(data.includes(file));
  await api('/projects/' + id + '/release?version=1', { status: 409 });
  await api('/projects/' + id + '/release?version=2', { actor: other, status: 404 });
});
test('Autonomous can resume after the 12 minute window, rechecks consent and hides provider references', async () => {
  const id = await project(),
    mode = 'autonomous';
  await build(id, { mode }, 400);
  answers.push({ status: 'queued', id: 'resp_hidden' }, { status: 'in_progress' }, complete());
  const { run } = await build(id, { mode, backgroundConsent: true });
  await settle();
  assert.equal(created[0].background, true);
  assert.equal(created[0].reasoning.experimental.persistent.deadline, '24h');
  await db.query("update korlix_app_runs set created_at=now()-interval '1 hour' where id=$1", [run.id]);
  const state = await api('/projects/' + id);
  assert.equal(state.run.stage, 'building');
  assert.ok(!JSON.stringify(state).includes('resp_hidden'));
  await builds.tick();
  await db.query("update korlix_app_runs set studio=studio-'pollAt' where id=$1", [run.id]);
  await builds.tick();
  assert.equal((await api('/runs/' + run.id)).run.state, 'completed');
  assert.deepEqual(deleted, ['resp_hidden']);
});
test('Only the owner can cancel, no late completion or duplicate refund', async () => {
  const id = await project();
  answers.push({ status: 'queued', id: 'resp_hidden' });
  const { run } = await build(id, { mode: 'autonomous', backgroundConsent: true });
  await settle();
  const path = '/runs/' + run.id + '/cancel',
    opt = { method: 'POST', body: { confirmed: true } };
  await api(path, { ...opt, actor: other, status: 404 });
  assert.equal(await used(), 1);
  await api(path, opt);
  await api(path, opt);
  await builds.tick();
  assert.equal(await used(), 0);
  assert.deepEqual(cancelled, ['resp_hidden']);
  assert.equal((await api('/projects/' + id)).project.version, 1);
});
test('Sketch and MP4 consent, format rejection, provider routing, expiry and file cleanup', async () => {
  const id = await project();
  async function media(bytes, revision, consent, status) {
    const b = new FormData();
    b.set('reference', new Blob([bytes]), 'ref.bin');
    b.set(
      'request',
      JSON.stringify({
        request_key: randomUUID(),
        message: 'Use this reference',
        version: revision,
        consent: true,
        referenceConsent: consent,
        mode: 'professional',
      }),
    );
    await api('/projects/' + id + '/build', { body: b, method: 'POST', status });
    await settle();
  }
  const png = await sharp({ create: { width: 30, height: 30, channels: 3, background: 'green' } })
    .png()
    .toBuffer();
  await media(png, 1, false, 400);
  await media('garbage', 1, true, 400);
  assert.equal(await used(), 0);
  await media(png, 1, true, 202);
  assert.equal(created[0].input[0].content[1].type, 'input_image');
  await media(Buffer.from('1234ftypisom1234mp4212345678'), 2, true, 202);
  assert.equal(created[1].tools[0].type, 'video_read');
  assert.equal(uploaded[0].expires_after.seconds, 3600);
  assert.deepEqual(deleted, ['file_hidden']);
});
test('every starter passes the renderer workflow', async () => {
  for (const k of ['crm', 'projects', 'personal', 'inventory', 'bookings', 'fieldwork'])
    await verifyDesign(template(k));
});

test('Live records start empty, isolate accounts, reject stale edits and protect populated fields', async () => {
  const id = await pro(),
    path = '/projects/' + id + '/records/contacts';
  assert.deepEqual((await api(path)).rows, []);
  const body = { id: randomUUID(), version: 0, design: 2, fields: { name: 'Client A' } };
  await api(path, { actor: other, status: 404 });
  await api(path, { method: 'POST', body: { ...body, fields: { name: 'X', admin: true } }, status: 400 });
  await api(path, { method: 'POST', body: { ...body, fields: {} }, status: 400 });
  const row = await api(path, { method: 'POST', body });
  assert.equal(row.version, 1);
  await api(path, { method: 'POST', body: { ...body, version: 1, fields: { name: 'Client B' } } });
  await api(path, { method: 'POST', body: { ...body, version: 1 }, status: 409 });
  assert.equal((await api(path)).rows[0].fields.name, 'Client B');
  answers.push(complete(template('inventory')));
  await build(id, { version: 2 });
  await settle();
  const result = await api('/projects/' + id);
  assert.equal(result.project.version, 2);
  assert.match(result.run.error, /Keep existing/);
  await api(path + '/' + body.id, { method: 'DELETE', body: { version: 2, design: 2, confirmed: true } });
  assert.deepEqual((await api(path)).rows, []);
});
test('Only explicitly enabled staff can use synchronized collections. Customers, stale portals and revoked sessions are denied', async () => {
  const id = await pro(),
    path = '/projects/' + id + '/connections';
  await publish(id, { project_version: 2 });
  await join(id, staff, 'staff');
  await join(id, customer, 'customer');
  const t = await session(id, staff),
    c = await session(id, customer),
    records = runpath(id, '/records/contacts');
  await api(records, { runtimeToken: t, status: 404 });
  const update = { version: 0, design: 2, confirmed: true, shared: true, checkout: false };
  await api(path, { method: 'PUT', body: update });
  await api(path, { method: 'PUT', body: update, status: 409 });
  assert.equal((await api(runpath(id, '/studio'), { runtimeToken: c })).shared, false);
  await api(records, { runtimeToken: c, status: 404 });
  const schema = await api(runpath(id, '/studio'), { runtimeToken: t });
  assert.equal(schema.collections.length, 2);
  assert.equal(schema.collections[0].records, undefined);
  const body = { id: randomUUID(), version: 0, design: 2, fields: { name: 'Shared' } };
  await api(records, { runtimeToken: t, method: 'POST', body });
  assert.equal((await api('/projects/' + id + '/records/contacts')).rows[0].fields.name, 'Shared');
  await build(id, { version: 2 });
  await settle();
  await api(records, { runtimeToken: t, status: 404 });
  await api(runpath(id, '/logout'), { runtimeToken: t, method: 'POST' });
  await api(records, { runtimeToken: t, status: 403 });
});
test('Stripe checks the published price, merchant, payer, session, repeated pay and verified status', async () => {
  const id = await pro();
  await publish(id, { project_version: 2 });
  await join(id, customer);
  await join(id, other);
  const t = await session(id, customer),
    a = await session(id, other),
    ticket = await request(id, t);
  const rpc = async (actor, action, data) =>
    (await db.query('select public.korlix_studio_data($1,$2,$3,$4) r', [actor, action, id, data])).rows[0].r;
  const store = (action, data) =>
    rpc(null, action, { ...data, session_hash: createHash('sha256').update(t).digest('hex') });
  const url = runpath(id, '/requests/' + ticket.id + '/checkout');
  const b = { version: 1, confirmed: true, amount: 1 };
  await rpc(owner.id, 'link', {
    design: 2,
    version: 0,
    shared: false,
    merchant: 'acct_verified',
    amount: 2500,
    live: false,
    product: 'Visit',
  });
  await api(url, { runtimeToken: a, method: 'POST', body: b, status: 404 });
  await api(url, { runtimeToken: t, method: 'POST', body: { ...b, version: 0 }, status: 409 });
  let calls = 0;
  const lookup = async (uid) => {
    assert.equal(uid, owner.id);
    return {
      remote_id: 'acct_verified',
      livemode: false,
      adapter: {
        checkout: async (p, wire) => {
          calls++;
          assert.equal(p.amount_cents, 2500);
          assert.equal(new URLSearchParams(wire).get('metadata[korlix_studio]'), p.booking_id);
          return { checkout_id: 'cs_test', checkout_url: 'https://checkout.stripe.com/test' };
        },
        retrieve: async (p) => {
          assert.equal(p.checkout_id, 'cs_test');
          return { paid: true, checkout_id: 'cs_test' };
        },
      },
    };
  };
  const pay = (b) => payment(store, ticket.id, b, 'https://app.test', lookup);
  assert.equal((await pay(b)).state, 'pending');
  assert.equal((await pay(null)).state, 'paid');
  assert.equal((await pay(b)).state, 'paid');
  assert.equal(calls, 1);
});
test('database tables and RPCs are restricted to backend service', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const tbl of ['records', 'links', 'payments'])
      assert.equal(
        (await db.query("select has_table_privilege($1,$2,'select') ok", [role, 'korlix_studio_' + tbl]))
          .rows[0].ok,
        false,
      );
    for (const fn of ['data', 'job'])
      assert.equal(
        (
          await db.query("select has_function_privilege($1,$2,'execute') ok", [
            role,
            'korlix_studio_' + fn + '(uuid,text,uuid,jsonb)',
          ])
        ).rows[0].ok,
        false,
      );
  }
});
