-- A private count, separate from agents, messages and model inputs. Starts unbound.
-- Bind a single verified Social profile privately as the database administrator.
begin;
set local lock_timeout = '5s';
create table korlix_ai_private.nova_workdesk (
  singleton boolean primary key default true check (singleton),
  profile_id uuid not null references public.korlix_social_profiles(id) on delete cascade,
  version bigint not null default -1 check (version between -1 and 9007199254740991),
  pending bigint not null default 0 check (pending between 0 and 9007199254740991),
  check (version >= 0 or pending = 0)
);
alter table korlix_ai_private.nova_workdesk enable row level security;
revoke all on korlix_ai_private.nova_workdesk from public,anon,authenticated,service_role;
grant select on korlix_ai_private.nova_workdesk to service_role;
grant update (version,pending) on korlix_ai_private.nova_workdesk to service_role;

-- Called only by the separately authenticated Workdesk endpoint. The sender
-- cannot choose a recipient or include text. Equal versions are idempotent.
create function public.korlix_ai_workdesk_sync_v1(p_version bigint,p_pending bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  state korlix_ai_private.nova_workdesk;
begin
  if p_version is null or p_pending is null or
     p_version not between 0 and 9007199254740991 or p_pending not between 0 and 9007199254740991 then
    raise exception 'Invalid count or version' using errcode='22023';
  end if;
  select * into state from korlix_ai_private.nova_workdesk where singleton for update;
  if not found then return null; end if;
  if state.version < p_version then
    update korlix_ai_private.nova_workdesk set version=p_version,pending=p_pending
      where singleton returning * into state;
  end if;
  return jsonb_build_object('ok',true,'version',state.version,'pending',state.pending);
end $$;

-- The trusted backend supplies only the verified Auth subject. The profile
-- binding is independent of display names, handles and the follower list.
create function public.korlix_ai_workdesk_notice_v1(p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('pending',w.pending)
  from korlix_ai_private.nova_workdesk w
  join public.korlix_social_profiles s on s.id=w.profile_id
  cross join korlix_ai_private.settings cfg
  where w.singleton and s.user_id=p_actor and not s.suspended
    and cfg.singleton and cfg.visible and cfg.chat_enabled
    and cfg.daily_claim_cap>0 and cfg.daily_member_cap>0
    and cfg.owner_profile_id is not null and cfg.owner_profile_id<>s.id
    and korlix_ai_private.approved(s.id,cfg.owner_profile_id)
    and not public.korlix_social_blocked(s.id,cfg.owner_profile_id)
    and exists (select 1 from korlix_ai_private.agents where agent_id='ops01')
$$;
revoke all on function public.korlix_ai_workdesk_sync_v1(bigint,bigint) from public,anon,authenticated;
revoke all on function public.korlix_ai_workdesk_notice_v1(uuid) from public,anon,authenticated;
grant execute on function public.korlix_ai_workdesk_sync_v1(bigint,bigint) to service_role;
grant execute on function public.korlix_ai_workdesk_notice_v1(uuid) to service_role;
commit;
