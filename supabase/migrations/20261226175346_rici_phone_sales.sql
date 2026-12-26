-- One owner-scoped sales inquiry per active inbound call. The existing
-- iPhone worker queues the message after commit and deduplicates by call ID.
create function public.korlix_save_rici_sale(
  p_business uuid, p_line text, p_call uuid, p_request jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_owner uuid;
  v_name text:=btrim(p_request->>'name');
  v_company text:=btrim(coalesce(p_request->>'business',''));
  v_phone text:=btrim(p_request->>'phone');
  v_project text:=btrim(p_request->>'project');
  v_window text:=btrim(coalesce(p_request->>'window',''));
  v_callback boolean:=p_request->'callback'='true'::jsonb;
  v_kind text:=case when v_callback then 'callback' else 'lead' end;
  v_detail text;
  refused constant jsonb:='{"saved":false}';
begin
  if jsonb_typeof(p_request) is distinct from 'object'
    or jsonb_typeof(p_request->'callback') is distinct from 'boolean'
    or coalesce(length(v_name),0) not between 1 and 100 or length(v_company)>120
    or coalesce(length(v_project),0) not between 2 and 500 or length(v_window)>140
    or coalesce(v_phone,'') !~ '^[+][1-9][0-9]{7,14}$'
    or (not v_callback and v_window<>'')
    or concat(v_name,v_company,v_project,v_window) ~ '[[:cntrl:]]'
  then return refused; end if;
  select c.owner_id into v_owner
    from public.korlix_receptionist_calls c
    join public.korlix_receptionist_lines l on l.business_id=c.business_id and l.provider_id=c.provider_phone_id
    join public.korlix_directory_businesses b on b.id=c.business_id and b.owner_id=c.owner_id
    join public.korlix_receptionist_settings s on s.business_id=c.business_id and s.owner_id=c.owner_id
    join public.user_profiles u on u.id=c.owner_id
   where c.id=p_call and c.business_id=p_business and c.provider_phone_id=p_line
     and c.state='active' and c.ended_at is null and c.max_seconds between 60 and 300
     and clock_timestamp()>=c.started_at and clock_timestamp()<c.started_at+make_interval(secs=>c.max_seconds)
     and b.state='published' and b.verification_state='approved' and u.is_disabled is not true
     and lower(u.tier)='enterprise' and s.consent_at is not null
     and s.settings @> '{"enabled":true,"processing_consent":true}'::jsonb
     and c.snapshot->'settings' @> '{"enabled":true,"processing_consent":true}'::jsonb
     for update of c for share of s;
  if not found then return refused; end if;
  v_detail:=concat('YouTalkWeBuild • ',case when v_callback then 'Callback requested' else 'Inquiry only. No callback requested' end,
    '. ',case when v_company<>'' then v_company||' • ' else '' end,v_project,
    case when v_window<>'' then ' • Preferred time '||v_window else '' end);
  insert into public.korlix_rici_leads(user_id,source,source_key,state,stage,person,phone,kind,detail,next_step)
    values(v_owner,'receptionist',p_call::text,'review','new',v_name,v_phone,v_kind,v_detail,
      case when v_callback then 'Review callback request and preferred time.' else 'Review inquiry only. No callback requested.' end)
    on conflict(user_id,source,source_key) do nothing;
  if not found then
    return jsonb_build_object('saved',exists(select 1 from public.korlix_rici_leads r
      where r.user_id=v_owner and r.source='receptionist' and r.source_key=p_call::text
        and r.person=v_name and r.phone=v_phone and r.kind=v_kind and r.detail=v_detail),'duplicate',true);
  end if;
  -- The native call inbox treats every message as a callback request.
  -- Keep a non-callback lead in CRM only, still joined to its call for push.
  if v_callback then
    update public.korlix_receptionist_calls set note=jsonb_build_object('name',v_name,'phone',v_phone,'email','','message',v_detail)
      where id=p_call and owner_id=v_owner and business_id=p_business;
  end if;
  return jsonb_build_object('saved',true,'duplicate',false);
end $$;
revoke all on function public.korlix_save_rici_sale(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_save_rici_sale(uuid,text,uuid,jsonb) to service_role;
