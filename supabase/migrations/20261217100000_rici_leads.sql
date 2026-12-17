-- Staged only. Apply before enabling the API. No changes to customer tables.
begin;
create table public.korlix_rici_desks (
  user_id uuid primary key references auth.users on delete cascade,
  version bigint not null default 1 check (version>0),
  sources text[] not null default array['stops'],
  social_slug text, mapping jsonb not null default '{}',
  paused boolean not null default false,
  updated_at timestamptz not null default now(),
  check(sources <@ array['social','passport','referral','booking','receptionist','funnel','stops']),
  check(jsonb_typeof(mapping)='object' and octet_length(mapping::text)<=4096)
);
create table public.korlix_rici_leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  source text not null check(source in ('booking','receptionist','funnel','social','passport','referral')),
  source_key text not null, revision integer not null default 1 check(revision>=1),
  state text not null default 'review' check(state in ('review','linked','skipped','undone')),
  stage text not null default 'new' check(stage in ('new','in_review','qualified','won','lost')),
  contact_id uuid references public.korlix_contacts on delete set null,
  person text not null, email text, phone text, kind text not null, detail text not null default '',
  event_at timestamptz, due_at timestamptz, done boolean not null default false, reason text, assignee text,
  amount_cents bigint check(amount_cents between 0 and 999999999999), next_step text,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  unique(user_id,source,source_key)
);
create index korlix_rici_leads_owner on public.korlix_rici_leads(user_id,updated_at desc);
create index korlix_rici_leads_email on public.korlix_rici_leads(user_id,email,stage);
create table public.korlix_rici_replies (
  user_id uuid not null references auth.users on delete cascade,
  email text not null, observed_at timestamptz not null default now(),
  primary key(user_id,email)
);
alter table public.korlix_rici_desks enable row level security;
alter table public.korlix_rici_leads enable row level security;
alter table public.korlix_rici_replies enable row level security;
revoke all on public.korlix_rici_desks, public.korlix_rici_leads, public.korlix_rici_replies from public,anon,authenticated;
grant select,insert,update,delete on public.korlix_rici_desks, public.korlix_rici_leads, public.korlix_rici_replies to service_role;

-- Check the current opt-in and connection again at the point of intake.
create function public.korlix_rici_intake(p_actor uuid,p_peer uuid,p_slug text,p_source text,p_key text,p_fields jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  seller uuid; me uuid; brand text; booking text; cfg public.korlix_rici_desks%rowtype;
begin
  if p_actor is null or p_source is null or p_source not in ('social','passport','referral') then return null; end if;
  if p_source='social' then
    select id into me from public.korlix_social_profiles where user_id=p_actor and not suspended;
    select user_id into seller from public.korlix_social_profiles where id=p_peer and not suspended;
    if me is null or seller is null or seller=p_actor or not exists (
      select 1 from public.korlix_social_connections where state='accepted' and
      ((requester=me and recipient=p_peer) or (requester=p_peer and recipient=me)) for share
    ) or exists(select 1 from public.korlix_social_blocks where
      (blocker=me and blocked=p_peer) or (blocker=p_peer and blocked=me))
    then return null; end if;
  else
    select owner_id into seller from public.korlix_directory_businesses where slug=p_slug and state='published';
  end if;
  select * into cfg from public.korlix_rici_desks where user_id=seller and p_source=any(sources) for share;
  if not found or not exists(select 1 from public.user_profiles where id=seller and lower(trim(tier))='enterprise') then return null; end if;
  if p_source='social' then
    if p_fields is not null and p_slug is distinct from cfg.social_slug then return null; end if;
    p_slug:=cfg.social_slug;
  end if;
  select coalesce(b.published->>'name',b.slug),e.slug into brand,booking from public.korlix_directory_businesses b
    left join public.korlix_schedule_events e on e.owner_id=b.owner_id and e.slug=b.published->>'booking_slug' and e.state='published'
    where b.owner_id=seller and b.slug=p_slug and b.state='published' for share of b;
  if not found then return null; end if;
  if p_fields is null then
    return jsonb_build_object('available',true,'slug',p_slug,'name',brand,'booking',booking);
  end if;
  if length(p_key) not between 16 and 100 or (p_fields->>'shared') is distinct from 'true' then return null; end if;
  insert into public.korlix_rici_leads(user_id,source,source_key,person,email,phone,kind,detail)
    values(seller,p_source,p_actor::text||':'||p_key,p_fields->>'name',p_fields->>'email',p_fields->>'phone',p_fields->>'kind',coalesce(p_fields->>'message',''))
    on conflict (user_id,source,source_key) do nothing;
  return jsonb_build_object('received',true);
end $$;
revoke all on function public.korlix_rici_intake(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_rici_intake(uuid,uuid,text,text,text,jsonb) to service_role;
commit;
