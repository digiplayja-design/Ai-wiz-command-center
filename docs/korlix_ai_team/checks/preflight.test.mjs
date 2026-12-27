// Offline only. No network, production project, secrets or customer records.
import { PGlite } from '@electric-sql/pglite'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'

test('one metered deployment probe, no human conversations', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.korlix_social_profiles(
      id uuid primary key, user_id uuid unique not null,
      name text not null,handle text not null,suspended boolean not null default false,
      discoverable boolean not null default true
    );
    create table public.korlix_social_blocks(blocker uuid, blocked uuid);
    grant select on public.korlix_social_blocks to service_role;
    create function public.korlix_social_blocked(a uuid,b uuid) returns boolean language sql as $$
      select exists(select 1 from public.korlix_social_blocks
        where (blocker=a and blocked=b) or (blocker=b and blocked=a))
    $$;
    grant select on public.korlix_social_profiles to service_role;
  `)
  const sql = await readFile(new URL('../../../supabase/migrations/20261227033115_korlix_ai_social_messenger.sql', import.meta.url),'utf8')
  await db.exec(sql)
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261227033527_korlix_ai_preflight.sql',import.meta.url),'utf8'))
  await db.exec("insert into public.korlix_social_profiles(id,user_id,name,handle) values(gen_random_uuid(),gen_random_uuid(),'Owner','owner');update korlix_ai_private.settings set visible=true, owner_profile_id=(select id from public.korlix_social_profiles), daily_claim_cap=60")
  const check=async action=>(await db.query('select public.korlix_ai_preflight_v1($1) result',[action])).rows[0].result
  await db.exec('set role authenticated')
  await assert.rejects(check('reserve'),{code:'42501'})
  await db.exec('set role service_role')
  assert.equal(await check('reserve'),false)
  await db.exec("reset role; update korlix_ai_private.settings set readiness='armed'; set role service_role")
  assert.equal(await check('reserve'),true)
  assert.equal(await check('reserve'),false)
  assert.equal(await check('ok'),true)
  assert.equal(await check('reserve'),false)
  assert.deepEqual((await db.query('select readiness,claims,reserved_usd_micro from korlix_ai_private.settings')).rows[0],{readiness:'ok',claims:1,reserved_usd_micro:2500})
})
