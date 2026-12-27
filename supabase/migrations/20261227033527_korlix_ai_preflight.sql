-- One administrator-armed test message per rollout. No human DM or employee data.
begin;
alter table korlix_ai_private.settings
  add column readiness text not null default 'disabled'
  check (readiness in ('disabled','armed','testing','ok','failed')),
  add column tested_at timestamptz;
grant update (readiness,tested_at) on korlix_ai_private.settings to service_role;
create function public.korlix_ai_preflight_v1(p_action text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  cfg korlix_ai_private.settings;
  today date;
  this_month date;
begin
  select * into cfg from korlix_ai_private.settings where singleton for update;
  today:=(clock_timestamp() at time zone 'UTC')::date;
  this_month:=date_trunc('month',today::timestamp)::date;
  if p_action='reserve' and cfg.readiness='armed' and cfg.visible and not cfg.chat_enabled and
    cfg.owner_profile_id is not null and cfg.daily_claim_cap>0 and
    (cfg.usage_day is distinct from today or cfg.claims<cfg.daily_claim_cap) and
    (cfg.budget_month is distinct from this_month or cfg.reserved_usd_micro<=4997500)
  then
    update korlix_ai_private.settings set readiness='testing',tested_at=clock_timestamp(),
      usage_day=today,claims=case when usage_day=today then claims+1 else 1 end,
      budget_month=this_month,reserved_usd_micro=case when budget_month=this_month then reserved_usd_micro+2500 else 2500 end
    where singleton;
    return true;
  elsif p_action in ('ok','failed') and cfg.readiness='testing' then
    update korlix_ai_private.settings set readiness=p_action,tested_at=clock_timestamp() where singleton;
    return true;
  end if;
  return false;
end $$;
revoke all on function public.korlix_ai_preflight_v1(text) from public,anon,authenticated;
grant execute on function public.korlix_ai_preflight_v1(text) to service_role;
commit;
