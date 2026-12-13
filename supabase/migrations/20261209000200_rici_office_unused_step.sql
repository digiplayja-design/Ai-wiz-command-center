-- Release a reservation if a caller interrupts before the walk's first frame.
create function public.korlix_rici_office_cancel(p_user uuid, p_visit uuid)
returns boolean language sql security invoker set search_path = '' as $$
  with released as (
    update public.korlix_rici_office_pilot set visit_id=null,step_at=null
    where user_id=p_user and visit_id=p_visit and not confirmed returning 1
  ) select exists(select 1 from released);
$$;
revoke all on function public.korlix_rici_office_cancel(uuid,uuid) from public, anon, authenticated;
grant execute on function public.korlix_rici_office_cancel(uuid,uuid) to service_role;
