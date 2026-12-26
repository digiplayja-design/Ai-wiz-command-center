-- Opt-in K-Nova alerts use the KORLIX AI iPhone app's production APNs topic.
-- No client role can access the registry, queue or provider token. A short
-- poll by the server ingests committed sales records without a write trigger
-- on either business table. Push outages cannot abort a lead transaction.
create table public.korlix_knova_iphones (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  business_id uuid not null unique references public.korlix_directory_businesses(id) on delete cascade,
  device uuid not null,
  binding uuid not null,
  token text not null unique check (token ~ '^[0-9a-f]{64,200}$' and length(token)%2=0),
  generation uuid not null default gen_random_uuid(),
  enabled_at timestamptz not null default now()
);
create table public.korlix_knova_iphone_outbox (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.korlix_knova_iphones(owner_id) on delete cascade,
  business_id uuid not null references public.korlix_directory_businesses(id) on delete cascade,
  generation uuid not null,
  source_key bytea not null check (octet_length(source_key)=32),
  kind text not null check (kind in ('lead','callback')),
  status text not null default 'pending' check (status in ('pending','leased','sent','failed','expired')),
  attempts integer not null default 0 check (attempts between 0 and 6),
  created_at timestamptz not null default now(),
  next_attempt timestamptz not null default now(),
  lease uuid,
  lease_until timestamptz,
  unique(owner_id,source_key)
);
create index korlix_knova_iphone_due on public.korlix_knova_iphone_outbox
  (owner_id,generation,next_attempt) where status in ('pending','leased');

alter table public.korlix_knova_iphones enable row level security;
alter table public.korlix_knova_iphone_outbox enable row level security;
revoke all on table public.korlix_knova_iphones, public.korlix_knova_iphone_outbox
  from public, anon, authenticated;
grant select, insert, update, delete on table public.korlix_knova_iphones,
  public.korlix_knova_iphone_outbox to service_role;

create function public.korlix_knova_iphone(
  p_actor uuid, p_business uuid, p_action text, p_data jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_owner uuid;
  v_phone public.korlix_knova_iphones%rowtype;
  v_job public.korlix_knova_iphone_outbox%rowtype;
  v_device uuid;
  v_binding uuid;
  v_token text;
  v_now timestamptz := now();
  v_from timestamptz;
  v_items jsonb;
  v_status text;
begin
  if p_business is null or p_action is null or p_action not in ('state','enable','disable','test','claim','finish')
     or (p_actor is null) is distinct from (p_action in ('claim','finish'))
     or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Invalid notification operation';
  end if;
  -- The backend supplies the verified account ID. Never derive an owner
  -- or target business from a device token or a caller-supplied value.
  select b.owner_id into v_owner
    from public.korlix_directory_businesses b
    join public.korlix_receptionist_settings s on s.business_id=b.id and s.owner_id=b.owner_id
    join public.user_profiles u on u.id=b.owner_id
   where b.id=p_business and b.state='published' and b.verification_state='approved'
     and lower(u.tier)='enterprise' and u.is_disabled is not true
     and (p_actor is null or b.owner_id=p_actor);
  if not found then
    if p_action='claim' then return jsonb_build_object('items','[]'::jsonb); end if;
    raise exception 'Notification account unavailable';
  end if;

  if p_actor is not null then
    v_device := (p_data->>'device')::uuid;
    v_binding := (p_data->>'binding')::uuid;
    if v_device is null or v_binding is null then raise exception 'Missing phone binding'; end if;
    if p_action='disable' then
      -- An immediate Apple test can fail after a token refresh. The server
      -- supplies the rejected token only on that internal disable request.
      delete from public.korlix_knova_iphones
       where owner_id=v_owner and business_id=p_business and device=v_device and binding=v_binding
         and (not (p_data ? 'rejected_token') or token=p_data->>'rejected_token');
      return jsonb_build_object('enabled',exists (
        select 1 from public.korlix_knova_iphones
         where owner_id=v_owner and business_id=p_business and device=v_device and binding=v_binding
      ));
    end if;
    if p_action='enable' then
      v_token := lower(p_data->>'token');
      if v_token is null or v_token !~ '^[0-9a-f]{64,200}$' or length(v_token)%2<>0 then
        raise exception 'Invalid production device token';
      end if;
      -- Re-registering the same device is idempotent. Replacement rotates
      -- the generation, expires old work and starts a fresh eligibility window.
      begin
        insert into public.korlix_knova_iphones as old
          (owner_id,business_id,device,binding,token,enabled_at)
          values (v_owner,p_business,v_device,v_binding,v_token,v_now)
          on conflict (owner_id) do update set
            business_id=excluded.business_id, device=excluded.device, binding=excluded.binding,
            token=excluded.token, generation=excluded.generation, enabled_at=excluded.enabled_at
          where (old.business_id,old.device,old.binding,old.token)
             is distinct from (excluded.business_id,excluded.device,excluded.binding,excluded.token);
      exception when unique_violation then
        raise exception 'Phone already bound to another account';
      end;
    end if;
    select * into v_phone from public.korlix_knova_iphones
     where owner_id=v_owner and business_id=p_business and device=v_device and binding=v_binding;
    if not found then return jsonb_build_object('enabled',false); end if;
    if p_action in ('enable','test') then
      return jsonb_build_object('enabled',true,'binding',v_phone.binding,'token',v_phone.token);
    end if;
    return jsonb_build_object('enabled',true);
  end if;

  -- Serialize workers against opt-out/replacement. No lock survives the RPC.
  select * into v_phone from public.korlix_knova_iphones
    where owner_id=v_owner and business_id=p_business for update;
  if not found then
    if p_action='claim' then return jsonb_build_object('items','[]'::jsonb); end if;
    return jsonb_build_object('finished',false);
  end if;
  if p_action='finish' then
    v_status:=p_data->>'status';
    if v_status is null or v_status not in ('sent','expired','failed','retry') then
      raise exception 'Invalid delivery outcome';
    end if;
    update public.korlix_knova_iphone_outbox
       set status=case when v_status='retry' and attempts>=6 then 'failed'
                       when v_status='retry' then 'pending' else v_status end,
           next_attempt=v_now+make_interval(secs=>least(300,5*(1 << attempts))),
           lease=null, lease_until=null
     where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid
       and owner_id=v_owner and business_id=p_business and generation=v_phone.generation
       and status='leased' and lease_until>v_now
     returning * into v_job;
    if not found then return jsonb_build_object('finished',false); end if;
    if v_status='expired' then
      delete from public.korlix_knova_iphones
       where owner_id=v_owner and business_id=p_business and generation=v_job.generation;
    end if;
    return jsonb_build_object('finished',true);
  end if;

  -- Keep deduplication keys longer than the bounded 24-hour source window.
  -- No raw source text, contact details, transcripts or tokens in this queue.
  v_from:=greatest(v_phone.enabled_at,v_now-interval '24 hours');
  delete from public.korlix_knova_iphone_outbox
   where owner_id=v_owner and (created_at<v_now-interval '48 hours' or generation<>v_phone.generation);
  update public.korlix_knova_iphone_outbox set status='failed',lease=null,lease_until=null
   where owner_id=v_owner and status in ('pending','leased')
     and (created_at<v_now-interval '24 hours' or (attempts>=6 and lease_until<=v_now));

  -- A public callback enters through the owner's inbox. A private test writes
  -- both records together, so let the CRM supply its exact callback choice.
  -- An imported old call must never create a fresh push on a new installation.
  with candidates as (
    select c.id::text as source,'callback'::text as kind,c.started_at as occurred
      from public.korlix_receptionist_calls c
     where c.business_id=p_business and c.owner_id=v_owner and c.started_at>=v_from
       and c.end_reason is distinct from 'private_sales_test'
       and jsonb_typeof(c.note)='object' and c.note<>'{}'::jsonb
    union all
    select r.source_key,case when r.kind='callback' then 'callback' else 'lead' end,r.created_at
      from public.korlix_rici_leads r
      left join public.korlix_receptionist_calls c on c.id=case
         when r.source_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         then r.source_key::uuid end
     where r.user_id=v_owner and r.source='receptionist' and r.created_at>=v_from
       and r.updated_at>=v_from and length(r.source_key)>0
       and ((c.id is not null and c.business_id=p_business and c.owner_id=v_owner and c.started_at>=v_from)
            or (c.id is null and not exists (
              select 1 from public.korlix_directory_businesses other
               where other.owner_id=v_owner and other.id<>p_business and other.state='published')))
  ), fresh as (
    select sha256(convert_to(source,'UTF8')) as key_hash,
           case when bool_or(kind='callback') then 'callback' else 'lead' end as kind,
           min(occurred) as occurred
      from candidates group by source
  )
  insert into public.korlix_knova_iphone_outbox(owner_id,business_id,generation,source_key,kind)
    select v_owner,p_business,v_phone.generation,f.key_hash,f.kind from fresh f
     where not exists(select 1 from public.korlix_knova_iphone_outbox q
                       where q.owner_id=v_owner and q.source_key=f.key_hash)
     order by f.occurred,f.key_hash limit 64
    on conflict(owner_id,source_key) do nothing;

  with batch as (
    select q.id from public.korlix_knova_iphone_outbox q
     where q.owner_id=v_owner and q.business_id=p_business and q.generation=v_phone.generation
       and q.attempts<6 and ((q.status='pending' and q.next_attempt<=v_now)
                            or (q.status='leased' and q.lease_until<=v_now))
     order by q.created_at,q.id limit 8 for update skip locked
  ), leased as (
    update public.korlix_knova_iphone_outbox q
       set status='leased',attempts=q.attempts+1,lease=gen_random_uuid(),
           lease_until=v_now+interval '90 seconds'
      from batch b where q.id=b.id returning q.id,q.lease,q.kind
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'lease',l.lease,'kind',l.kind,
          'binding',v_phone.binding,'token',v_phone.token)),'[]'::jsonb)
    into v_items from leased l;
  return jsonb_build_object('items',v_items);
exception when invalid_text_representation then
  raise exception 'Invalid notification identifier';
end
$$;
revoke all on function public.korlix_knova_iphone(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.korlix_knova_iphone(uuid,uuid,text,jsonb) to service_role;
