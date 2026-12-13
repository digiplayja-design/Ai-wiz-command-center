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
  search_text text;
  before_time timestamptz;
  before_kind text;
  before_id uuid;
begin
  select exists(select 1 from public.korlix_developer_access d
    join public.user_profiles a on a.id=d.user_id
    join public.korlix_social_profiles s on s.user_id=d.user_id
    where d.user_id=p_actor and d.enabled and d.wall_moderation and a.is_disabled is not true and not s.suspended) into permitted;
  if p_action='bootstrap' then
    return public.korlix_social_v1(p_actor,'bootstrap',p_data)
      || jsonb_build_object('can_moderate_wall',permitted);
  elsif p_action='topic' then
    result:=public.korlix_social_v1(p_actor,'topic',p_data);
    return jsonb_set(result,'{topic,can_moderate_wall}',to_jsonb(permitted and result->'topic'->>'surface'='wall'));
  end if;
  if not permitted then raise exception 'Wall moderation requires developer access.' using errcode='42501'; end if;
  if p_action='wall_review' then
    search_text:=lower(trim(coalesce(p_data->>'query','')));
    if length(search_text)>120 then raise exception 'Search with 120 characters or fewer.'; end if;
    before_time:=(p_data->>'before_time')::timestamptz;
    before_kind:=p_data->>'before_kind';
    before_id:=(p_data->>'before_id')::uuid;
    if num_nonnulls(before_time,before_kind,before_id) not in (0,3) or before_kind not in ('post','reply') then
      raise exception 'Refresh the wall review to load more items.';
    end if;
    -- Review wall content even if its author blocked the developer. Return only the
    -- fields needed for a removal, without granting access to profiles or private chats.
    with content as (
      select t.id,'post'::text as kind,t.created_at,t.title,t.body,p.handle as author,p.handle as wall_owner
      from public.korlix_social_topics t join public.korlix_social_profiles p on p.id=t.author
      where t.surface='wall' and not t.deleted
      union all
      select r.id,'reply',r.created_at,t.title,r.body,a.handle,w.handle
      from public.korlix_social_replies r join public.korlix_social_topics t on t.id=r.topic_id
      join public.korlix_social_profiles a on a.id=r.author join public.korlix_social_profiles w on w.id=t.author
      where t.surface='wall' and not t.deleted and not r.deleted
    ), page as (
      select c.* from content c
      where (before_time is null or (c.created_at,c.kind,c.id)<(before_time,before_kind,before_id))
        and (search_text='' or strpos(lower(concat_ws(' ',c.title,c.body,'@'||c.author,'@'||c.wall_owner)),search_text)>0)
      order by c.created_at desc,c.kind desc,c.id desc limit 41
    )
    select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at desc,p.kind desc,p.id desc),'[]'::jsonb) into result from page p;
    return jsonb_build_object('items',result);
  end if;
  if p_action<>'remove_wall_content' then raise exception 'Unknown wall action.'; end if;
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
