begin;

create index korlix_contacts_owner_folded_name on public.korlix_contacts(user_id,lower(name)) where archived_at is null;

create function public.korlix_contacts_list_v1(p_user_id uuid,p_contacts jsonb,p_apply boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  c jsonb; expected jsonb; decision jsonb; decisions jsonb:='[]'; action text;
  original public.korlix_contacts; proposed public.korlix_contacts; ids uuid[]; seen uuid[]:='{}';
  created integer:=0; updated integer:=0; skipped integer:=0;
begin
  if not exists(select 1 from public.user_profiles where id=p_user_id and lower(trim(tier))='enterprise') then
    raise exception 'Enterprise required' using errcode='42501';
  end if;
  if jsonb_typeof(p_contacts) is distinct from 'array' or jsonb_array_length(p_contacts)>1000 or p_apply is null then raise exception 'Invalid contact list'; end if;
  if p_apply then perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0)); end if;
  for c in select value from jsonb_array_elements(p_contacts) loop
    select array_agg(id order by id) into ids from public.korlix_contacts
      where user_id=p_user_id and archived_at is null and
        ((email is not null and lower(email)=c->>'email') or (phone_key is not null and phone_key=c->>'phone_key') or
         (c->>'email' is null and c->>'phone_key' is null and lower(name)=lower(c->>'name')));
    decision:='{}'; original:=null;
    if ids is null then
      if exists(select 1 from public.korlix_contacts where user_id=p_user_id and archived_at is null and lower(name)=lower(c->>'name')) then
        action:='name_only';
      else action:='create'; end if;
    elsif cardinality(ids)>1 or (p_apply and ids[1]=any(seen)) then
      action:='conflict';
    else
      if p_apply then
        select * into original from public.korlix_contacts where id=ids[1] and user_id=p_user_id and archived_at is null for update;
        if original.id is null then raise exception 'Contact changed' using errcode='40001'; end if;
      else select * into original from public.korlix_contacts where id=ids[1]; end if;
      seen:=array_append(seen,original.id);
      if c->>'email' is null and c->>'phone_key' is null then action:='name_only';
      else
        proposed:=original;
        if c->>'name' is distinct from c->>'email' and c->>'name' is distinct from c->>'phone' then proposed.name:=c->>'name'; end if;
        proposed.email:=coalesce(c->>'email',original.email);
        proposed.phone:=coalesce(c->>'phone',original.phone);
        proposed.phone_key:=coalesce(c->>'phone_key',original.phone_key);
        proposed.company:=coalesce(nullif(c->>'company',''),original.company);
        proposed.notes:=coalesce(nullif(c->>'notes',''),original.notes);
        proposed.category:=coalesce(nullif(c->>'category','unknown'),original.category);
        proposed.follow_up_on:=coalesce(nullif(c->>'follow_up_on','')::date,original.follow_up_on);
        proposed.tags:=array(select tag from unnest(original.tags || array(select jsonb_array_elements_text(coalesce(c->'tags','[]'::jsonb)))) with ordinality as tags(tag,n)
          group by tag order by min(n) limit 12);
        if proposed.email is distinct from original.email then
          if proposed.email_permission<>'blocked' then proposed.email_permission:='none'; end if;
          proposed.consent_at:=null;
        end if;
        if proposed.phone_key is distinct from original.phone_key and proposed.call_permission<>'blocked' then proposed.call_permission:='none'; end if;
        action:=case when proposed is distinct from original then 'update' else 'unchanged' end;
      end if;
      decision:=jsonb_build_object('id',original.id,'version',original.version);
      if action='update' then
        decision:=decision || jsonb_build_object('changes',(select jsonb_object_agg(k,jsonb_build_object('before',to_jsonb(original)->k,'after',to_jsonb(proposed)->k))
          from unnest(array['name','email','phone','company','notes','tags','category','follow_up_on','email_permission','call_permission']) k
          where (to_jsonb(original)->k) is distinct from (to_jsonb(proposed)->k)));
      end if;
    end if;
    decision:=decision || jsonb_build_object('action',action);
    if not p_apply then decisions:=decisions || jsonb_build_array(decision); continue; end if;
    expected:=c->'_match';
    if action not in ('create','update','unchanged') or expected is null or expected->>'action' not in ('create','update','unchanged') then
      raise exception 'Review the contact list again' using errcode='40001';
    end if;
    -- A repeated successful request may already be fully reflected in CRM.
    if decision is distinct from expected and not (action='unchanged' and (expected->>'action'='create' or expected->>'id'=original.id::text)) then
      raise exception 'Contact changed since preview' using errcode='40001';
    end if;
    if action='create' then
      insert into public.korlix_contacts(user_id,name,email,phone,phone_key,category,source,company,notes,tags,follow_up_on)
      values(p_user_id,c->>'name',c->>'email',c->>'phone',c->>'phone_key',coalesce(c->>'category','unknown'),'spreadsheet',coalesce(c->>'company',''),
        coalesce(c->>'notes',''),array(select jsonb_array_elements_text(coalesce(c->'tags','[]'::jsonb))),nullif(c->>'follow_up_on','')::date);
      created:=created+1;
    elsif action='update' then
      update public.korlix_contacts set name=proposed.name,email=proposed.email,phone=proposed.phone,phone_key=proposed.phone_key,
        company=proposed.company,notes=proposed.notes,tags=proposed.tags,category=proposed.category,follow_up_on=proposed.follow_up_on,
        email_permission=proposed.email_permission,call_permission=proposed.call_permission,consent_at=proposed.consent_at,
        version=version+1,updated_at=now() where id=original.id and user_id=p_user_id;
      updated:=updated+1;
    else skipped:=skipped+1; end if;
  end loop;
  if not p_apply then return decisions; end if;
  return jsonb_build_object('imported',created,'updated',updated,'duplicates',skipped);
end $$;
revoke all on function public.korlix_contacts_list_v1(uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.korlix_contacts_list_v1(uuid,jsonb,boolean) to service_role;
commit;
