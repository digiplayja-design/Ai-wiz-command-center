-- The named account opts in once. At runtime access follows its stable user ID and active developer grant.
alter table public.korlix_developer_access add column rici_video_unlimited boolean not null default false;
do $enable$
declare affected integer;
begin
  update public.korlix_developer_access d set rici_video_unlimited=true
    from auth.users u where d.user_id=u.id and lower(u.email)='support@korlixdeveloper.com'
      and u.email_confirmed_at is not null and public.korlix_has_unlimited_access(u.id);
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Expected one verified Korlix support developer'; end if;
end;
$enable$;

create or replace function public.korlix_rici_video_meter(p_user uuid, p_action text, p_tier text, p_call uuid default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  t timestamptz;
  month_start date;
  allowance int := case p_tier when 'basic' then 60 when 'pro' then 360 when 'ultra' then 900 else 0 end;
  unlimited boolean;
  balance int;
  busy boolean;
  s public.korlix_rici_video_calls%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('rici-video:' || p_user::text, 0));
  t := clock_timestamp();
  month_start := date_trunc('month', t at time zone 'UTC')::date;
  -- Lost end messages leave only confirmed time spent. Expire the hold before reentry.
  update public.korlix_rici_video_calls set closed=true where user_id=p_user and not closed
    and ((connected_at is null and reserved_at + interval '100 seconds' <= t)
      or (connected_at is not null and (last_seen + interval '25 seconds' <= t
        or connected_at + cap * interval '1 second' + interval '20 seconds' <= t)));
  if p_action in ('connect','pulse','end') then
    select * into s from public.korlix_rici_video_calls where id=p_call and user_id=p_user;
    if not found then return jsonb_build_object('error','unknown_call'); end if;
    if s.closed then
      return jsonb_build_object('closed',true,'usedSeconds',s.used);
    end if;
    if p_action='pulse' and s.connected_at is null then return jsonb_build_object('error','unconnected'); end if;
    if p_action='connect' and s.connected_at is null then s.connected_at:=t; end if;
    if s.connected_at is not null then
      s.used:=least(s.cap, ceil(extract(epoch from t-s.connected_at))::int);
    end if;
    update public.korlix_rici_video_calls set connected_at=s.connected_at,last_seen=t,used=s.used,
      closed=(p_action='end' or s.used>=s.cap) where id=s.id;
    return jsonb_build_object('closed',p_action='end' or s.used>=s.cap,'usedSeconds',s.used);
  end if;
  select exists(select 1 from public.korlix_developer_access d
    where d.user_id=p_user and d.rici_video_unlimited and public.korlix_has_unlimited_access(p_user))
    into unlimited;
  if unlimited then
    -- Older clients require a number; this is the available duration of the next call.
    balance := 180;
  else
    select greatest(0, allowance - coalesce(sum(case when closed then used else cap end),0)) into balance
      from public.korlix_rici_video_calls where user_id=p_user and period=month_start;
  end if;
  select exists(select from public.korlix_rici_video_calls where user_id=p_user and not closed) into busy;
  if p_action='balance' then
    return jsonb_build_object('remainingSeconds',balance,'monthlySeconds',case when unlimited then null else allowance end,
      'unlimited',unlimited,'busy',busy);
  end if;
  if p_action <> 'reserve' then raise exception 'Unknown video meter action'; end if;
  if busy then return jsonb_build_object('error','active_call'); end if;
  if balance=0 then return jsonb_build_object('error','no_minutes'); end if;
  insert into public.korlix_rici_video_calls (user_id,period,reserved_at,cap)
    values(p_user,month_start,t,least(180,balance)) returning * into s;
  return jsonb_build_object('sessionId',s.id,'maxSessionSeconds',s.cap);
end;
$$;
