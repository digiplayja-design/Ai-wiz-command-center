import test from "node:test";
import assert from "node:assert/strict";
import { installWorkdesk } from "../social/ai_team/workdesk.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { loadAiWorkforce } from "../workforce/activity.mjs";

const [owner, employee, other, org, otherOrg, ownerProfile, employeeProfile] =
  Array.from({ length: 7 }, () => randomUUID());
const mailAgent = "custom_supervisor";
const environment = {
  KORLIX_AI_ENABLED: "true",
  RENDER_EXTERNAL_URL: "https://fixture.onrender.com",
  KORLIX_VAPI_NOVA_OWNER_UID: owner,
  KORLIX_VAPI_NOVA_AGENT_ID: mailAgent,
  KORLIX_VAPI_NOVA_ASSISTANT_ID: "fixture-assistant",
};
const rpcName = "korlix_workforce_ai_activity_v1";
const db = new PGlite();

test.before(async () => {
  // Project the production columns the RPC consumes. Deliberately populate sensitive
  // neighboring fields to catch accidental joins or serialization of entire records.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema korlix_ai_private;
    create table public.korlix_workforce_orgs(id uuid primary key, owner_id uuid);
    create table public.korlix_workforce_members(org_id uuid, user_id uuid, role text,
      active boolean default true, display_name text default 'PRIVATE_MEMBER');
    create table public.korlix_social_profiles(id uuid primary key, user_id uuid,
      suspended boolean default false, handle text default 'PRIVATE_CONTACT');
    create table korlix_ai_private.settings(singleton boolean default true, owner_profile_id uuid,
      visible boolean default true, chat_enabled boolean default true,
      daily_claim_cap int default 60, daily_member_cap int default 20, claims int default 0,
      usage_day date default current_date, reserved_usd_micro int default 0, budget_month date);
    create table korlix_ai_private.nova_workdesk(singleton boolean default true,
      profile_id uuid, version bigint default 1, pending bigint default 0);
    create table korlix_ai_private.agents(agent_id text primary key, handle text, name text,
      role text, department text, bio text default 'PRIVATE_BIO');
    create table korlix_ai_private.turns(agent_id text, profile_id uuid, status text,
      created_at timestamptz default now(), available_at timestamptz default now(),
      expires_at timestamptz, lease_token uuid, replied_at timestamptz,
      prompt text default 'PRIVATE_PROMPT', reply text default 'PRIVATE_REPLY');
    create table public.korlix_agent_email_messages(user_id uuid, agent_id text, status text,
      last_attempt_at timestamptz, created_at timestamptz default now(),
      updated_at timestamptz default now(), sent_at timestamptz,
      to_email text default 'private@example.invalid', subject text default 'PRIVATE_SUBJECT',
      text_body text default 'PRIVATE_BODY', metadata jsonb default '{"contact":"PRIVATE_CONTACT"}');
    grant usage on schema public, korlix_ai_private to service_role;
    grant select on all tables in schema public, korlix_ai_private to service_role;
    insert into public.korlix_workforce_orgs values ('${org}','${owner}'), ('${otherOrg}','${other}');
    insert into public.korlix_workforce_members(org_id,user_id,role) values
      ('${org}','${owner}','owner'), ('${org}','${employee}','employee'), ('${otherOrg}','${other}','owner');
    insert into public.korlix_social_profiles(id,user_id) values
      ('${ownerProfile}','${owner}'), ('${employeeProfile}','${employee}');
    insert into korlix_ai_private.settings(owner_profile_id) values ('${ownerProfile}');
    insert into korlix_ai_private.nova_workdesk(profile_id) values ('${employeeProfile}');
    insert into korlix_ai_private.agents(agent_id,handle,name,role,department)
      select id,id || '_ai','Agent ' || id,'Specialist','Technology'
      from (select 'tech0' || i as id from generate_series(1,6) as i) roster;
    insert into korlix_ai_private.agents(agent_id,handle,name,role,department)
      values ('ops01','supervisor_ai','Supervisor','Review','Operations');
  `);
  await db.exec(await readFile(new URL("../workforce/activity.sql", import.meta.url), "utf8"));
  await db.query("insert into korlix_ai_private.workforce_link(org_id) values ($1)", [org]);
});
test.after(() => db.close());
test.beforeEach(async () => {
  await db.exec(`truncate korlix_ai_private.turns, public.korlix_agent_email_messages,
      korlix_ai_private.workdesk_activity;
    update korlix_ai_private.nova_workdesk set pending=0;
    update korlix_ai_private.settings set chat_enabled=true, claims=0;
    update public.korlix_workforce_members set active=true;
    update public.korlix_social_profiles set suspended=false;`);
});

async function read(actor = owner, scope = org, agent = mailAgent, role = "service_role") {
  await db.exec("set role " + role);
  try {
    const { rows } = await db.query(
      `select public.${rpcName}($1::uuid,$2::uuid,$3::text) as data`, [actor, scope, agent],
    );
    return rows[0].data;
  } finally {
    await db.exec("reset role");
  }
}
const database = {
  async rpc(name, { p_actor, p_org, p_mail_agent }) {
    assert.equal(name, rpcName);
    return { data: await read(p_actor, p_org, p_mail_agent), error: null };
  },
};
const load = (overrides = {}) =>
  loadAiWorkforce({ database, actor: owner, org, environment, now: Date.now(), ...overrides });
const agent = (result, id = "ops01") => result.agents.find((a) => a.agent_id === id);
function publicFieldsOnly(result) {
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|example\.invalid|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-/i);
}

test("RPC requires service role and the matching Workforce and Social owner", async () => {
  for (const role of ["anon", "authenticated"])
    await assert.rejects(read(owner, org, mailAgent, role), /permission denied/i);
  for (const [actor, scope] of [[employee, org], [other, org], [other, otherOrg],
    [owner, otherOrg], [owner, randomUUID()]]) {
    assert.equal(await read(actor, scope), null);
    assert.equal(await load({ actor, org: scope }), null);
  }
});

test("only a current Messenger lease is working, never a queue, expiry or completed reply", async () => {
  await db.exec(`
    insert into korlix_ai_private.turns(agent_id,profile_id,status,created_at,expires_at,lease_token,replied_at)
    values
      ('tech01','${ownerProfile}','working',now(),now()+interval '2 minutes',gen_random_uuid(),null),
      ('tech02','${employeeProfile}','queued',now(),null,null,null),
      ('tech03','${employeeProfile}','working',now()-interval '5 minutes',now()-interval '1 minute',gen_random_uuid(),null),
      ('tech04','${ownerProfile}','queued',now()-interval '2 days',null,null,null),
      ('tech05','${employeeProfile}','done',now()-interval '5 minutes',null,null,now());`);
  const result = await load();
  publicFieldsOnly(result);
  publicFieldsOnly(await read());
  assert(Number.isFinite(Date.parse(result.as_of)));
  assert.equal(result.agents.length, 7);
  const fields = ["agent_id", "name", "department", "handle", "role", "status",
    "activity", "updated_at", "avatar_url"].sort();
  assert.equal(agent(result, "tech01").status, "working");
  assert.equal(agent(result, "tech02").status, "queued");
  for (const id of ["tech03", "tech04"]) assert.equal(agent(result, id).status, "attention");
  for (const id of ["tech05", "tech06", "ops01"])
    assert.equal(agent(result, id).status, "available", id);
  for (const item of result.agents) {
    assert.deepEqual(Object.keys(item).sort(), fields);
    assert.equal(new URL(item.avatar_url).origin, environment.RENDER_EXTERNAL_URL);
    assert(item.avatar_url.endsWith("/" + item.agent_id + ".webp"));
    assert(item.activity && item.name && item.role && item.department && item.handle);
  }
});

test("only an active dispatch for the configured owner and agent appears as mail work", async () => {
  await db.exec(`
    insert into public.korlix_agent_email_messages(user_id,agent_id,status,last_attempt_at)
    values ('${other}','${mailAgent}','sending',now()),
           ('${owner}','unrelated_agent','sending',now()),
           ('${owner}','${mailAgent}','sending',now()-interval '2 days'),
           ('${owner}','${mailAgent}','draft',now());`);
  assert.notEqual(agent(await load()).status, "working");
  await db.query(`insert into public.korlix_agent_email_messages(user_id,agent_id,status,last_attempt_at)
    values ($1,$2,'sending',now())`, [owner, mailAgent]);
  const result = await load();
  assert.equal(agent(result).status, "working");
  assert.match(agent(result).activity, /mail/i);
  publicFieldsOnly(result);
  publicFieldsOnly(await read());
  const unbound = await load({ environment: { ...environment, KORLIX_VAPI_NOVA_OWNER_UID: other } });
  assert.notEqual(agent(unbound).status, "working");
});

test("a private open follow-up is waiting, not active work, and clears when resolved", async () => {
  await db.exec("update korlix_ai_private.nova_workdesk set pending=2");
  const pending = await load();
  assert.equal(agent(pending).status, "waiting");
  publicFieldsOnly(pending);
  await db.exec("update korlix_ai_private.nova_workdesk set pending=0");
  const cleared = agent(await load());
  assert.notEqual(cleared.status, "waiting");
  assert.notEqual(cleared.status, "working");
});

test("the private link cannot be reused with a second workspace or an inactive owner", async () => {
  const unlinked = randomUUID();
  await db.query("insert into public.korlix_workforce_orgs values ($1,$2)", [unlinked, owner]);
  await db.query(`insert into public.korlix_workforce_members(org_id,user_id,role)
    values ($1,$2,'owner')`, [unlinked, owner]);
  assert.equal(await read(owner, unlinked), null);
  await db.query("update public.korlix_workforce_members set active=false where user_id=$1", [owner]);
  assert.equal(await read(), null);
  await db.query("update public.korlix_workforce_members set active=true where user_id=$1", [owner]);
  await db.query("update public.korlix_social_profiles set suspended=true where id=$1", [ownerProfile]);
  assert.equal(await read(), null);
});

test("idle, capped and disabled channels never imply active work", async () => {
  const status = async () => agent(await load(), "tech06").status;
  assert.equal(await status(), "available");
  await db.exec("update korlix_ai_private.settings set claims=daily_claim_cap");
  assert.equal(await status(), "waiting");
  await db.exec("update korlix_ai_private.settings set chat_enabled=false,claims=0");
  assert.equal(await status(), "offline");
});

test("only authorized Workdesk runs can start or finish, and stale runs cannot stay working", async () => {
  const first = randomUUID(), second = randomUUID();
  async function phase(id, event, run, role = "service_role") {
    await db.exec("set role " + role);
    try {
      const { rows } = await db.query(
        "select public.korlix_ai_workdesk_phase_v1($1,$2,$3::uuid) as ok", [id,event,run],
      );
      return rows[0].ok;
    } finally {
      await db.exec("reset role");
    }
  }
  for (const role of ["anon", "authenticated"])
    await assert.rejects(phase("ops01", "start", first, role), /permission denied/i);
  assert.equal(await phase("tech02", "start", first), false);
  assert.equal(await phase("ops01", "unknown", first), false);
  assert.equal(await phase("ops01", "complete", first), false);
  assert.equal((await db.query("select * from korlix_ai_private.workdesk_activity")).rows.length, 0);
  assert.equal(await phase("ops01", "start", first), true);
  assert.equal(await phase("ops01", "complete", second), false);
  assert.equal(await phase("ops01", "start", second), false);
  const running = agent(await load());
  assert.equal(running.status, "working");
  assert.match(running.activity, /review/i);
  publicFieldsOnly(running);
  assert.equal(await phase("ops01", "complete", first), true);
  assert.equal(await phase("ops01", "start", first), false);
  assert.equal(agent(await load()).status, "available");
  assert.equal(await phase("ops01", "start", second), true);
  assert.equal(await phase("tech01", "start", randomUUID()), true);
  assert.match(agent(await load(), "tech01").activity, /plan/i);
  await db.exec(`update korlix_ai_private.workdesk_activity
    set started_at=now()-interval '11 minutes' where agent_id='ops01'`);
  assert.equal(await phase("ops01", "start", second), false);
  assert.equal(agent(await load()).status, "attention");
  const next = randomUUID();
  assert.equal(await phase("ops01", "start", next), true);
  assert.equal(await phase("ops01", "complete", second), false);
  assert.equal(await phase("ops01", "failed", next), true);
  assert.equal(agent(await load()).status, "attention");
});

test("a stale, malformed or unavailable activity feed is not displayed", async () => {
  const data = await read();
  const now = Date.parse(data.as_of);
  const feed = (value) => ({ rpc: async () => ({data: value, error: null}) });
  assert.equal(await load({ database: feed(data), now: now + 90000 }), null);
  assert.equal(await load({ database: feed(data), now: now - 90000 }), null);
  data.agents[0].status = "invalid";
  assert.equal(await load({database: feed(data)}), null);
  assert.equal(await load({database: { rpc: async () => { throw Error("PRIVATE_ERROR"); } }}), null);
});

test("Workdesk activity accepts only signed service calls with fixed phases and no extra data", async () => {
  const key = randomBytes(32).toString('hex');
  const routes = new Map(), calls = [];
  let outcome = {data: true};
  installWorkdesk({post: (name, fn) => routes.set(name, fn)}, {
    env: {NOVA_WORKDESK_KEY:key}, database: {rpc: async (...args) => {
      calls.push(args);
      return outcome;
    }},
  });
  const route = routes.get('/api/social/ai_team/workdesk/activity');
  const event = {agent:'ops01', phase:'start', run:randomUUID()};
  const send = async (body, token=key, query={}) => {
    const res = {
      set(name, value) { this.cache = value; },
      status(code) { this.code = code; return this; },
      json(obj) { this.payload = obj; },
    };
    await route({body, query, headers:token?{authorization:'Bearer '+token}:{}}, res);
    assert.match(res.cache,/no-store/);
    assert.deepEqual(res.payload, {ok:res.code===200});
    return res.code;
  };
  assert.equal(await send(event, null),401);
  assert.equal(await send(event, randomBytes(32).toString('hex')),401);
  for(const body of [null,[],{...event,agent:'rev04'},{...event,run:'fake'},
    {...event,phase:'pay'},{...event,subject:'private'}])assert.equal(await send(body),400);
  assert.equal(await send(event,key,{extra:'1'}),400);
  assert.equal(calls.length,0);
  assert.equal(await send(event),200);
  assert.deepEqual(calls,[['korlix_ai_workdesk_phase_v1',{
    p_agent:event.agent,p_phase:event.phase,p_run:event.run,
  }]]);
  outcome={data:false};
  assert.equal(await send(event),409);
  outcome={error:new Error('private')};
  assert.equal(await send(event),503);
});
