-- The call service owns this private pilot and its short, prerecorded cutaways.
create table public.korlix_rici_office_pilot (
  user_id uuid primary key references auth.users(id) on delete cascade,
  visit_id uuid,
  step_at timestamptz,
  confirmed boolean not null default false
);
create table public.korlix_rici_office_media (
  clip text not null check (clip in ('cue','visit','return','voice')),
  part integer not null check (part >= 0),
  payload text not null,
  primary key (clip, part)
);
alter table public.korlix_rici_office_pilot enable row level security;
alter table public.korlix_rici_office_media enable row level security;
revoke all on public.korlix_rici_office_pilot, public.korlix_rici_office_media from public, anon, authenticated;
grant select, update on public.korlix_rici_office_pilot to service_role;
grant select on public.korlix_rici_office_media to service_role;

create function public.korlix_rici_office_step(p_user uuid, p_visit uuid, p_confirm boolean)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  seat public.korlix_rici_office_pilot%rowtype;
  current_timepoint timestamptz;
  granted boolean := false;
begin
  select * into seat from public.korlix_rici_office_pilot where user_id=p_user for update;
  if not found or p_visit is null then return jsonb_build_object('granted',false,'enabled',false); end if;
  current_timepoint := clock_timestamp();
  if p_confirm then
    if seat.visit_id=p_visit then
      granted := true;
      if not seat.confirmed then
        update public.korlix_rici_office_pilot set step_at=current_timepoint, confirmed=true where user_id=p_user returning * into seat;
      end if;
    end if;
  elsif seat.visit_id=p_visit then
    granted := true;
  elsif seat.step_at is null or seat.step_at <= current_timepoint - interval '180 seconds' then
    update public.korlix_rici_office_pilot set step_at=current_timepoint, visit_id=p_visit, confirmed=false where user_id=p_user returning * into seat;
    granted := true;
  end if;
  return jsonb_build_object('enabled',true,'granted',granted,'remainingMs',greatest(0,ceil(extract(epoch from (seat.step_at + interval '180 seconds' - current_timepoint))*1000)));
end $$;
revoke all on function public.korlix_rici_office_step(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.korlix_rici_office_step(uuid,uuid,boolean) to service_role;
