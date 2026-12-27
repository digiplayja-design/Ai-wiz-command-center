// Offline only. No network, production project, secrets or customer records.
import { PGlite } from '@electric-sql/pglite'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'

test('private Social directory, owner grants, scoped delivery, budgets and retries', async t => {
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
  const priorSettings = (await db.query('select * from korlix_ai_private.settings')).rows
  const priorProfiles = (await db.query('select * from korlix_ai_private.agents order by agent_id')).rows
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261227035530_korlix_ai_nova.sql',import.meta.url),'utf8'))
  assert.deepEqual((await db.query('select * from korlix_ai_private.settings')).rows,priorSettings)
  assert.deepEqual((await db.query("select * from korlix_ai_private.agents where agent_id <> 'ops01' order by agent_id")).rows,priorProfiles)
  await assert.rejects(db.query("update korlix_ai_private.agents set agent_id='ops02' where agent_id='ops01'"),{code:'23514'})
  const [owner,employee,other] = await Promise.all(['owner','employee','observer'].map(async name => {
    const profile = randomUUID(), user = randomUUID()
    await db.query('insert into public.korlix_social_profiles values($1,$2,$3,$3)', [profile,user,name])
    return {profile,user}
  }))
  const query = async (q,args=[]) => (await db.query(q,args)).rows[0]?.result
  const social = (actor,action,data={}) => query('select public.korlix_ai_social_v1($1,$2,$3) result',[actor.user,action,JSON.stringify(data)])
  const worker = (action,data={}) => query('select public.korlix_ai_worker_v1($1,$2) result',[action,JSON.stringify(data)])
  const admin = async (q,args=[]) => {
    await db.exec('reset role')
    await db.query(q,args)
    await db.exec('set role service_role')
  }
  const grant = (who=employee) => social(owner,'grant',{profile_id:who.profile})
  const agent = {agent_id:'tech01'}
  const turn = (content='help', agent_id='tech01') => ({agent_id,content,request_id:randomUUID()})
  const denied = {code:'42501'}
  for (const role of ['anon','authenticated']) {
    await db.exec('set role '+role)
    await assert.rejects(social(owner,'profiles'),denied)
    await assert.rejects(worker('claim'),denied)
    await assert.rejects(db.query('select * from korlix_ai_private.turns'),denied)
  }
  await db.exec('set role service_role')
  await assert.rejects(social(owner,'profiles'),denied)
  await assert.rejects(db.query('update korlix_ai_private.settings set visible=true'),denied)
  assert.equal(await worker('claim'),null)
  await admin('update korlix_ai_private.settings set visible=true,owner_profile_id=$1',[owner.profile])
  const all = await social(other,'profiles')
  assert.equal(all.profiles.length,31)
  assert.equal(new Set(all.profiles.map(x=>x.handle)).size,31)
  assert(all.profiles.every(x=>x.is_ai && x.label==='KORLIX AI' && x.avatar_path==='avatars/'+x.agent_id+'.webp'))
  const nova = all.profiles.find(x=>x.agent_id==='ops01')
  assert.equal(nova.handle,'nova_ai')
  assert.equal(nova.department,'Operations')
  assert.equal(nova.role,'AI Workforce Supervisor')
  assert.equal(all.can_message,false)
  assert.equal(all.is_owner,false)
  await assert.rejects(social({user:randomUUID()},'profiles'),denied)
  assert.equal((await social(owner,'profiles')).is_owner,true)
  assert.equal((await social(owner,'profiles')).can_message,false)
  await assert.rejects(social(owner,'send',turn()),denied)
  await admin('update korlix_ai_private.settings set chat_enabled=true,daily_claim_cap=3,daily_member_cap=2')
  for(const action of ['grant','revoke','approvals','resolve']) {
    await assert.rejects(social(other,action,{profile_id:other.profile,p_actor:owner.user}),denied)
  }
  for(const action of ['follow','follow','unfollow','follow']) {
    assert.equal((await social(other,action,agent)).following,action==='follow')
  }
  const profile = (await social(other,'profiles')).profiles.find(x=>x.agent_id===agent.agent_id)
  assert.equal(profile.following,true)
  assert.equal((await social(employee,'profiles')).profiles.filter(x=>x.following).length,0)
  await assert.rejects(social(other,'send',{...turn(),user_id:owner.user,profile_id:owner.profile}),denied)
  await assert.rejects(social(other,'history',agent),denied)
  const resolve = handle => social(owner,'resolve',{handle})
  assert.deepEqual(await resolve('@EMPLOYEE'),{profile_id:employee.profile,handle:'employee',name:'employee'})
  for(const invalid of ['emp','employee%','@','',null]) {
    await assert.rejects(resolve(invalid),{code:'22023'})
  }
  await admin('update public.korlix_social_profiles set discoverable=false where id=$1',[other.profile])
  await assert.rejects(resolve('observer'),{code:'22023'})
  await assert.rejects(grant(other),{code:'22023'})
  await admin('update public.korlix_social_profiles set discoverable=true where id=$1',[other.profile])
  await admin('insert into public.korlix_social_blocks values ($1,$2)',[other.profile,owner.profile])
  await assert.rejects(resolve('observer'),{code:'22023'})
  await assert.rejects(grant(other),{code:'22023'})
  assert.equal((await grant()).approved,true)
  await admin('update public.korlix_social_profiles set discoverable=false where id=$1',[employee.profile])
  assert.equal((await resolve('employee')).profile_id,employee.profile)
  await admin('update public.korlix_social_profiles set discoverable=true where id=$1',[employee.profile])
  assert.equal((await social(owner,'approvals')).approvals.length,1)
  assert.equal((await social(employee,'profiles')).can_message,true)
  for (const invalid of ['','   ','\n',null,{},'x'.repeat(2001)]) {
    await assert.rejects(social(employee,'send',turn(invalid)),{code:'22023'})
  }
  const first = turn('customer question')
  const pending = await social(employee,'send',first)
  assert.equal(pending.status,'queued')
  assert.deepEqual(await social(employee,'send',first),pending)
  await assert.rejects(social(employee,'send',{...first,content:'changed'}),{code:'22023'})
  await assert.rejects(social(employee,'send',turn()),{code:'P0001'})
  const job = await worker('claim')
  assert.equal(job.job_id,pending.id)
  assert.deepEqual(Object.keys(job).sort(),['agent_id','job_id','lease_token','messages'])
  assert.deepEqual(job.messages,[{role:'user',content:first.content}])
  assert.equal(await worker('claim'),null)
  const answer = {job_id:job.job_id,lease_token:job.lease_token,content:'AI reply'}
  assert.equal((await worker('complete',{...answer,lease_token:randomUUID()})).ok,false)
  assert.equal((await worker('complete',answer)).ok,true)
  assert.equal((await worker('complete',answer)).ok,false)
  assert.deepEqual((await social(employee,'history',agent)).messages.map(x=>x.content),[first.content,answer.content])
  assert.deepEqual((await social(owner,'history',agent)).messages,[])
  await social(employee,'send',turn('follow up'))
  const second = await worker('claim')
  assert.deepEqual(second.messages.map(m=>m.content),[first.content,answer.content,'follow up'])
  await social(owner,'revoke',{profile_id:employee.profile})
  assert.equal((await worker('complete',{...second,content:'late reply'})).ok,false)
  await assert.rejects(social(employee,'history',agent),denied)
  await grant()
  await assert.rejects(social(employee,'send',turn('cap','mkt01')),{code:'P0001'})
  await social(owner,'send',turn('owner'))
  const third = await worker('claim')
  assert.deepEqual(third.messages,[{role:'user',content:'owner'}])
  await assert.rejects(social(owner,'send',turn('cap','mkt02')),{code:'P0001'})
  await admin('update public.korlix_social_profiles set suspended=true where id=$1',[owner.profile])
  assert.equal((await worker('complete',{...third,content:'late reply'})).ok,false)
  await assert.rejects(social(owner,'profiles'),denied)
  await admin('update public.korlix_social_profiles set suspended=false')
  await admin("update korlix_ai_private.settings set usage_day=current_date-2,daily_member_cap=4")
  await social(owner,'send',turn('retry','rev01'))
  const retry = await worker('claim')
  assert.equal((await worker('fail',{...retry,retryable:true})).ok,true)
  assert.equal(await worker('claim'),null)
  await admin("update korlix_ai_private.turns set available_at=now()-interval '1 minute' where status='queued'")
  const next = await worker('claim')
  assert.notEqual(next.lease_token,retry.lease_token)
  await admin("update korlix_ai_private.turns set expires_at=now()-interval '1 minute' where status='working'")
  const final = await worker('claim')
  assert.notEqual(final.lease_token,next.lease_token)
  assert.equal((await worker('complete',{...next,content:'stale'})).ok,false)
  assert.equal((await worker('fail',{...final,retryable:true})).ok,true)
  assert.equal((await social(owner,'history',{agent_id:'rev01'})).messages.at(-1).status,'failed')
  assert.equal(await query('select claims result from korlix_ai_private.settings'),3)
  assert.ok((await query('select reserved_usd_micro result from korlix_ai_private.settings'))>=7500)
  await admin('update korlix_ai_private.settings set daily_claim_cap=60,daily_member_cap=60,reserved_usd_micro=5000000')
  await assert.rejects(() => social(owner,'send',turn('over budget','rev02')))
  assert.equal(await worker('claim'),null)
  await admin("update korlix_ai_private.settings set budget_month=current_date-interval '2 months'")
  await social(owner,'send',turn('new month','rev02'))
  assert.ok(await worker('claim'))
  assert.equal(await query('select reserved_usd_micro result from korlix_ai_private.settings'),2500)
  await admin('delete from public.korlix_social_profiles where id=$1',[employee.profile])
  assert.equal((await social(owner,'approvals')).approvals.length,0)
  assert.equal(await query('select count(*)::int result from korlix_ai_private.turns where profile_id=$1',[employee.profile]),0)
})
