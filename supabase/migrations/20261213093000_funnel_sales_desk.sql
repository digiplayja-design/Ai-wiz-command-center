-- Keep the existing inbox as the authoritative stage and version for each inquiry.
create table public.korlix_funnel_deals (
 lead_id uuid primary key references public.korlix_funnel_leads(id) on delete cascade,
 amount_cents bigint check(amount_cents between 0 and 99999999999),
 milestone text not null default '' check(milestone in ('','conversation','discovery','demo','proposal','pilot','recurring','renewal')),
 next_step text not null default '' check(length(next_step)<=260),
 due_at timestamptz, reason text not null default '' check(length(reason)<=250),
 booking_id uuid references public.korlix_schedule_bookings(id) on delete set null,
 task_id uuid references public.korlix_workforce_tasks(id) on delete set null
);
create unique index korlix_deal_booking on public.korlix_funnel_deals(booking_id) where booking_id is not null;
create index korlix_deal_task on public.korlix_funnel_deals(task_id);
create table public.korlix_funnel_deal_events(
 lead_id uuid not null references public.korlix_funnel_leads(id) on delete cascade,
 revision integer not null, stage text not null, kind text not null, amount_cents bigint,
 recorded_at timestamptz not null default now(), primary key (lead_id,revision)
);
create table public.korlix_funnel_experiments(
 id uuid primary key default gen_random_uuid(), funnel_id uuid not null references public.korlix_funnels(id) on delete cascade,
 published_version integer not null, original jsonb not null, variant jsonb not null,
 views_a bigint not null default 0,views_b bigint not null default 0,
 started_at timestamptz not null default now(), ended_at timestamptz, reason text
);
create unique index korlix_funnel_current_experiment on public.korlix_funnel_experiments(funnel_id) where ended_at is null;
create index korlix_funnel_recent_experiments on public.korlix_funnel_experiments(funnel_id,started_at desc);
-- A short-lived form nonce is enough to credit the correct page without another browser identifier.
create table public.korlix_funnel_trials(
 request_id uuid primary key, experiment_id uuid not null references public.korlix_funnel_experiments(id) on delete cascade,
 arm text not null check(arm in ('a','b')), expires_at timestamptz not null
);
create index korlix_trial_expiry on public.korlix_funnel_trials(expires_at);
create index korlix_trial_experiment on public.korlix_funnel_trials(experiment_id);
create table public.korlix_funnel_test_leads(
 lead_id uuid primary key references public.korlix_funnel_leads(id) on delete cascade,
 experiment_id uuid not null references public.korlix_funnel_experiments(id) on delete cascade,
 arm text not null check(arm in ('a','b'))
);
create index korlix_test_lead_experiment on public.korlix_funnel_test_leads(experiment_id,arm);
alter table public.korlix_funnel_deals enable row level security;
alter table public.korlix_funnel_deal_events enable row level security;
alter table public.korlix_funnel_experiments enable row level security;
alter table public.korlix_funnel_trials enable row level security;
alter table public.korlix_funnel_test_leads enable row level security;
revoke all on public.korlix_funnel_deals,public.korlix_funnel_deal_events,public.korlix_funnel_experiments,public.korlix_funnel_trials,public.korlix_funnel_test_leads from public,anon,authenticated;
grant select,insert,update,delete on public.korlix_funnel_deals,public.korlix_funnel_deal_events,public.korlix_funnel_experiments,public.korlix_funnel_trials,public.korlix_funnel_test_leads to service_role;

create function public.korlix_funnel_sales_trigger() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t public.korlix_funnel_trials;
begin
 if tg_table_name='korlix_funnels' then
  if new.state<>'published' or new.published_version is distinct from old.published_version then
   update public.korlix_funnel_experiments set ended_at=now(),reason='page_changed' where funnel_id=new.id and ended_at is null;
  end if;
 elsif tg_op='INSERT' then
  delete from public.korlix_funnel_trials where request_id=new.request_id returning * into t;
  if found and t.expires_at>=now() and exists(
    select 1 from public.korlix_funnel_experiments e where e.id=t.experiment_id and e.funnel_id=new.funnel_id and e.published_version=new.published_version
  ) then
   insert into public.korlix_funnel_test_leads values(new.id,t.experiment_id,t.arm);
  end if;
 elsif old.inbox_status is distinct from new.inbox_status then
  -- Legacy inbox updates and Sales desk edits share one ordered activity stream.
  update public.korlix_funnel_deals set reason=case when new.inbox_status='lost' then reason else '' end,
   due_at=case when new.inbox_status in ('lost','won') then null else due_at end,
   next_step=case when new.inbox_status in ('lost','won') then '' else next_step end where lead_id=new.id;
  insert into public.korlix_funnel_deal_events(lead_id,revision,stage,kind,amount_cents)
   values(new.id,new.inbox_version,new.inbox_status,'stage',(select amount_cents from public.korlix_funnel_deals where lead_id=new.id));
 end if;
 return new;
end $$;
revoke all on function public.korlix_funnel_sales_trigger() from public,anon,authenticated;
grant execute on function public.korlix_funnel_sales_trigger() to service_role;
create trigger korlix_test_page after update of state,published_version on public.korlix_funnels for each row execute function public.korlix_funnel_sales_trigger();
create trigger korlix_sales_entry after insert or update of inbox_status on public.korlix_funnel_leads for each row execute function public.korlix_funnel_sales_trigger();

create function public.korlix_funnel_sales_v1(p_actor uuid,p_action text,p_id uuid,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 f public.korlix_funnels; l public.korlix_funnel_leads; d public.korlix_funnel_deals;
 e public.korlix_funnel_experiments; rows_json jsonb; metrics jsonb; team jsonb; appointments jsonb; history jsonb;
 arm_id text; stage text:=p_data->>'stage'; kind text; actor_org uuid; task jsonb;
 lid uuid:=(p_data->>'lead_id')::uuid; chosen_booking uuid:=(p_data->>'booking_id')::uuid;
 cutoff timestamptz:=case when p_data->>'days' in ('7','30','90') then
   ((now() at time zone 'UTC')::date+1-(p_data->>'days')::int)::timestamp at time zone 'UTC' else '-infinity'::timestamptz end;
begin
 if p_action='expose' then
  if p_actor is not null then raise exception 'Invalid page context.' using errcode='42501';end if;
  delete from public.korlix_funnel_trials where request_id in (select request_id from public.korlix_funnel_trials where expires_at<now() order by expires_at limit 100);
  select * into e from public.korlix_funnel_experiments where funnel_id=p_id and ended_at is null
   and published_version=(p_data->>'published_version')::int for update;
  if not found then return '{}'::jsonb;end if;
  arm_id:=case when random()<0.5 then 'a' else 'b' end;
  insert into public.korlix_funnel_trials values((p_data->>'request_id')::uuid,e.id,arm_id,now()+interval '30 minutes');
  update public.korlix_funnel_experiments set views_a=views_a+(arm_id='a')::int,views_b=views_b+(arm_id='b')::int where id=e.id;
  return case when arm_id='b' then e.variant else '{}'::jsonb end;
 end if;
 if p_actor is null or not exists(select 1 from public.user_profiles where id=p_actor and lower(trim(tier))='enterprise') then
   raise exception 'Funnel Studio requires Enterprise.' using errcode='42501'; end if;
 if p_action in ('save','handoff','start','stop') then
  select * into f from public.korlix_funnels where id=p_id and user_id=p_actor for update;
 else
  select * into f from public.korlix_funnels where id=p_id and user_id=p_actor;
 end if;
 if not found then raise exception 'Funnel not found.' using errcode='P0002';end if;

 if p_action='events' then
  select coalesce(jsonb_agg(jsonb_build_object('title',title,'slug',slug,'minutes',duration_minutes) order by title),'[]') into rows_json
   from public.korlix_schedule_events where owner_id=p_actor and state='published';
  return jsonb_build_object('events',rows_json);
 end if;
 if p_action in ('start','stop') then
  if p_data->'confirmed' is distinct from 'true'::jsonb or (p_data->>'version')::int is distinct from f.version then
   raise exception 'The page changed. Reload before starting or ending a test.' using errcode='40001';end if;
  if p_action='start' then
   if f.state<>'published' or f.published_version is distinct from (p_data->>'published_version')::int then
    raise exception 'Publish the page and refresh before testing.' using errcode='40001';end if;
   if exists(select 1 from public.korlix_funnel_experiments where funnel_id=p_id and ended_at is null) then raise exception 'A test is already active.' using errcode='40001';end if;
   if coalesce(length(p_data->>'headline'),0) not between 1 and 160 or coalesce(length(p_data->>'cta'),0) not between 1 and 60 then raise exception 'Check both test fields.';end if;
   if f.published->>'headline'=p_data->>'headline' and f.published->>'cta'=p_data->>'cta' then raise exception 'Change the headline or button before testing.';end if;
   insert into public.korlix_funnel_experiments(funnel_id,published_version,original,variant)
    values(p_id,f.published_version,jsonb_build_object('headline',f.published->>'headline','cta',f.published->>'cta'),jsonb_build_object('headline',p_data->>'headline','cta',p_data->>'cta'));
  else
   update public.korlix_funnel_experiments set ended_at=now(),reason='owner' where id=(p_data->>'id')::uuid and funnel_id=p_id and ended_at is null;
   if not found then raise exception 'This test has ended. Refresh to continue.' using errcode='40001';end if;
  end if;
 end if;
 if p_action in ('tests','start','stop') then
  select coalesce(jsonb_agg(to_jsonb(x)-'funnel_id' order by x.started_at desc),'[]') into rows_json from (
   select a.*,b.leads_a,b.leads_b,b.won_a,b.won_b from public.korlix_funnel_experiments a
   cross join lateral (select count(*) filter(where b.arm='a') leads_a,count(*) filter(where b.arm='b') leads_b,
    count(*) filter(where b.arm='a' and z.inbox_status='won') won_a,count(*) filter(where b.arm='b' and z.inbox_status='won') won_b
    from public.korlix_funnel_test_leads b join public.korlix_funnel_leads z on z.id=b.lead_id where b.experiment_id=a.id) b
   where a.funnel_id=p_id order by a.started_at desc limit 12) x;
  return jsonb_build_object('tests',rows_json,'version',f.version,'published_version',f.published_version,'published',
   case when f.state='published' then jsonb_build_object('headline',f.published->>'headline','cta',f.published->>'cta') end);
 end if;

 if p_action in ('detail','save','handoff') then
  select * into l from public.korlix_funnel_leads where funnel_id=p_id and id=lid for update;
  if not found then raise exception 'Inquiry not found.' using errcode='P0002';end if;
  select * into d from public.korlix_funnel_deals where lead_id=lid;
  if p_action<>'detail' then
   if l.inbox_version is distinct from (p_data->>'version')::int then raise exception 'This inquiry changed. Reopen it to see the latest version.' using errcode='40001';end if;
   if p_action='handoff' then
    actor_org:=(p_data->>'org')::uuid;
    if p_data->'confirmed' is distinct from 'true'::jsonb or l.inbox_status in ('won','lost') then raise exception 'Review the open deal before handing it off.';end if;
    perform pg_advisory_xact_lock(hashtextextended(actor_org::text,139));
    if not exists(select 1 from public.korlix_workforce_orgs o join public.korlix_workforce_members m on m.org_id=o.id
      where o.owner_id=p_actor and o.id=actor_org and m.user_id=(p_data->>'member')::uuid and m.active
       and m.version=(p_data->>'member_version')::int and m.display_name=p_data->>'display_name')
      then raise exception 'Team membership changed. Refresh and choose an active colleague.' using errcode='40001'; end if;
    if exists(select 1 from public.korlix_workforce_tasks t where t.id=d.task_id and t.status not in ('cancelled','done')) then
      raise exception 'Finish or reassign the existing task in Workforce first.' using errcode='40001';end if;
    task:=public.korlix_workforce_workspace_v2(p_actor,'','task_create',actor_org,jsonb_build_object(
     'request_id',gen_random_uuid(),'assignee_id',p_data->>'member','title','Sales follow-up · '||left(l.id::text,8),
     'details',p_data->>'details','priority','high','project','Sales Funnel','due_at',d.due_at));
    insert into public.korlix_funnel_deals(lead_id,task_id) values(lid,(task->>'id')::uuid)
      on conflict(lead_id) do update set task_id=excluded.task_id;
    kind:='handoff'; stage:=l.inbox_status;
   else
    if stage is null or stage not in ('new','in_review','qualified','won','lost') then raise exception 'Choose a valid sales stage.';end if;
    if chosen_booking is not null and chosen_booking is distinct from d.booking_id and not exists(
     select 1 from public.korlix_schedule_bookings b where b.owner_id=p_actor and b.id=chosen_booking and b.state in ('completed','confirmed')
      and lower(trim(b.guest_email))=lower(trim(l.email))
    ) then raise exception 'Select a current 2MEETU appointment with the same email.' using errcode='40001';end if;
    if chosen_booking is not null and exists(select 1 from public.korlix_funnel_deals where booking_id=chosen_booking and lead_id<>lid) then
      raise exception 'That booking belongs to another inquiry.' using errcode='40001';end if;
    if stage in ('won','lost') and stage is distinct from l.inbox_status and p_data->'confirmed' is distinct from 'true'::jsonb then
     raise exception 'Confirm the outcome before closing this deal.'; end if;
    insert into public.korlix_funnel_deals(lead_id,amount_cents,milestone,next_step,due_at,reason,booking_id)
     values(lid,(p_data->>'amount_cents')::bigint,coalesce(p_data->>'milestone',''),
       case when stage in ('won','lost') then '' else coalesce(p_data->>'next_step','') end,
       case when stage in ('won','lost') then null else (p_data->>'due_at')::timestamptz end,
       case when stage='lost' then coalesce(p_data->>'reason','') else '' end,chosen_booking)
     on conflict(lead_id) do update set amount_cents=excluded.amount_cents,milestone=excluded.milestone,
      next_step=excluded.next_step,due_at=excluded.due_at,reason=excluded.reason,booking_id=excluded.booking_id;
    kind:='update';
   end if;
   update public.korlix_funnel_leads set inbox_version=inbox_version+1,inbox_updated_at=now(),inbox_status=stage,
    private_note=case when p_action='save' then p_data->>'private_note' else private_note end where id=lid returning * into l;
   select * into d from public.korlix_funnel_deals where lead_id=lid;
   insert into public.korlix_funnel_deal_events(lead_id,revision,stage,kind,amount_cents) values(lid,l.inbox_version,stage,kind,d.amount_cents)
    on conflict(lead_id,revision) do nothing;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('org',o.id,'workspace',o.name,'member',m.user_id,'display_name',m.display_name,
    'member_version',m.version,'role',m.job_title) order by o.name,m.display_name),'[]') into team
   from public.korlix_workforce_orgs o join public.korlix_workforce_members m on m.org_id=o.id and m.active where o.owner_id=p_actor;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.starts_at desc),'[]') into appointments from
   (select b.id,b.starts_at,b.state,ev.title from public.korlix_schedule_bookings b
    join public.korlix_schedule_events ev on ev.id=b.event_id where b.owner_id=p_actor and
    (b.id=d.booking_id or (b.state in ('confirmed','completed') and lower(trim(b.guest_email))=lower(trim(l.email))))
    order by (b.id=d.booking_id) desc,b.starts_at desc limit 25)x;
  select coalesce(jsonb_agg(to_jsonb(x)-'lead_id' order by revision desc),'[]') into history from
   (select * from public.korlix_funnel_deal_events where lead_id=lid order by revision desc limit 25)x;
  return jsonb_build_object('lead',jsonb_build_object('id',l.id,'name',l.name,'email',l.email,'phone',l.phone,'message',l.message,
   'answers',l.answers,'outcome',l.outcome,'created_at',l.created_at,'contact_id',l.contact_id,'utm',l.utm,
   'inbox_status',l.inbox_status,'inbox_version',l.inbox_version,'private_note',l.private_note),'deal',coalesce(to_jsonb(d),'{}'::jsonb),
   'team',team,'bookings',appointments,'history',history,
   'task',(select jsonb_build_object('status',t.status,'assignee',m.display_name,'due_at',t.due_at)
    from public.korlix_workforce_tasks t join public.korlix_workforce_members m on t.org_id=m.org_id and t.assignee_id=m.user_id
    join public.korlix_workforce_orgs o on o.id=t.org_id and o.owner_id=p_actor where t.id=d.task_id),
   'pending',(select count(*) from public.korlix_funnel_followup_tasks where lead_id=lid and state in ('review','scheduled','processing','needs_review')));
 end if;

 if p_action='board' then
  -- Compute totals over the entire selected cohort, independently of the visible page.
  with cohort as materialized (
   select z.id,z.name,z.created_at,z.inbox_status as status,z.inbox_version,z.email,
    z.contact_id is not null crm, nullif(z.phone,'') is not null has_phone,
    length(trim(z.message))>0 has_message, jsonb_array_length(z.answers) answers,
    coalesce(z.outcome->>'route_name','') route,
    coalesce(nullif(trim(z.utm->>'utm_source'),''),'Direct / untagged') as source,
    a.campaign_id, h.amount_cents,h.milestone,h.next_step,h.due_at,h.reason,
    b.state as booking_state,b.starts_at, m.display_name as assignee,w.status as task_status,
    z.inbox_status not in ('won','lost') as is_open
   from public.korlix_funnel_leads z
    left join public.korlix_funnel_deals h on h.lead_id=z.id
    left join public.korlix_funnel_attribution_events a on a.lead_id=z.id
    left join public.korlix_schedule_bookings b on b.id=h.booking_id and b.owner_id=p_actor
    left join public.korlix_workforce_tasks w on w.id=h.task_id and w.created_by=p_actor
    left join public.korlix_workforce_members m on m.org_id=w.org_id and m.user_id=w.assignee_id
   where z.funnel_id=p_id and z.created_at>=cutoff
  ), matches as (
   select * from cohort where
   (case p_data->>'filter'
    when 'open' then is_open when 'due' then is_open and due_at<=now()
    when 'unscheduled' then is_open and due_at is null when 'all' then true
    else status=p_data->>'filter' end)
   and position(lower(coalesce(p_data->>'search','')) in lower(name||' '||email||' '||source||' '||coalesce(assignee,'')))>0
  ), visible as (
   select *,case when not is_open then 4 when due_at<=now() then 0 when status='new' then 1 when due_at is null then 2 else 3 end as priority
    from matches order by priority,due_at asc nulls last,created_at desc,id limit 40 offset coalesce((p_data->>'offset')::int,0)
  ), stats as (
   select count(*) total,count(*) filter(where status='new') as new_count,count(*) filter(where status='in_review') as reviewing,
    count(*) filter(where status='qualified') qualified,count(*) filter(where status='won') won,
    count(*) filter(where status='lost') lost,count(*) filter(where is_open) as open_count,
    count(*) filter(where is_open and due_at<=now()) as overdue,count(*) filter(where is_open and due_at is null) unscheduled,
    count(*) filter(where booking_state in ('confirmed','completed')) booked,
    coalesce(sum(amount_cents) filter(where is_open),0) as pipeline,
    coalesce(sum(amount_cents) filter(where status='won'),0) as won_value,
    count(*) filter(where status='won' and amount_cents is null) as unpriced_wins from cohort
  ), sources as (
   select source,count(*) as leads,count(*) filter(where status='won') as won,
    coalesce(sum(amount_cents) filter(where status='won'),0) as won_value
   from cohort group by source order by won_value desc,leads desc,source limit 20
  ), spend as (
   select r.campaign_id,sum(r.spend_cents) as spend_cents,count(*) as report_days from public.korlix_funnel_campaign_reports r
   join public.korlix_funnel_campaigns c on c.id=r.campaign_id and c.funnel_id=p_id
   where r.day >= (cutoff at time zone 'UTC')::date and r.day <= (now() at time zone 'UTC')::date group by r.campaign_id
  ), campaigns as (
   select c.name,c.platform,count(z.id) as leads,count(z.id) filter(where z.status='won') as won,
    coalesce(sum(z.amount_cents) filter(where z.status='won'),0) as won_value,s.spend_cents,s.report_days
    from public.korlix_funnel_campaigns c left join cohort z on z.campaign_id=c.id left join spend s on s.campaign_id=c.id
    where c.funnel_id=p_id group by c.id,c.name,c.platform,s.spend_cents,s.report_days
    having count(z.id)>0 or s.report_days is not null order by won_value desc,leads desc,c.name limit 50
  )
  select jsonb_build_object('metrics',(select to_jsonb(x) from stats x),'page_requests',f.page_requests,'as_of',now(),
    'matched',(select count(*) from matches),'rows',coalesce((select jsonb_agg(to_jsonb(x)-'email' order by priority,due_at asc nulls last,created_at desc,id) from visible x),'[]'),
    'sources',coalesce((select jsonb_agg(to_jsonb(x)) from sources x),'[]'),
    'campaigns',coalesce((select jsonb_agg(to_jsonb(x)) from campaigns x),'[]'),
    'milestones',coalesce((select jsonb_agg(to_jsonb(x)) from (select milestone,count(*) n,count(*) filter(where status='won') won from cohort where milestone<>'' group by milestone order by n desc,milestone)x),'[]'),
    'weekly',coalesce((select jsonb_agg(to_jsonb(x)) from (select date_trunc('week',created_at at time zone 'UTC')::date as week,count(*) n,count(*) filter(where status='won') won from cohort group by 1 order by 1 desc limit 8)x),'[]'),
    'losses',coalesce((select jsonb_agg(to_jsonb(x)) from (select reason,count(*) n from cohort where status='lost' and reason<>'' group by reason order by n desc,reason limit 5)x),'[]'))
   into metrics;
  return metrics;
 end if;
 raise exception 'Unknown sales action.';
end $$;
revoke all on function public.korlix_funnel_sales_v1(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_funnel_sales_v1(uuid,text,uuid,jsonb) to service_role;
