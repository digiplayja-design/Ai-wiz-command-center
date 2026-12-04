-- Private Hub video sessions. Ordinary audio sessions never write to this ledger.
create table public.korlix_rici_video_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  period date not null,
  reserved_at timestamptz not null,
  connected_at timestamptz,
  last_seen timestamptz,
  closed boolean not null default false,
  cap integer not null check (cap between 1 and 180),
  used integer not null default 0 check (used between 0 and cap)
);
create index korlix_rici_video_month on public.korlix_rici_video_calls(user_id, period);
create unique index korlix_rici_video_active on public.korlix_rici_video_calls(user_id) where not closed;
alter table public.korlix_rici_video_calls enable row level security;
revoke all on public.korlix_rici_video_calls from public, anon, authenticated;

create function public.korlix_rici_video_meter(p_user uuid, p_action text, p_tier text, p_call uuid default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  t timestamptz;
  month_start date;
  allowance int := case p_tier when 'basic' then 60 when 'pro' then 360 when 'ultra' then 900 else 0 end;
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
  select greatest(0, allowance - coalesce(sum(case when closed then used else cap end),0)) into balance
    from public.korlix_rici_video_calls where user_id=p_user and period=month_start;
  select exists(select from public.korlix_rici_video_calls where user_id=p_user and not closed) into busy;
  if p_action='balance' then
    return jsonb_build_object('remainingSeconds',balance,'monthlySeconds',allowance,'busy',busy);
  end if;
  if p_action <> 'reserve' then raise exception 'Unknown video meter action'; end if;
  if busy then return jsonb_build_object('error','active_call'); end if;
  if balance=0 then return jsonb_build_object('error','no_minutes'); end if;
  insert into public.korlix_rici_video_calls (user_id,period,reserved_at,cap)
    values(p_user,month_start,t,least(180,balance)) returning * into s;
  return jsonb_build_object('sessionId',s.id,'maxSessionSeconds',s.cap);
end;
$$;
revoke all on function public.korlix_rici_video_meter(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.korlix_rici_video_meter(uuid,text,text,uuid) to service_role;
grant select, insert, update on public.korlix_rici_video_calls to service_role;
