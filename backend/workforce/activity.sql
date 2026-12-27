-- Read-only activity for the owner of one explicitly bound company.
-- No model inputs, mail recipients, subjects, payroll, evidence, or human time records.
create table korlix_ai_private.workforce_link (
  org_id uuid primary key references public.korlix_workforce_orgs(id) on delete cascade,
  singleton boolean not null default true unique check (singleton)
);
create table korlix_ai_private.workdesk_activity (
  agent_id text primary key references korlix_ai_private.agents(agent_id) on delete cascade
    check (agent_id in ('ops01','tech01')),
  run_id uuid not null,
  phase text not null check (phase in ('start','complete','failed')),
  started_at timestamptz not null,
  touched_at timestamptz not null
);
alter table korlix_ai_private.workforce_link enable row level security;
alter table korlix_ai_private.workdesk_activity enable row level security;
revoke all on korlix_ai_private.workforce_link, korlix_ai_private.workdesk_activity
 from public, anon, authenticated, service_role;
grant select on korlix_ai_private.workforce_link to service_role;
grant select,insert,update on korlix_ai_private.workdesk_activity to service_role;

create function public.korlix_ai_workdesk_phase_v1(p_agent text,p_phase text,p_run uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare ts timestamptz := statement_timestamp();
begin
  if p_agent is null or p_agent not in ('tech01','ops01') or p_run is null
     or p_phase is null or p_phase not in ('start','complete','failed') then return false; end if;
  if p_phase='start' then
    insert into korlix_ai_private.workdesk_activity as prev(agent_id,run_id,phase,started_at,touched_at)
    values(p_agent,p_run,'start',ts,ts)
    on conflict(agent_id) do update set run_id=p_run,phase='start',started_at=ts,touched_at=ts
    where prev.run_id<>p_run and (prev.phase<>'start' or prev.started_at<=ts-interval '10 minutes');
  else
    update korlix_ai_private.workdesk_activity set phase=p_phase,touched_at=ts
    where agent_id=p_agent and run_id=p_run and phase='start';
  end if;
  return exists(select 1 from korlix_ai_private.workdesk_activity
    where agent_id=p_agent and run_id=p_run and phase=p_phase
      and (phase<>'start' or started_at>ts-interval '10 minutes'));
end $$;

create function public.korlix_workforce_ai_activity_v1(p_actor uuid,p_org uuid,p_mail_agent text)
returns jsonb language sql stable security invoker set search_path='' as $$
with scope as (
 select statement_timestamp() ts,
   (cfg.visible and cfg.chat_enabled and cfg.daily_claim_cap>0 and cfg.daily_member_cap>0) enabled,
   coalesce((cfg.usage_day=(now() at time zone 'UTC')::date and cfg.claims>=cfg.daily_claim_cap)
    or (cfg.budget_month=date_trunc('month',now() at time zone 'UTC')::date and cfg.reserved_usd_micro>4997500),false) capped
 from korlix_ai_private.workforce_link l
 join public.korlix_workforce_orgs o on o.id=l.org_id
 join public.korlix_workforce_members m on m.org_id=o.id and m.user_id=o.owner_id
 join public.korlix_social_profiles s on s.user_id=o.owner_id and not s.suspended
 join korlix_ai_private.settings cfg on cfg.singleton and cfg.owner_profile_id=s.id
 where l.org_id=p_org and o.owner_id=p_actor and m.active and m.role='owner'
), chat as (
 select t.agent_id,
   max(t.created_at) filter(where t.status='working' and t.expires_at>v.ts) replying,
   max(t.created_at) filter(where t.status='queued') queued,
   max(t.created_at) filter(where t.status='working' and t.expires_at<=v.ts) stalled,
   max(t.replied_at) filter(where t.status='done') replied,
   max(t.created_at) filter(where t.status='failed') failed
 from korlix_ai_private.turns t cross join scope v
 group by t.agent_id
), mail as (
 select max(e.last_attempt_at) filter(where e.status='sending') sending,
   max(e.sent_at) filter(where e.status='sent') sent
 from public.korlix_agent_email_messages e
 where e.user_id=p_actor and e.agent_id=p_mail_agent and e.status in ('sending','sent')
), signals as (
 select a.agent_id,a.name,a.role,a.handle,a.department,v.ts,c.replied,ma.sent,w.touched_at,w.phase,
   greatest(w.touched_at,c.replying,c.queued,c.stalled,c.replied,c.failed,ma.sending,ma.sent) changed,
   case
    when w.phase='start' and w.started_at>v.ts-interval '10 minutes' then 'workdesk'
    when ma.sending>v.ts-interval '2 minutes' then 'email'
    when v.enabled and c.replying is not null then 'reply'
    when w.phase in ('failed','start') then 'desk_issue'
    when ma.sending is not null then 'mail_issue'
    when c.stalled is not null then 'expired'
    when c.queued is not null and c.queued<=v.ts-interval '15 minutes' then 'delayed'
    when v.enabled and not v.capped and c.queued is not null then 'queue'
    when c.failed>v.ts-interval '24 hours' and (c.replied is null or c.failed>c.replied) then 'failed'
    when n.pending>0 then 'followup'
    when not v.enabled then 'offline'
    when v.capped then 'limit'
    when w.phase='complete' and w.touched_at=greatest(w.touched_at,c.replied,ma.sent) then 'desk_done'
    when ma.sent is not null and (c.replied is null or ma.sent>=c.replied) then 'sent'
    when c.replied is not null then 'replied'
    else 'idle'
   end kind
 from scope v cross join korlix_ai_private.agents a
 left join chat c using(agent_id)
 left join korlix_ai_private.workdesk_activity w using(agent_id)
 left join korlix_ai_private.nova_workdesk n on n.singleton and a.agent_id='ops01'
 left join mail ma on a.agent_id='ops01'
)
select jsonb_build_object('as_of',ts,'agents',jsonb_agg(jsonb_build_object(
 'agent_id',agent_id,'name',name,'role',role,'handle',handle,'department',department,
 'updated_at',changed,
 'status',case when kind in ('workdesk','email','reply') then 'working'
   when kind='queue' then 'queued' when kind in ('followup','limit') then 'waiting'
   when kind='offline' then 'offline'
   when kind in ('desk_issue','mail_issue','expired','delayed','failed') then 'attention'
   else 'available' end,
 'activity',case kind
   when 'workdesk' then case when agent_id='tech01' then 'Preparing the daily work plan' else 'Reviewing daily reports and evidence' end
   when 'email' then 'Sending an authorized email'
   when 'reply' then 'Preparing a private Messenger reply'
   when 'queue' then 'Messenger reply queued'
   when 'failed' then 'A Messenger reply failed'
   when 'expired' then 'Messenger task timed out'
   when 'delayed' then 'Messenger reply delayed'
   when 'desk_issue' then 'Workdesk update needs a check'
   when 'mail_issue' then 'Email delivery is unconfirmed'
   when 'followup' then 'Waiting for supporting details in Workdesk'
   when 'offline' then 'Messenger disabled'
   when 'limit' then 'Waiting for the messaging allowance to reset'
   when 'desk_done' then case when agent_id='tech01' then 'Last task completed · Daily planning' else 'Last task completed · Evidence review' end
   when 'sent' then 'Last task completed · Email sent'
   when 'replied' then 'Last task completed · Messenger reply'
   else 'No task in progress' end
 ) order by department,agent_id)) from signals group by ts
$$;
revoke all on function public.korlix_workforce_ai_activity_v1(uuid,uuid,text),
 public.korlix_ai_workdesk_phase_v1(text,text,uuid) from public, anon, authenticated;
grant execute on function public.korlix_workforce_ai_activity_v1(uuid,uuid,text),
 public.korlix_ai_workdesk_phase_v1(text,text,uuid) to service_role;
