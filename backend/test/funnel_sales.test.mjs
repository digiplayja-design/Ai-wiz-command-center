import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import { registerFunnels } from '../funnels/routes.mjs';

const owner = randomUUID(),
  other = randomUUID();
const doc = {
  brand: 'Journey fixture',
  headline: 'Find your next step',
  subheadline: 'Ask our team.',
  cta: 'Send inquiry',
  thank_you: 'We received your inquiry.',
  benefits: ['Clear next steps'],
  faq: [],
  layout: 'consultation',
  accent: 'cyan',
  privacy_url: 'https://example.com/privacy',
  contact_email: 'team@example.com',
  booking_url: 'https://example.com/advice',
  form_mode: 'guided',
  questions: [
    { id: 'q-1', type: 'choice', label: 'Service', required: true, options: ['Installation', 'Advice'] },
    {
      id: 'q-2',
      type: 'text',
      label: 'Installation address',
      required: true,
      options: [],
      show_when: { question_id: 'q-1', equals: 'Installation' },
    },
  ],
  booking_routes: [
    {
      id: 'route-1',
      name: 'Installation consultation',
      question_id: 'q-1',
      equals: 'Installation',
      url: 'https://example.com/installation',
      button_label: 'Choose a time',
    },
  ],
};
let db,
  server,
  base,
  f,
  clock = Date.now() - 5000,
  providerCalls = 0;
const localFetch = fetch;
const reviews = [];
const json = async (r, status = 200) => {
  const d = await r.json();
  assert.equal(r.status, status, JSON.stringify(d));
  return d;
};
const api = (suffix = '', body, method = body ? 'POST' : 'GET', actor = owner) =>
  fetch(base + '/api/funnels' + suffix, {
    method,
    headers: { Authorization: actor, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const hidden = (h, k) =>
  (h.match(new RegExp(`name="${k}" value="([^"]*)"`))?.[1] ?? '')
    .replaceAll('&amp;', '&')
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"');
const counts = async () =>
  Object.fromEntries(
    await Promise.all(
      [
        'korlix_funnel_leads',
        'korlix_contacts',
        'korlix_funnel_followup_tasks',
        'korlix_funnel_followup_settings',
        'korlix_funnel_sequences',
        'korlix_agent_email_recipients',
        'korlix_funnel_attribution_events',
        'korlix_funnel_measurement_receipts',
      ].map(async (t) => [t, (await db.query(`select count(*)::int n from ${t}`)).rows[0].n]),
    ),
  );
async function publish() {
  f = (await json(await api('/' + f.id + '/publish', { version: f.version, confirmed: true }))).funnel;
}
async function visit(answer = 'Advice', email = 'v-' + randomUUID() + '@example.com') {
  const page = await fetch(base + '/f/' + f.slug + '?utm_source=partner&utm_campaign=k196');
  const html = await page.text();
  assert.equal(page.status, 200, html);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  clock += 2000;
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const body = {
    token: hidden(html, 'token'),
    name: 'Journey Visitor',
    email,
    message: 'K196 inquiry',
    consent: 'yes',
    utm_source: 'partner',
    utm_campaign: 'k196',
    'answer_q-1': answer,
  };
  const post = (suffix = 'lead', extra = {}) =>
    fetch(`${base}/f/${f.slug}/${suffix}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ ...body, ...extra }),
    });
  return { html, body, post };
}
async function submit(v, extra = {}) {
  const review = await v.post('step', { step: 'review', ...extra });
  const html = await review.text();
  assert.equal(review.status, 200, html);
  const fields = { ...extra, review_token: hidden(html, 'review_token') };
  const r = await v.post('lead', fields);
  assert.equal(r.status, 303, await r.text());
  return fields;
}
test.before(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create table user_profiles(id uuid primary key,tier text);create table korlix_agent_email_recipients(id uuid primary key default gen_random_uuid(),user_id uuid,email text,active boolean default true,consent_status text default 'transactional_only',source_reference text,suppressed_at timestamptz,suppression_reason text,updated_at timestamptz);grant usage on schema public to anon,authenticated,service_role;grant select,update on user_profiles to service_role;grant all on korlix_agent_email_recipients to service_role;alter default privileges in schema public grant all on tables to service_role;`,
  );
  for (const u of [owner, other]) {
    await db.query('insert into auth.users values($1)', [u]);
    await db.query("insert into user_profiles values($1,'enterprise')", [u]);
  }
  for (const file of [
    '20260921162128_enterprise_contacts_crm.sql',
    '20260922023935_enterprise_funnel_studio.sql',
    '20260922031813_funnel_followups.sql',
    '20260922035232_funnel_scheduled_followups.sql',
    '20260922042253_funnel_sequences.sql',
    '20260922090333_funnel_campaign_workspace.sql',
    '20260922145937_funnel_lead_inbox.sql',
    '20260922163931_funnel_rehearsal_readonly.sql',
    '20260922172151_funnel_lead_management.sql',
    '20260922180817_funnel_inquiry_cleanup.sql',
    '20260922211345_funnel_inquiry_questions.sql',
    '20260922215214_funnel_conditional_questions.sql',
    '20260922222703_funnel_booking_routes.sql',
    '20260924013755_funnel_campaign_attribution.sql',
    '20260924015359_funnel_campaign_attribution_grants.sql',
    '20260924020959_funnel_conversion_intake.sql',
  ])
    await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
  await db.exec(`
  create table korlix_workforce_orgs(id uuid primary key,owner_id uuid,name text,version int default 1,policy jsonb);
  create table korlix_workforce_members(org_id uuid,user_id uuid,role text,display_name text,active boolean default true,version int default 1,primary key(org_id,user_id));
  create table korlix_workforce_invites(id uuid primary key);
  create table korlix_workforce_audit(org_id uuid,actor_id uuid,action text,details jsonb);
  create table korlix_schedule_events(id uuid primary key,owner_id uuid,title text,slug text,state text,duration_minutes int);
  create table korlix_schedule_bookings(id uuid primary key,event_id uuid,owner_id uuid,guest_email text,starts_at timestamptz,state text);`);
  for (const file of [
    '20261002135317_workforce_business_workspace.sql',
    '20261213093000_funnel_sales_desk.sql',
  ])
    await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
  await db.exec('set role service_role');
  const database = {
    rpc: async (name, p) => {
      try {
        const args =
          name === 'korlix_funnel_rehearsal_v1'
            ? [p.p_actor, p.p_id]
            : [
                  'korlix_funnel_inbox_v1',
                  'korlix_funnel_lead_manage_v1',
                  'korlix_funnel_cleanup_preview_v1',
                  'korlix_funnel_cleanup_delete_v1',
                ].includes(name)
              ? [p.p_actor, p.p_id, p.p_data]
              : [p.p_actor, p.p_action, p.p_id ?? p.p_funnel, p.p_data];
        return {
          data: (
            await db.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) r`, args)
          ).rows[0].r,
        };
      } catch (error) {
        if (process.env.APP_DEBUG) console.log(error.message, error.where);
        return { error };
      }
    },
  };
  const forbidden = new Proxy(
    {},
    {
      get: () => () => {
        providerCalls++;
        throw Error('Provider action during a core journey');
      },
    },
  );
  const app = express();
  app.use(express.json());
  registerFunnels(app, {
    database,
    environment: {
      KORLIX_FUNNEL_FORM_SECRET: 'k196-local-fixture-only',
      KORLIX_FUNNEL_SCHEDULER_ENABLED: 'false',
    },
    requireUser: async (q) =>
      [owner, other].includes(q.headers.authorization) ? { id: q.headers.authorization } : null,
    now: () => clock,
    metaProvider: forbidden,
    googleAdsProvider: forbidden,
    generate: forbidden.generate,
    reviewSales: async (input) => {
      reviews.push(input);
      return {
        assessment: 'They asked for a demo.',
        question: 'What should we cover?',
        next_step: 'Plan the demo',
        reply: 'What should we cover in the session?',
      };
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  globalThis.fetch = (url, options) => {
    assert(String(url).startsWith(base + '/'), 'Only localhost fixture requests are allowed');
    return localFetch(url, options);
  };
});
test.beforeEach(async () => {
  clock += 60000;
  f = (
    await json(await api('', { name: 'Sales journey', slug: 'journey-' + randomUUID(), document: doc }), 201)
  ).funnel;
});
test.after(async () => {
  globalThis.fetch = localFetch;
  server?.closeAllConnections();
  await new Promise((r) => server.close(r));
  await db.close();
  assert.equal(providerCalls, 0);
});
const sales = (suffix = '', ...args) => api('/' + f.id + '/sales' + suffix, ...args);
const data = async (...args) => json(await sales(...args));
const change = (version, stage = 'qualified') => ({
  version,
  stage,
  amount_cents: 59850,
  milestone: 'proposal',
  private_note: 'Internal note',
  reason: '',
  next_step: 'Review offer',
  due_at: '2026-01-01T00:00:00Z',
  booking_id: null,
});
const variant = () => ({
  version: f.version,
  published_version: f.published_version,
  headline: 'Try a second headline',
  cta: 'Show me',
  confirmed: true,
});

test('Enterprise sales, booking, team owner, value and shared inbox changes', async () => {
  await publish();
  await json(await sales('', undefined, 'GET', other), 404);
  await json(await sales('', undefined, 'GET', 'bad'), 401);
  await json(await sales('?days=20'), 400);
  const v = await visit();
  await submit(v);
  const board = await data();
  assert.equal(board.metrics.new_count, 1);
  assert.equal(board.rows[0].source, 'partner');
  assert(!('email' in board.rows[0]));
  const id = board.rows[0].id,
    path = '/leads/' + id,
    org = randomUUID(),
    booking = randomUUID(),
    event = randomUUID();
  await db.query("insert into korlix_schedule_events values($1,$2,'Demo','sales-demo','published',30)", [
    event,
    owner,
  ]);
  await db.query("insert into korlix_schedule_bookings values($1,$2,$3,$4,now(),'confirmed')", [
    booking,
    event,
    owner,
    v.body.email,
  ]);
  await db.query("insert into korlix_workforce_orgs(id,owner_id,name) values($1,$2,'Test team')", [
    org,
    owner,
  ]);
  await db.query(
    "insert into korlix_workforce_members(org_id,user_id,role,display_name) values($1,$2,'owner','Owner'),($1,$3,'staff','Sales')",
    [org, owner, other],
  );
  assert.match((await data('/events')).events[0].url, /book\/sales-demo$/);
  const detail = await data(path);
  assert.equal(detail.bookings[0].id, booking);
  assert.match(detail.reply, /Hi Journey/);
  await json(await sales(path, { ...change(1), booking_id: randomUUID() }, 'PUT'), 409);
  const deal = await data(path, { ...change(1), booking_id: booking }, 'PUT');
  assert.equal(deal.lead.inbox_status, 'qualified');
  assert.equal(deal.history.length, 1);
  const due = await data('?filter=due&days=7&search=journey');
  assert.equal(due.metrics.booked, 1);
  assert.equal(due.metrics.pipeline, 59850);
  assert.equal(due.rows[0].priority, 0);
  assert.equal((await data('?search=nonexistent')).metrics.total, 1);
  const handoff = {
    confirmed: true,
    version: 2,
    org,
    member: other,
    member_version: 1,
    display_name: 'Sales',
    details: 'Prepare a demo',
  };
  await json(await sales(path + '/handoff', { ...handoff, display_name: 'Wrong' }), 409);
  const task = await data(path + '/handoff', handoff);
  assert.equal(task.task.assignee, 'Sales');
  await json(await sales(path + '/handoff', handoff), 409);
  await json(await sales(path + '/handoff', { ...handoff, version: 3 }), 409);
  assert.equal(
    (await db.query('select details from korlix_workforce_tasks')).rows[0].details,
    'Prepare a demo',
  );
  await json(await sales(path, change(3, 'won'), 'PUT'), 400);
  await json(await sales(path, { ...change(3), amount_cents: 0.123 }, 'PUT'), 400);
  const win = await data(path, { ...change(3, 'won'), confirmed: true }, 'PUT');
  assert.equal(win.deal.due_at, null);
  assert.equal(win.reply, null);
  assert.equal((await data()).metrics.won_value, 59850);
  await json(
    await api(
      '/' + f.id + '/inbox/' + id,
      { version: 4, status: 'in_review', private_note: 'Reopen' },
      'PATCH',
    ),
  );
  await json(await sales(path, change(4), 'PUT'), 409);
  assert.equal((await data()).metrics.won_value, 0);
  assert.equal((await data(path)).history[0].stage, 'in_review');
  await data(path, { ...change(5, 'lost'), reason: 'Budget', confirmed: true }, 'PUT');
  assert.equal((await data()).losses[0].reason, 'Budget');
  assert.equal((await counts()).korlix_funnel_followup_tasks, 0);
});
test('A/B requires confirmation, credits the signed request once, stops on pause or republish', async () => {
  await publish();
  const path = '/tests/start';
  await json(await sales(path, { ...variant(), confirmed: false }), 400);
  await json(await sales(path, { ...variant(), version: f.version + 1 }), 409);
  const tests = await data(path, variant());
  await json(await sales(path, variant()), 409);
  const v = await visit(),
    arm = v.html.includes('Try a second headline') ? 'b' : 'a';
  const review = await submit(v);
  await v.post('lead', review);
  const row = (await data('/tests')).tests[0];
  assert.equal(row['views_' + arm], 1);
  assert.equal(row['leads_' + arm], 1);
  assert.equal(row.leads_a + row.leads_b, 1);
  await json(await sales('/tests/stop', { id: randomUUID(), version: f.version, confirmed: true }), 409);
  await data('/tests/stop', { id: tests.tests[0].id, version: f.version, confirmed: true });
  assert.doesNotMatch((await visit()).html, /Try a second headline/);
  await data(path, variant());
  await publish();
  assert.equal((await data('/tests')).tests[0].reason, 'page_changed');
  await data(path, variant());
  await json(await api('/' + f.id + '/pause', { version: f.version }));
  assert((await data('/tests')).tests.every((x) => x.ended_at));
});
test('Owner-entered spend and tagged wins count once across filters and roles', async () => {
  await publish();
  await submit(await visit());
  const id = (await data()).rows[0].id,
    campaign = randomUUID();
  await db.query(
    "insert into korlix_funnel_campaigns(id,funnel_id,name,platform,daily_cents,days)values($1,$2,'Demo','google',200,3)",
    [campaign, f.id],
  );
  await db.query(
    'insert into korlix_funnel_campaign_reports(campaign_id,day,spend_cents,clicks,impressions) values($1,current_date,120,5,100)',
    [campaign],
  );
  await db.query('insert into korlix_funnel_attribution_links(campaign_id)values($1)', [campaign]);
  await db.query(
    'insert into korlix_funnel_attribution_events(lead_id,campaign_id,captured_at)values($1,$2,now())',
    [id, campaign],
  );
  await data('/leads/' + id, { ...change(1, 'won'), confirmed: true }, 'PUT');
  const board = await data('?days=30&filter=lost');
  assert.equal(board.matched, 0);
  assert.equal(board.sources[0].won, 1);
  assert.equal(board.campaigns[0].spend_cents, 120);
  assert.equal(board.campaigns[0].won_value, 59850);
  for (const role of ['anon', 'authenticated']) {
    assert.equal(
      (
        await db.query(
          "select has_function_privilege($1,'korlix_funnel_sales_v1(uuid,text,uuid,jsonb)','execute') ok",
          [role],
        )
      ).rows[0].ok,
      false,
    );
    for (const t of ['deals', 'deal_events', 'experiments', 'trials', 'test_leads'])
      assert.equal(
        (
          await db.query("select has_table_privilege($1,$2,'select,insert,update,delete') ok", [
            role,
            'korlix_funnel_' + t,
          ])
        ).rows[0].ok,
        false,
      );
  }
  await db.query("update user_profiles set tier='basic' where id=$1", [owner]);
  await json(await sales(), 403);
  await db.query("update user_profiles set tier='enterprise' where id=$1", [owner]);
});
test('NOVA reviews only the approved summary and stage without altering the deal or contacting anyone', async () => {
  await publish();
  await submit(await visit());
  const board = await data(),
    id = board.rows[0].id,
    path = '/leads/' + id + '/review';
  const input = { confirmed: true, summary: 'Asked for a demo', version: 1 };
  await json(await sales(path, { ...input, confirmed: false }), 400);
  await json(await sales(path, { ...input, private_note: 'secret' }), 400);
  await json(await sales(path, input, 'POST', other), 404);
  await json(await sales(path, { ...input, version: 2 }), 409);
  assert.deepEqual(reviews, []);
  const response = await data(path, input);
  assert.deepEqual(reviews, [{ stage: 'new', summary: input.summary }]);
  assert.equal(response.next_step, 'Plan the demo');
  assert.equal((await data()).rows[0].inbox_version, 1);
  assert.equal((await counts()).korlix_funnel_followup_tasks, 0);
});
