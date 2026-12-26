-- Only a live, authorized private reservation can create a test lead.
-- The review entry and unread owner alert share the native receptionist
-- source key. Importing the inbox later cannot create a second lead.
create function public.korlix_save_private_sales_request(
  p_business uuid, p_session uuid, p_version integer, p_request jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_owner uuid;
  v_start timestamptz;
  v_seconds integer;
  v_name text := btrim(p_request->>'name');
  v_company text := btrim(coalesce(p_request->>'business',''));
  v_phone text := btrim(p_request->>'phone');
  v_project text := btrim(p_request->>'project');
  v_window text := btrim(coalesce(p_request->>'window',''));
  v_callback boolean := p_request->'callback' = 'true'::jsonb;
  v_alert text;
  v_detail text;
  v_note jsonb;
  v_previous jsonb;
begin
  if jsonb_typeof(p_request) is distinct from 'object'
     or jsonb_typeof(p_request->'callback') is distinct from 'boolean'
     or coalesce(length(v_name),0) not between 1 and 100
     or length(v_company)>120 or length(v_window)>140
     or coalesce(length(v_project),0) not between 2 and 500
     or coalesce(v_phone,'') !~ '^[+][1-9][0-9]{7,14}$'
     or (not v_callback and v_window<>'')
     or concat(v_name,v_company,v_project,v_window) ~ '[[:cntrl:]]'
  then return jsonb_build_object('saved',false); end if;

  select b.owner_id, t.started_at, t.max_duration_seconds into v_owner, v_start, v_seconds
    from public.korlix_directory_businesses b
    join public.korlix_receptionist_settings s on s.business_id=b.id and s.owner_id=b.owner_id
    join public.korlix_live_convo_sessions t on t.user_id=b.owner_id and t.id=p_session
    join public.user_profiles u on u.id=b.owner_id
   where b.id=p_business and b.state='published' and b.verification_state='approved'
     and lower(u.tier)='enterprise' and u.is_disabled is not true
     and s.version=p_version and s.consent_at is not null
     and s.settings->'processing_consent'='true'::jsonb and s.settings->'enabled'='false'::jsonb
     and t.status='reserved' and t.ended_at is null and t.tier in ('enterprise','developer_unlimited')
     and t.max_duration_seconds=120
     and not exists(select 1 from public.korlix_receptionist_lines l where l.business_id=b.id)
     for update of t,s;
  if not found or v_start > clock_timestamp() or v_start + make_interval(secs=>v_seconds) <= clock_timestamp()
    then return jsonb_build_object('saved',false); end if;

  v_alert := case when v_callback then 'Callback requested' else 'New sales lead, no callback requested' end;
  v_detail := concat('[PRIVATE TEST] ',v_alert,'. Do not contact. ',case when v_company<>'' then v_company||' • ' else '' end,
                     v_project,case when v_window<>'' then ' • Preferred time '||v_window else '' end);
  v_note := jsonb_build_object('name','[TEST] '||v_name,'phone',v_phone,'email','','message',v_detail);
  select note into v_previous from public.korlix_receptionist_calls
    where id=p_session and owner_id=v_owner and business_id=p_business and end_reason='private_sales_test';
  if found then
    return jsonb_build_object('saved',v_previous=v_note,'duplicate',true);
  end if;

  -- A zero-duration inbox notification. Actual duration belongs to the live
  -- session only. The test never binds the number or dispatches a callback.
  insert into public.korlix_receptionist_calls
    (id,business_id,owner_id,provider_phone_id,caller_number,state,started_at,ended_at,
     max_seconds,duration_seconds,limits,snapshot,note,end_reason)
    values(p_session,p_business,v_owner,'private-sales-test','','ended',v_start,clock_timestamp(),
           v_seconds,0,'{}','{}',v_note,'private_sales_test');
  insert into public.korlix_rici_leads
    (user_id,source,source_key,state,stage,person,phone,kind,detail,next_step)
    values(v_owner,'receptionist',p_session::text,'review','new',v_note->>'name',v_phone,
           case when v_callback then 'callback' else 'lead' end,v_detail,'Private rehearsal only. Do not contact.');
  return jsonb_build_object('saved',true,'duplicate',false);
end
$$;
revoke all on function public.korlix_save_private_sales_request(uuid,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.korlix_save_private_sales_request(uuid,uuid,integer,jsonb) to service_role;
