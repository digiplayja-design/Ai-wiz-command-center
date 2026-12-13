-- Studio v3. Keep v1 ownership, immutable snapshots, usage reservation and refunds.
-- A provider-backed job can outlive the old 12 minute stale-build window.
alter table public.korlix_app_runs add column studio jsonb not null default '{}';
create index korlix_studio_poll on public.korlix_app_runs(created_at) where state='running';
do $upgrade$
declare d text:=pg_get_functiondef('public.korlix_app_studio_v1(uuid,text,uuid,jsonb)'::regprocedure);
 old_limit text:=$old$created_at<now()-interval '12 minutes'$old$;
 new_limit text:=$new$created_at<now()-case when studio?'provider' then interval '24 hours 10 minutes' else interval '12 minutes' end$new$;
begin
 if cardinality(string_to_array(d,old_limit))<>2 then raise exception 'Unexpected Studio recovery rule';end if;
 execute replace(d,old_limit,new_limit);
end $upgrade$;

-- Only a worker holding the current lease may update a suspended job. Cancelling
-- takes the v1 advisory lock first, so a stale completion cannot create a version.
create function public.korlix_studio_job(p_actor uuid,p_action text,p_id uuid,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r public.korlix_app_runs; result jsonb;
begin
 if p_action='claim' then
  with candidates as (
   select id from public.korlix_app_runs
   where state='running' and studio?'provider' and coalesce((studio->>'pollAt')::timestamptz,now())<=now()
   order by (studio->>'pollAt')::timestamptz nulls first limit 3 for update skip locked
  ), leased as (
   update public.korlix_app_runs t set studio=t.studio||jsonb_build_object('lease',gen_random_uuid(),'pollAt',now()+interval '4 minutes')
   from candidates c where t.id=c.id returning t.id,t.owner_id,t.studio,t.created_at
  ) select coalesce(jsonb_agg(to_jsonb(leased)),'[]') into result from leased;
  return result;
 end if;
 if p_actor is null then raise exception 'Sign in again.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_actor::text,228));
 select * into r from public.korlix_app_runs where id=p_id and owner_id=p_actor for update;
 if not found then raise exception 'Build not found.' using errcode='P0002';end if;
 if r.state<>'running' then return jsonb_build_object('state',r.state);end if;
 if r.studio?'lease' and p_action<>'cancel' and p_data->>'lease' is distinct from r.studio->>'lease' then
  raise exception 'Worker lease expired.' using errcode='40001'; end if;
 if p_action='cancel' or p_action='fail' then
  perform public.korlix_app_studio_v1(p_actor,'run_fail',p_id,jsonb_build_object('error',
    case when p_action='cancel' then 'Build cancelled. Your credit was returned.' else coalesce(p_data->>'error','Build failed. Your credit was returned.') end));
  update public.korlix_app_runs set studio=jsonb_build_object('mode',r.studio->>'mode','stage',case when p_action='cancel' then 'cancelled' else 'failed' end) where id=p_id;
  return jsonb_build_object('state','failed','provider',r.studio->>'provider');
 elsif p_action='finish' then
  result:=public.korlix_app_studio_v1(p_actor,'run_finish',p_id,jsonb_build_object('spec',p_data->'spec'));
  if result->>'state'='completed' then
   update public.korlix_app_runs set studio=jsonb_build_object('mode',r.studio->>'mode','stage','ready','checks',p_data->'checks','repairs',p_data->'repairs') where id=p_id;
  end if;
  return jsonb_build_object('state',result->>'state');
 elsif p_action='progress' then
  update public.korlix_app_runs set studio=studio||(p_data-'lease') where id=p_id;
 elsif p_action='wait' then
  update public.korlix_app_runs set studio=(studio-'lease')||jsonb_build_object('pollAt',now()+interval '15 seconds') where id=p_id;
 else raise exception 'Unknown job action.';end if;
 return jsonb_build_object('state','running');
end $$;
revoke all on function public.korlix_studio_job(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_studio_job(uuid,text,uuid,jsonb) to service_role;

-- Each app gets its own logical tables, keyed by stable design IDs. No model SQL.
create table public.korlix_studio_records(
 project_id uuid not null references public.korlix_app_projects(id) on delete cascade,
 section text not null check(section ~ '^[a-z][a-z0-9_]{0,31}$'),
 id uuid not null, fields jsonb not null check(jsonb_typeof(fields)='object' and octet_length(fields::text)<=24000),
 version integer not null default 1, updated_at timestamptz not null default now(),
 primary key(project_id,section,id)
);
create table public.korlix_studio_links(
 project_id uuid primary key references public.korlix_app_projects(id) on delete cascade,
 shared boolean not null default false, booking text not null default '', merchant text,
 amount integer check(amount between 50 and 999999), product text, live boolean, version int not null default 1
);
create table public.korlix_studio_payments(
 id uuid primary key, project_id uuid not null references public.korlix_app_projects(id) on delete cascade,
 request_id uuid not null, customer uuid not null references auth.users(id) on delete cascade,
 merchant text not null, amount int not null, product text not null, live boolean not null,
 checkout text, state text not null default 'pending' check(state in('pending','paid','expired')),
 created_at timestamptz not null default now()
);
create unique index korlix_studio_unique_payment on public.korlix_studio_payments(project_id,request_id)
 where state<>'expired';
create index korlix_studio_payer on public.korlix_studio_payments(customer);
alter table public.korlix_studio_records enable row level security;
alter table public.korlix_studio_links enable row level security;
alter table public.korlix_studio_payments enable row level security;
revoke all on public.korlix_studio_records,public.korlix_studio_links,public.korlix_studio_payments from public,anon,authenticated;
grant select,insert,update,delete on public.korlix_studio_records,public.korlix_studio_links,public.korlix_studio_payments to service_role;

create function public.korlix_studio_data(p_actor uuid,p_action text,p_id uuid,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 pr public.korlix_app_projects; link public.korlix_studio_links; rowdata public.korlix_studio_records;
 portal public.korlix_app_portals; payment public.korlix_studio_payments;
 principal uuid:=p_actor; membership text; model jsonb; revision int; section_id text:=p_data->>'section';
 recid uuid:=(p_data->>'id')::uuid; result jsonb; settings jsonb; ticket public.korlix_app_portal_requests;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,229));
 if p_actor is null then
  if nullif(p_data->>'session_hash','') is null then raise exception 'Sign in again.' using errcode='42501';end if;
  -- Existing portal RPC verifies the live session, membership, expiry and account.
  result:=public.korlix_app_portal_v1(null,'get',p_id,jsonb_build_object('session_hash',p_data->>'session_hash'));
  membership:=result->'portal'->>'role';
  select user_id into principal from public.korlix_app_portal_sessions where token_hash=p_data->>'session_hash' and portal_id=p_id;
  select * into portal from public.korlix_app_portals where id=p_id and published for share;
  if not found or principal is null then raise exception 'Portal unavailable.' using errcode='P0002';end if;
  model:=portal.spec; revision:=portal.project_version;
 else
  select * into pr from public.korlix_app_projects where id=p_id and owner_id=p_actor for share;
  if not found then raise exception 'Project not found.' using errcode='P0002';end if;
  model:=pr.spec; revision:=pr.version; membership:='owner';
 end if;
 select * into link from public.korlix_studio_links where project_id=p_id;
 if p_action='link' and p_actor is not null then
  if coalesce(link.version,0) is distinct from (p_data->>'version')::int or revision is distinct from (p_data->>'design')::int then raise exception 'Reload before changing connections.' using errcode='40001'; end if;
  if coalesce(model->>'buildMode','quick') not in ('professional','autonomous') then raise exception 'Choose a Professional or Autonomous build.';end if;
  insert into public.korlix_studio_links(project_id,shared,booking,merchant,amount,product,live)
   values(p_id,(p_data->>'shared')::boolean,coalesce(p_data->>'booking',''),p_data->>'merchant',(p_data->>'amount')::int,p_data->>'product',(p_data->>'live')::boolean)
   on conflict(project_id) do update set shared=excluded.shared,booking=excluded.booking,merchant=excluded.merchant,amount=excluded.amount,product=excluded.product,live=excluded.live,version=korlix_studio_links.version+1 returning * into link;
 end if;
 settings:=jsonb_build_object('version',coalesce(link.version,0),'shared',coalesce(link.shared,false),'booking',coalesce(link.booking,''),'amount',link.amount,'product',link.product,'live',link.live);
 if p_action in ('settings','link') then
  if p_actor is null then
   if coalesce(model->>'buildMode','quick') not in ('professional','autonomous') then return '{}'::jsonb; end if;
   if portal.payment_url<>'' then settings:=settings-'amount'-'product'-'live';end if;
   return settings||jsonb_build_object('shared',coalesce(link.shared,false) and membership in ('staff','owner'));
  end if;
  return settings;end if;
 if p_action in ('bill','check','confirm') and p_actor is null then
  select * into ticket from public.korlix_app_portal_requests where id=recid and portal_id=p_id for update;
  if not found or (membership='customer' and ticket.customer_id<>principal) then raise exception 'Request unavailable.' using errcode='P0002';end if;
  select * into payment from public.korlix_studio_payments where request_id=recid and project_id=p_id and state<>'expired' for update;
  if p_action='bill' then
   if coalesce(model->>'buildMode','quick') not in ('professional','autonomous') or membership<>'customer' or ticket.customer_id is distinct from principal or link.merchant is null or link.version is distinct from (p_data->>'version')::int or ticket.status='cancelled' or portal.payment_url<>'' then raise exception 'Checkout settings changed. Refresh your request.' using errcode='40001';end if;
   if payment.id is null then
    insert into public.korlix_studio_payments(id,project_id,request_id,customer,merchant,amount,product,live)
    values(gen_random_uuid(),p_id,ticket.id,principal,link.merchant,link.amount,link.product,link.live) returning * into payment;
   elsif payment.state<>'paid' and (payment.amount<>link.amount or payment.product<>link.product or payment.merchant<>link.merchant or payment.live<>link.live) then raise exception 'Check the previous checkout before paying again.' using errcode='40001';end if;
  elsif p_action='confirm' then
   if payment.id is distinct from (p_data->>'payment')::uuid or payment.id is null or
      (payment.checkout is not null and payment.checkout<>p_data->>'checkout') then raise exception 'Checkout changed.' using errcode='40001';end if;
   update public.korlix_studio_payments set checkout=p_data->>'checkout',state=case when state='paid' then state else p_data->>'state' end where id=payment.id returning * into payment;
  end if;
  return jsonb_build_object('payment',case when payment.id is not null then to_jsonb(payment) end,'owner',portal.owner_id,'customer',ticket.customer_id=principal,'settings',settings);
 end if;
 if coalesce(model->>'buildMode','quick') not in ('professional','autonomous') or (p_actor is null and (coalesce(link.shared,false)=false or membership not in ('staff','owner') or not exists(select 1 from public.korlix_app_projects where id=p_id and version=revision))) then raise exception 'Private collection access unavailable.' using errcode='P0002';end if;
 if p_action='schema' then return jsonb_build_object('collections',(select jsonb_agg(c-'records') from jsonb_array_elements(model->'collections') c),'design',revision); end if;
 if not exists(select 1 from jsonb_array_elements(model->'collections') c where c->>'id'=section_id) then raise exception 'Section not found.' using errcode='P0002';end if;
 if p_action='list' then
  return jsonb_build_object('design',revision,'rows',coalesce((select jsonb_agg(to_jsonb(t)-'project_id' order by updated_at desc) from public.korlix_studio_records t where project_id=p_id and section=section_id),'[]'));
 end if;
 if revision is distinct from (p_data->>'design')::int then raise exception 'Your design changed. Refresh to continue.' using errcode='40001';end if;
 if p_action='put' and (p_data->>'version')::int=0 then
  if (select count(*) from public.korlix_studio_records where project_id=p_id and section=section_id)>=500 then raise exception 'This collection is full.' using errcode='54000';end if;
  insert into public.korlix_studio_records(project_id,section,id,fields) values(p_id,section_id,recid,p_data->'fields') returning * into rowdata;
 elsif p_action='put' then
  update public.korlix_studio_records set fields=p_data->'fields',version=version+1,updated_at=now()
  where project_id=p_id and section=section_id and id=recid and version=(p_data->>'version')::int returning * into rowdata;
 elsif p_action='delete' and p_actor is not null then
  delete from public.korlix_studio_records where project_id=p_id and section=section_id and id=recid and version=(p_data->>'version')::int returning * into rowdata;
 else raise exception 'Action unavailable.' using errcode='42501';end if;
 if rowdata.id is null then raise exception 'This record changed. Refresh to continue.' using errcode='40001';end if;
 return to_jsonb(rowdata)-'project_id';
end $$;
revoke all on function public.korlix_studio_data(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_studio_data(uuid,text,uuid,jsonb) to service_role;

-- Protect real data when a design is regenerated, styled or restored. An edit
-- may add fields, but cannot orphan populated collections or change their types.
create function public.korlix_studio_guard() returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c jsonb; replacement jsonb;
begin
 for c in select value from jsonb_array_elements(old.spec->'collections') loop
  if exists(select 1 from public.korlix_studio_records where project_id=old.id and section=c->>'id') then
   select value into replacement from jsonb_array_elements(new.spec->'collections') where value->>'id'=c->>'id';
   if coalesce(new.spec->>'buildMode','quick') not in ('professional','autonomous') or replacement is null or
    exists(select 1 from jsonb_array_elements(c->'fields') f where not exists(
     select 1 from jsonb_array_elements(replacement->'fields') g where f->>'id'=g->>'id'
     and f->>'type'=g->>'type' and (g->'options') @> (f->'options'))) then
    raise exception 'Keep existing collections, fields and choices that have saved records.' using errcode='40001';
   end if;
  end if;
 end loop;
 return new;
end $$;
revoke all on function public.korlix_studio_guard() from public,anon,authenticated;
grant execute on function public.korlix_studio_guard() to service_role;
create trigger korlix_studio_protect before update of spec on public.korlix_app_projects
 for each row execute function public.korlix_studio_guard();
