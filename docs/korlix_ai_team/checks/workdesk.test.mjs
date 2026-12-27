import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('one private binding, stale writes, replay, independent approval, no model or budget interaction',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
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
  `);
  for (const migration of ['20261227033115_korlix_ai_social_messenger','20261227033527_korlix_ai_preflight',
      '20261227035530_korlix_ai_nova','20261227040000_korlix_ai_workdesk']) {
    await db.exec(await readFile(new URL('../../../supabase/migrations/'+migration+'.sql',import.meta.url),'utf8'));
  }
  const [owner,recipient,other,follower] = await Promise.all(['owner','member','other','follower'].map(async name=>{
    const profile=randomUUID(),user=randomUUID();
    await db.query('insert into public.korlix_social_profiles values($1,$2,$3,$3)',[profile,user,name]);
    return {profile,user};
  }));
  const query=async (sql,params=[]) => (await db.query(sql,params)).rows[0]?.result;
  const admin=async (sql,params=[])=>{
    await db.exec('reset role');
    try { await db.query(sql,params); } finally { await db.exec('set role service_role'); }
  };
  const denied={code:'42501'};
  const notice=actor=>query('select public.korlix_ai_workdesk_notice_v1($1) result',[actor.user]);
  const sync=(v,n)=>query('select public.korlix_ai_workdesk_sync_v1($1,$2) result',[v,n]);
  const social=(actor,action,data={})=>query('select public.korlix_ai_social_v1($1,$2,$3) result',[actor.user,action,JSON.stringify(data)]);
  for(const role of ['anon','authenticated']) {
    await db.exec('set role '+role);
    await assert.rejects(sync(1,8),denied);
    await assert.rejects(notice(recipient),denied);
    await assert.rejects(db.query('select * from korlix_ai_private.nova_workdesk'),denied);
  }
  await db.exec('set role service_role');
  assert.equal(await sync(0,4),null);
  await assert.rejects(db.query('insert into korlix_ai_private.nova_workdesk(profile_id) values($1)',[recipient.profile]),denied);
  await admin('insert into korlix_ai_private.nova_workdesk(profile_id) values($1)',[recipient.profile]);
  await assert.rejects(admin('insert into korlix_ai_private.nova_workdesk(profile_id) values($1)',[other.profile]),{code:'23505'});
  await assert.rejects(db.query('update korlix_ai_private.nova_workdesk set profile_id=$1',[other.profile]),denied);
  await assert.rejects(sync(-1,1),{code:'22023'});
  await assert.rejects(sync(1,-1),{code:'22023'});
  await assert.rejects(sync('9007199254740992',1),{code:'22023'});
  assert.deepEqual(await sync(0,4),{ok:true,version:0,pending:4});
  assert.deepEqual(await sync(3,8),{ok:true,version:3,pending:8});
  for (const [v,n] of [[3,8],[3,12],[1,0]]) assert.deepEqual(await sync(v,n),{ok:true,version:3,pending:8});
  assert.equal(await notice(recipient),null);
  await admin('update korlix_ai_private.settings set visible=true,chat_enabled=true,owner_profile_id=$1,daily_claim_cap=60,daily_member_cap=20',[owner.profile]);
  await social(recipient,'follow',{agent_id:'ops01'});
  await social(follower,'follow',{agent_id:'ops01'});
  assert.equal(await notice(recipient),null);
  await social(owner,'grant',{profile_id:other.profile});
  await social(owner,'grant',{profile_id:recipient.profile});
  assert.deepEqual(await notice(recipient),{pending:8});
  for(const actor of [other,owner,follower,{user:recipient.profile},{user:randomUUID()}])assert.equal(await notice(actor),null);
  assert.deepEqual((await social(recipient,'history',{agent_id:'ops01'})).messages,[]);
  assert.equal(await query("select public.korlix_ai_worker_v1('claim','{}') result"),null);
  assert.equal(await query('select reserved_usd_micro result from korlix_ai_private.settings'),0);
  await admin('update public.korlix_social_profiles set suspended=true where id=$1',[recipient.profile]);
  assert.equal(await notice(recipient),null);
  await admin('update public.korlix_social_profiles set suspended=false where id=$1',[recipient.profile]);
  await admin('insert into public.korlix_social_blocks values($1,$2)',[owner.profile,recipient.profile]);
  assert.equal(await notice(recipient),null);
  await admin('delete from public.korlix_social_blocks');
  await social(owner,'revoke',{profile_id:recipient.profile});
  assert.equal(await notice(recipient),null);
  await social(owner,'grant',{profile_id:recipient.profile});
  await admin('update korlix_ai_private.settings set chat_enabled=false');
  assert.equal(await notice(recipient),null);
  await admin('update korlix_ai_private.settings set chat_enabled=true');
  assert.deepEqual(await sync(4,0),{ok:true,version:4,pending:0});
  assert.deepEqual(await sync(3,8),{ok:true,version:4,pending:0});
  assert.deepEqual(await notice(recipient),{pending:0});
  await admin('delete from public.korlix_social_profiles where id=$1',[recipient.profile]);
  assert.equal(await sync(5,1),null);
});
