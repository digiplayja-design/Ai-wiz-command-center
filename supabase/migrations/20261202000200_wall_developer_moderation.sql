begin;

-- Keep a moderation grant independent of subscription and usage allowances.
alter table public.korlix_developer_access add column wall_moderation boolean not null default false;
update public.korlix_developer_access d set wall_moderation=true
from auth.users u where u.id=d.user_id and d.enabled and u.email_confirmed_at is not null
  and lower(u.email)='support@korlixdeveloper.com';

create table public.korlix_social_wall_removals (
  kind text not null check(kind in ('post','reply')),
  target_id uuid not null,
  actor_id uuid not null,
  removed_at timestamptz not null default now(),
  primary key (kind,target_id)
);
alter table public.korlix_social_wall_removals enable row level security;
revoke all on public.korlix_social_wall_removals from public,anon,authenticated;
grant select,insert on public.korlix_social_wall_removals to service_role;

create function public.korlix_social_wall_staff_v1(p_actor uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  permitted boolean;
  result jsonb;
  target uuid;
  wall uuid;
  kind text;
begin
  select exists(select 1 from public.korlix_developer_access d
    join public.user_profiles a on a.id=d.user_id
    join public.korlix_social_profiles s on s.user_id=d.user_id
    where d.user_id=p_actor and d.enabled and d.wall_moderation and a.is_disabled is not true and not s.suspended) into permitted;
  if p_action='topic' then
    result:=public.korlix_social_v1(p_actor,'topic',p_data);
    return jsonb_set(result,'{topic,can_moderate_wall}',to_jsonb(permitted and result->'topic'->>'surface'='wall'));
  end if;
  if p_action<>'remove_wall_content' or not permitted then raise exception 'Wall moderation requires developer access.' using errcode='42501'; end if;
  kind:=p_data->>'kind';
  if (p_data->'confirmed') is distinct from 'true'::jsonb or kind is null or kind not in ('post','reply') then raise exception 'Confirm which wall item to remove.'; end if;
  target:=(p_data->>'id')::uuid;
  if kind='post' then
    select t.id into wall from public.korlix_social_topics t where t.id=target and t.surface='wall' for update;
  else
    select t.id into wall from public.korlix_social_topics t join public.korlix_social_replies r on r.topic_id=t.id
      where r.id=target and t.surface='wall' for update of t,r;
  end if;
  if wall is null then raise exception 'Wall item not found.' using errcode='P0002'; end if;
  if kind='post' then
    update public.korlix_social_topics set deleted=true,body='',title='Removed wall post',updated_at=now() where id=target and not deleted;
  else
    update public.korlix_social_replies set deleted=true,body='',updated_at=now() where id=target and not deleted;
  end if;
  if found then
    insert into public.korlix_social_wall_removals(kind,target_id,actor_id) values(kind,target,p_actor) on conflict do nothing;
  end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.korlix_social_wall_staff_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_social_wall_staff_v1(uuid,text,jsonb) to service_role;
commit;
