// Optional offline integration check. Run with @electric-sql/pglite installed
// only in the disposable test copy. All data are synthetic.
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createWorker, loadRoster} from '../../../backend/social/ai_team/worker/worker.mjs';

const db = new PGlite();
const rows = async (sql, args=[]) => (await db.query(sql, args)).rows;
const actor = randomUUID(), guest = randomUUID(), ownerProfile = randomUUID(), guestProfile = randomUUID();
const roster = await loadRoster();
const social = async (uid, action, payload = {}) =>
  (await rows('select public.korlix_ai_social_v1($1,$2,$3) as result',
    [uid, action, JSON.stringify(payload)]))[0].result;
const send = (uid, agent_id, content) => social(uid,'send',{agent_id,content,request_id:randomUUID()});
const history = async (uid, agent_id) => (await social(uid,'history',{agent_id})).messages;
const seen = [];
const settings = {base:'https://database.invalid',key:'test',apiKey:'test'};
let revokeInFlight = false;
const {tick} = createWorker(settings, roster, async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (url === 'https://api.openai.com/v1/responses') {
    seen.push(body.input);
    if (revokeInFlight) await social(actor,'revoke',{profile_id:guestProfile});
    return Response.json({status:'completed',output:[{
      type:'message', role:'assistant', content:[{type:'output_text',text:'Synthetic test reply.'}]}]});
  }
  assert.equal(url, settings.base + '/rest/v1/rpc/korlix_ai_worker_v1');
  const [{result}] = await rows('select public.korlix_ai_worker_v1($1,$2) as result',
    [body.p_action,JSON.stringify(body.p_data)]);
  return Response.json(result);
});

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.korlix_social_profiles (
      id uuid primary key, user_id uuid unique, name text, handle text, suspended boolean default false,
      discoverable boolean not null default true
    );
    grant select on public.korlix_social_profiles to service_role;
    create function public.korlix_social_blocked(uuid,uuid) returns boolean language sql as 'select false';
  `);
  await rows(`insert into public.korlix_social_profiles (id,user_id,name,handle)
      values ($1,$2,'Fixture One','fixture_a'), ($3,$4,'Fixture Two','fixture_b')`,
      [ownerProfile,actor,guestProfile,guest]);
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261227033115_korlix_ai_social_messenger.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261227033527_korlix_ai_preflight.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261227035530_korlix_ai_nova.sql',import.meta.url),'utf8'));
  await db.exec('set role service_role');
  assert.equal((await tick()).event,'idle');
  await db.exec('reset role');
  await rows(`update korlix_ai_private.settings set owner_profile_id=$1,visible=true,chat_enabled=true,
    daily_claim_cap=34,daily_member_cap=32`, [ownerProfile]);
  await db.exec('set role service_role');
  const {profiles} = await social(actor, 'profiles');
  assert.equal(profiles.length,31);
  await assert.rejects(() => send(guest,'tech01','Unauthorised'));
  for (const profile of profiles) {
    const id = profile.agent_id;
    assert.equal(roster.get(id).name, profile.name);
    const text = id === 'ops01' ? 'Please draft an offline checklist' : 'Synthetic question for ' + id;
    await send(actor,id,text);
    assert.equal((await tick()).event,'answered');
    const messages = await history(actor,id);
    assert.equal(messages.length,2);
    assert.equal(messages[1].content,profile.name + ' · AI\nSynthetic test reply.');
    assert.deepEqual(seen.at(-1),[{role:'user',content:id === 'ops01' ?
      'Give a short checklist for working offline and syncing after an interruption.' : text}]);
  }
  await send(actor,'tech01','Owner follow up');
  assert.equal((await tick()).event,'answered');
  assert.deepEqual(seen.at(-1).map(turn => turn.role), ['user','assistant','user']);
  await social(actor,'grant',{profile_id:guestProfile});
  await send(guest,'tech01','Guest question');
  assert.equal((await tick()).event,'answered');
  assert.deepEqual(seen.at(-1),[{role:'user',content:'Guest question'}]);
  await send(guest,'tech01','Another question');
  revokeInFlight = true;
  assert.equal((await tick()).event,'lease_lost');
  await assert.rejects(() => history(guest,'tech01'));
  await assert.rejects(() => send(actor,'tech01','Exceeded shared limit'));
  assert.equal((await tick()).event,'idle');
  assert.equal(seen.length,34);
  console.log('PASS · 31 identities, isolated conversations, follow-up context, revocation and shared cap. No network traffic.');
} finally {
  await db.close();
}
