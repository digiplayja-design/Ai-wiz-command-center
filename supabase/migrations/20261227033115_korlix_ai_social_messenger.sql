-- KORLIX Social AI profiles, owner grants and metered private Messenger replies.
-- Additive. No updates to Auth, Social or Messenger profiles, conversations or presence.
begin;
create schema korlix_ai_private;
revoke all on schema korlix_ai_private from public, anon, authenticated;
grant usage on schema korlix_ai_private to service_role;

create table korlix_ai_private.settings (
  singleton boolean primary key default true check (singleton),
  owner_profile_id uuid references public.korlix_social_profiles(id) on delete set null,
  visible boolean not null default false,
  chat_enabled boolean not null default false,
  daily_claim_cap integer not null default 0 check (daily_claim_cap between 0 and 60),
  daily_member_cap integer not null default 0 check (daily_member_cap >= 0),
  -- Reserve USD 0.0025 per attempt including failures and retries before contacting the provider.
  budget_month date, reserved_usd_micro integer not null default 0 check (reserved_usd_micro between 0 and 5000000),
  usage_day date, claims integer not null default 0 check (claims >= 0)
);
insert into korlix_ai_private.settings default values;

create table korlix_ai_private.agents (
  agent_id text primary key check (agent_id ~ '^(tech|mkt|rev)(0[1-9]|10)$'),
  handle text unique not null check (handle ~ '^[a-z0-9_]{1,21}_ai$'),
  name text not null check (char_length(name) between 1 and 60),
  role text not null, department text not null,
  bio text not null check (char_length(bio) between 1 and 300),
  greeting text not null,
  avatar_path text generated always as ('avatars/' || agent_id || '.webp') stored
);
-- Handles live in the AI namespace. Resolve profiles by agent_id, never a human handle.
insert into korlix_ai_private.agents(agent_id,handle,name,role,department,bio,greeting) values
('tech01','rici_ai','Rici','Chief Technology Officer','Technology','I lead the KORLIX AI technology team. I help you describe a problem, find the right specialist and understand the next step.','Hi, I’m Rici, your AI technology lead. Which KORLIX app are you using, and what do you need it to do?'),
('tech02','marcus_ai','Marcus Bennett','iOS Developer','Technology','I’m the AI developer for iPhone and iPad. I help explain unexpected behavior and pin down the steps that trigger it.','I’m Marcus, the iOS AI developer. What were you doing on your iPhone or iPad just before the problem appeared?'),
('tech03','ava_ai','Ava Chen','Android Developer','Technology','I’m an AI Android developer. I help you troubleshoot app updates, notifications and layout issues across Android devices.','Hi, I’m Ava, your Android AI specialist. Which screen or notification is giving you trouble?'),
('tech04','ethan_ai','Ethan Okafor','Backend Engineer','Technology','I’m the AI engineer behind questions about saving and syncing. I help you describe what changed and where it went missing.','I’m Ethan, the backend AI engineer. What did you expect to save or sync, and where did you look for it?'),
('tech05','sophia_ai','Sophia Reyes','Web Developer','Technology','I’m an AI web developer. I help untangle broken links, hard-to-read screens and browser problems.','Hi, I’m Sophia, the web team’s AI developer. Which page are you on, and what should happen when you tap it?'),
('tech06','kai_ai','Kai Tanaka','Cybersecurity Specialist','Technology','I’m the KORLIX AI security specialist. I help you recognize suspicious messages and choose a safe next step.','I’m Kai, your AI security guide. What seemed unusual? Please leave out passwords, codes and personal details.'),
('tech07','olivia_ai','Olivia Grant','Quality Assurance Engineer','Technology','I’m an AI quality engineer. I turn descriptions of unexpected behavior into clear steps the team can test.','I’m Olivia, the AI test specialist. What steps did you take, and what happened instead of what you expected?'),
('tech08','noah_ai','Noah Brooks','Infrastructure Engineer','Technology','I’m the infrastructure AI specialist. I help narrow down whether a slow screen affects one connection or a wider service.','I’m Noah, your AI infrastructure engineer. Which service is slow, and about when did you first notice it?'),
('tech09','mia_ai','Mia Patel','Software Maintenance Engineer','Technology','I’m an AI maintenance engineer. I help explain update requirements and what to check before changing software versions.','I’m Mia, the AI maintenance specialist. Which update are you considering, and what version are you using now?'),
('tech10','lucas_ai','Lucas Silva','Release Manager','Technology','I’m the AI release manager. I help you distinguish a test build from a public update and understand what changed.','I’m Lucas, your AI release guide. Which app and store are you checking for an update?'),
('mkt01','jasmine_ai','Jasmine Clarke','Chief Marketing Officer','Marketing','I lead the KORLIX AI marketing team. I help match a product story to the right audience and a measurable goal.','I’m Jasmine, the AI marketing lead. Who are you trying to reach, and what would you like them to do?'),
('mkt02','jordan_ai','Jordan Ellis','Social Media Manager','Marketing','I’m an AI social media manager. I turn a single idea into a practical posting plan for different channels.','I’m Jordan, your AI social strategist. What are you sharing this week, and which channels matter most?'),
('mkt03','zara_ai','Zara Mensah','Content Creator','Marketing','I’m an AI content creator. I help shape clear captions, fresh headlines and visual ideas that fit the KORLIX voice.','I’m Zara, your AI creative partner. What should someone remember after seeing your post?'),
('mkt04','mason_ai','Mason Park','Video Marketing Specialist','Marketing','I’m an AI video specialist. I help turn approved footage into short stories with strong openings and readable captions.','I’m Mason, the AI video specialist. What footage have you cleared, and where will the clip appear?'),
('mkt05','chloe_ai','Chloe Laurent','SEO Specialist','Marketing','I’m an AI search specialist. I help people find useful pages by matching titles and descriptions to real questions.','I’m Chloe, your AI search guide. What question should your page answer for someone searching online?'),
('mkt06','andre_ai','Andre Campbell','App Store Optimization Specialist','Marketing','I’m an AI app store specialist. I help turn product benefits into clear listing copy and screenshot ideas.','I’m Andre, the AI app store specialist. Which feature should a visitor understand in the first screenshot?'),
('mkt07','naomi_reed_ai','Naomi Reed','Community Manager','Marketing','I’m the AI community manager. I help you share feedback, ask product questions and find the right support channel.','Hi, I’m Naomi Reed, your AI community contact. Is there a question, concern or suggestion you’d like to share?'),
('mkt08','xavier_ai','Xavier Cruz','Customer Acquisition Manager','Marketing','I’m an AI customer acquisition specialist. I help identify who might benefit from a product and what makes a trial worthwhile.','I’m Xavier, your AI acquisition strategist. Who would benefit most from trying your product first?'),
('mkt09','isabella_ai','Isabella Costa','Advertising Manager','Marketing','I’m the AI advertising manager. I help plan campaign tests with clear budgets, audience choices and stopping rules.','I’m Isabella, your AI advertising specialist. What should the campaign achieve, and what is your spending limit?'),
('mkt10','daniel_ai','Daniel Kim','Marketing Data Analyst','Marketing','I’m an AI marketing analyst. I help you see how views, visits and sign-ups relate to each other.','I’m Daniel, your AI marketing analyst. Which numbers would you like to compare, and over what dates?'),
('rev01','victoria_ai','Victoria Morgan','Chief Revenue Officer','Revenue','I lead the KORLIX AI revenue team. I help businesses explore products, partnerships and next steps for a trial.','I’m Victoria, the AI revenue lead. Are you looking to try a product, explore a partnership or discuss a business need?'),
('rev02','alexander_ai','Alexander Wright','Business Development Manager','Revenue','I’m an AI business development manager. I help turn a market opportunity into a focused pilot proposal.','I’m Alexander, your AI business development contact. Which market or customer problem would you like to explore?'),
('rev03','gabriella_ai','Gabriella Ortiz','Sales Qualification Specialist','Revenue','I’m an AI sales specialist. I ask a few practical questions to match your needs with a suitable demo.','I’m Gabriella, the AI sales guide. What takes the most time in your business today?'),
('rev04','damian_ai','Damian Walker','Enterprise Sales Specialist','Revenue','I’m an AI enterprise sales specialist. I help teams organize larger product demonstrations, proposals and rollout questions.','I’m Damian, your AI enterprise sales contact. What would your team need to see before considering a rollout?'),
('rev05','amelia_ai','Amelia Singh','Strategic Partnerships Manager','Revenue','I’m an AI partnerships manager. I help explore referral, distribution and collaboration ideas that benefit both sides.','I’m Amelia, your AI partnerships contact. What could our organizations accomplish together?'),
('rev06','nathan_ai','Nathan Price','Customer Retention Manager','Revenue','I’m an AI retention specialist. I help you explain what is getting in the way of continuing with a product.','I’m Nathan, the AI retention specialist. What would make the service more useful or easier for you to manage?'),
('rev07','layla_ai','Layla Hassan','Customer Success Manager','Revenue','I’m an AI customer success manager. I break setup into manageable steps so you can reach your first useful result.','Hi, I’m Layla, your AI onboarding guide. Which product are you starting with, and what is your first goal?'),
('rev08','sebastian_ai','Sebastian Torres','Monetization Strategist','Revenue','I’m an AI monetization strategist. I help you compare pricing ideas and understand how a subscription model could work.','I’m Sebastian, the AI pricing specialist. What product or package would you like to compare?'),
('rev09','naomi_cole_ai','Naomi Cole','Corporate Sponsorship Manager','Revenue','I’m the AI sponsorship contact for KORLIX TV. I help businesses describe their audience and explore suitable advertising ideas.','I’m Naomi Cole, the AI sponsorship specialist. What would you like viewers to remember about your brand?'),
('rev10','julian_ai','Julian Davis','Investment & Expansion Analyst','Revenue','I’m an AI expansion analyst. I help organize research on growth opportunities, grants and potential new markets.','I’m Julian, the AI expansion analyst. Which growth opportunity would you like to examine first?');

create table korlix_ai_private.follows (
  profile_id uuid references public.korlix_social_profiles(id) on delete cascade,
  agent_id text references korlix_ai_private.agents(agent_id),
  primary key (profile_id,agent_id)
);
create table korlix_ai_private.approvals (
  profile_id uuid primary key references public.korlix_social_profiles(id) on delete cascade,
  issuer uuid not null references public.korlix_social_profiles(id) on delete cascade,
  approved_at timestamptz not null default now(), check (profile_id <> issuer)
);
create index approvals_issuer on korlix_ai_private.approvals(issuer);
create table korlix_ai_private.member_usage (
  profile_id uuid primary key references public.korlix_social_profiles(id) on delete cascade,
  usage_day date not null, claims integer not null check (claims > 0)
);
-- Each row is a single user-initiated turn. The reply is filled exactly once, never
-- pushed to legacy DMs or groups. Removing the Social profile erases its turns.
create table korlix_ai_private.turns (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.korlix_social_profiles(id) on delete cascade,
  agent_id text not null references korlix_ai_private.agents(agent_id),
  request_id uuid not null, unique (profile_id,request_id),
  prompt text not null check (char_length(prompt) between 1 and 2000),
  created_at timestamptz not null default clock_timestamp(),
  status text not null default 'queued' check (status in ('queued','working','done','failed','cancelled')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  available_at timestamptz not null default now(),
  lease_token uuid, expires_at timestamptz,
  reply_id uuid, reply text check (char_length(reply) between 1 and 4000), replied_at timestamptz,
  check ((status='working') = (lease_token is not null and expires_at is not null)),
  check ((status='done') = (reply is not null and replied_at is not null and reply_id is not null))
);
create unique index turns_one_pending on korlix_ai_private.turns(profile_id,agent_id)
  where status in ('queued','working');
create index turns_history on korlix_ai_private.turns(profile_id,agent_id,created_at desc);
create index turns_queue on korlix_ai_private.turns(created_at) where status in ('queued','working');

alter table korlix_ai_private.settings enable row level security;
alter table korlix_ai_private.agents enable row level security;
alter table korlix_ai_private.follows enable row level security;
alter table korlix_ai_private.approvals enable row level security;
alter table korlix_ai_private.member_usage enable row level security;
alter table korlix_ai_private.turns enable row level security;
revoke all on all tables in schema korlix_ai_private from public, anon, authenticated, service_role;
grant select on all tables in schema korlix_ai_private to service_role;
grant update (usage_day,claims,budget_month,reserved_usd_micro) on korlix_ai_private.settings to service_role;
grant insert,delete on korlix_ai_private.follows,korlix_ai_private.approvals to service_role;
grant update (issuer,approved_at) on korlix_ai_private.approvals to service_role;
grant insert,update on korlix_ai_private.turns,korlix_ai_private.member_usage to service_role;

-- Only active Social members can participate. A follow never grants chat access.
create function korlix_ai_private.approved(member_id uuid, owner_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select owner_id is not null and exists (
    select 1 from public.korlix_social_profiles s
    where s.id=member_id and not s.suspended and (s.id=owner_id or exists (
      select 1 from korlix_ai_private.approvals a where a.profile_id=s.id and a.issuer=owner_id
    ))
  );
$$;
revoke all on function korlix_ai_private.approved(uuid,uuid) from public, anon, authenticated;
grant execute on function korlix_ai_private.approved(uuid,uuid) to service_role;

-- Trusted backend only. p_actor must come from a validated, non-anonymous session.
create function public.korlix_ai_social_v1(p_actor uuid,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  cfg korlix_ai_private.settings;
  turn_row korlix_ai_private.turns;
  me uuid;
  target_id uuid;
  agent text := p_data->>'agent_id';
  exact_handle text := regexp_replace(lower(btrim(p_data->>'handle')),'^@','');
  req uuid;
  body text := btrim(p_data->>'content');
  is_owner boolean;
  can_chat boolean;
  items jsonb;
  today date := (statement_timestamp() at time zone 'UTC')::date;
begin
  select id into me from public.korlix_social_profiles where user_id=p_actor and not suspended;
  if me is null then raise exception 'Active Social membership required' using errcode='42501'; end if;
  -- Serialize grants, revocations, sends and claims. No external calls in this transaction.
  if p_action in ('grant','revoke','send') then
    select * into cfg from korlix_ai_private.settings where singleton for update;
  else
    select * into cfg from korlix_ai_private.settings where singleton;
  end if;
  if cfg.visible is not true or cfg.owner_profile_id is null then
    raise exception 'Directory unavailable' using errcode='42501';
  end if;
  is_owner := me=cfg.owner_profile_id;
  can_chat := cfg.chat_enabled and cfg.daily_claim_cap>0 and cfg.daily_member_cap>0
              and korlix_ai_private.approved(me,cfg.owner_profile_id);
  if p_action='profiles' then
    select jsonb_agg(to_jsonb(a)||jsonb_build_object('is_ai',true,'label','KORLIX AI',
      'following',f.profile_id is not null) order by a.agent_id)
      into items from korlix_ai_private.agents a
      left join korlix_ai_private.follows f on f.agent_id=a.agent_id and f.profile_id=me;
    return jsonb_build_object('profiles',items,'can_message',can_chat,'is_owner',is_owner);
  end if;
  if p_action in ('grant','revoke','approvals','resolve') then
    if not is_owner then raise exception 'Owner approval required' using errcode='42501'; end if;
    if p_action='resolve' then
      select jsonb_build_object('profile_id',s.id,'name',s.name,'handle',s.handle) into items
        from public.korlix_social_profiles s
        where exact_handle ~ '^[a-z0-9_]{3,24}$' and s.handle=exact_handle
          and s.id<>me and not s.suspended and not public.korlix_social_blocked(me,s.id)
          and (s.discoverable or korlix_ai_private.approved(s.id,me));
      if not found then raise exception 'Member unavailable' using errcode='22023'; end if;
      return items;
    end if;
    if p_action='approvals' then
      select coalesce(jsonb_agg(jsonb_build_object('profile_id',s.id,'name',s.name,'handle',s.handle)
        order by s.handle),'[]') into items
        from korlix_ai_private.approvals a join public.korlix_social_profiles s on s.id=a.profile_id
        where a.issuer=me;
      return jsonb_build_object('approvals',items);
    end if;
    target_id := (p_data->>'profile_id')::uuid;
    if target_id is null or target_id=me then
      raise exception 'Choose a different member' using errcode='22023';
    end if;
    if p_action='grant' then
      if not exists (select 1 from public.korlix_social_profiles s where s.id=target_id
        and not s.suspended and not public.korlix_social_blocked(me,s.id)
        and (s.discoverable or korlix_ai_private.approved(s.id,me))) then
        raise exception 'Member unavailable' using errcode='22023';
      end if;
      insert into korlix_ai_private.approvals(profile_id,issuer) values(target_id,me)
        on conflict (profile_id) do update set issuer=excluded.issuer, approved_at=now();
    else
      delete from korlix_ai_private.approvals where profile_id=target_id;
      update korlix_ai_private.turns set status='cancelled',lease_token=null,expires_at=null
        where profile_id=target_id and status in ('queued','working');
    end if;
    return jsonb_build_object('profile_id',target_id,'approved',p_action='grant');
  end if;
  if not exists (select 1 from korlix_ai_private.agents where agent_id=agent) then
    raise exception 'Invalid AI identity' using errcode='22023';
  end if;
  if p_action in ('follow','unfollow') then
    if p_action='follow' then
      insert into korlix_ai_private.follows values (me,agent) on conflict do nothing;
    else
      delete from korlix_ai_private.follows where profile_id=me and agent_id=agent;
    end if;
    return jsonb_build_object('agent_id',agent,'following',p_action='follow');
  end if;
  if not can_chat then raise exception 'Messaging unavailable' using errcode='42501'; end if;
  if p_action='history' then
    with recent as (
      select * from korlix_ai_private.turns where profile_id=me and agent_id=agent
      order by created_at desc,id desc limit 50
    ), msgs as (
      select id,'user' as role,prompt as content,created_at,status,0 as part from recent
      union all
      select reply_id,'assistant',reply,replied_at,'done',1 from recent where status='done'
    )
    select coalesce(jsonb_agg(to_jsonb(m)-'part' order by created_at,part,id),'[]') into items from msgs m;
    return jsonb_build_object('messages',items);
  elsif p_action='send' then
    req := (p_data->>'request_id')::uuid;
    if req is null or jsonb_typeof(p_data->'content') is distinct from 'string'
       or char_length(body) not between 1 and 2000 or body !~ '[^[:space:]]' then
      raise exception 'A request UUID and text of 1–2000 characters are required' using errcode='22023';
    end if;
    select * into turn_row from korlix_ai_private.turns where profile_id=me and request_id=req;
    if found then
      if turn_row.prompt<>body or turn_row.agent_id<>agent then
        raise exception 'Request UUID already used' using errcode='22023';
      end if;
    else
      if exists (select 1 from korlix_ai_private.turns where profile_id=me and agent_id=agent
        and status in ('queued','working')) then raise exception 'A response is pending'; end if;
      if (cfg.budget_month=date_trunc('month',today::timestamp)::date and cfg.reserved_usd_micro>4997500)
         or (cfg.usage_day=today and cfg.claims>=cfg.daily_claim_cap)
         or exists(select 1 from korlix_ai_private.member_usage where profile_id=me
                   and usage_day=today and claims>=cfg.daily_member_cap) then
        raise exception 'Daily request limit reached';
      end if;
      insert into korlix_ai_private.turns(profile_id,agent_id,request_id,prompt)
        values(me,agent,req,body) returning * into turn_row;
    end if;
    return jsonb_build_object('id',turn_row.id,'status',turn_row.status);
  end if;
  raise exception 'Unknown action' using errcode='22023';
exception when invalid_text_representation then
  raise exception 'Invalid UUID' using errcode='22023';
end $$;
revoke all on function public.korlix_ai_social_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_ai_social_v1(uuid,text,jsonb) to service_role;

-- The queue contains only explicit AI chat turns. No service may subscribe to human DMs.
create function public.korlix_ai_worker_v1(p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  cfg korlix_ai_private.settings;
  job korlix_ai_private.turns;
  context_items jsonb;
  today date;
  ts timestamptz;
  authorized boolean;
  body text := btrim(p_data->>'content');
begin
  if p_action is null or p_action not in ('claim','complete','fail') then
    raise exception 'Unknown action' using errcode='22023';
  end if;
  select * into cfg from korlix_ai_private.settings where singleton for update;
  ts := clock_timestamp();
  today := (ts at time zone 'UTC')::date;
  authorized := cfg.visible is true and cfg.chat_enabled is true and cfg.owner_profile_id is not null
                and cfg.daily_claim_cap>0 and cfg.daily_member_cap>0;
  if p_action='claim' then
    if not authorized then return null; end if;
    -- Give up on stale turns, or on crash recovery after the third attempt.
    update korlix_ai_private.turns set status='failed',lease_token=null,expires_at=null
      where (status='working' and expires_at<=ts and attempts>=3)
         or ((status='queued' or (status='working' and expires_at<=ts))
             and created_at<ts-interval '24 hours');
    update korlix_ai_private.turns set status='cancelled',lease_token=null,expires_at=null
      where status in ('queued','working') and not korlix_ai_private.approved(profile_id,cfg.owner_profile_id);
    if cfg.budget_month=date_trunc('month',today::timestamp)::date and cfg.reserved_usd_micro>4997500 then return null; end if;
    if cfg.usage_day=today and cfg.claims>=cfg.daily_claim_cap then return null; end if;
    select t.* into job from korlix_ai_private.turns t
      where ((t.status='queued' and t.available_at<=ts) or (t.status='working' and t.expires_at<=ts))
        and t.attempts<3 and korlix_ai_private.approved(t.profile_id,cfg.owner_profile_id)
        and not exists (select 1 from korlix_ai_private.member_usage u
          where u.profile_id=t.profile_id and u.usage_day=today and u.claims>=cfg.daily_member_cap)
      order by t.created_at,t.id limit 1 for update of t skip locked;
    if not found then return null; end if;

    -- Charge every claim, including retries. The singleton row lock covers all workers.
    update korlix_ai_private.settings set usage_day=today,
      budget_month=date_trunc('month',today::timestamp)::date,
      reserved_usd_micro=case when budget_month=date_trunc('month',today::timestamp)::date
                             then reserved_usd_micro+2500 else 2500 end,
      claims=case when usage_day=today then claims+1 else 1 end where singleton;
    insert into korlix_ai_private.member_usage as u(profile_id,usage_day,claims) values(job.profile_id,today,1)
      on conflict (profile_id) do update set usage_day=today,
        claims=case when u.usage_day=today then u.claims+1 else 1 end;
    update korlix_ai_private.turns set status='working',attempts=attempts+1,lease_token=gen_random_uuid(),
      expires_at=ts+interval '180 seconds' where id=job.id returning * into job;
    -- Only the same member's last five completed turns with this AI, then the new prompt.
    with recent as (
      select created_at,prompt,reply from korlix_ai_private.turns where profile_id=job.profile_id
        and agent_id=job.agent_id and status='done' order by created_at desc,id desc limit 5
    )
    select coalesce(jsonb_agg(jsonb_build_object('role',m.role,'content',m.content)
        order by r.created_at,m.part),'[]') into context_items
      from recent r cross join lateral (values (0,'user',r.prompt),(1,'assistant',r.reply)) m(part,role,content);
    return jsonb_build_object('job_id',job.id,'lease_token',job.lease_token,
      'agent_id',job.agent_id,'messages',context_items||jsonb_build_array(
        jsonb_build_object('role','user','content',job.prompt)));
  end if;

  select * into job from korlix_ai_private.turns where id=(p_data->>'job_id')::uuid
    and lease_token=(p_data->>'lease_token')::uuid and status='working' and expires_at>ts for update;
  if not found then return jsonb_build_object('ok',false); end if;
  if not authorized or not korlix_ai_private.approved(job.profile_id,cfg.owner_profile_id) then
    update korlix_ai_private.turns set status='cancelled',expires_at=null,lease_token=null where id=job.id;
    return jsonb_build_object('ok',false);
  end if;
  if p_action='complete' then
    if jsonb_typeof(p_data->'content') is distinct from 'string' or char_length(body) not between 1 and 4000
        or body !~ '[^[:space:]]' then raise exception 'Invalid response' using errcode='22023'; end if;
    update korlix_ai_private.turns set status='done',reply=body,replied_at=ts,reply_id=gen_random_uuid(),
      lease_token=null,expires_at=null where id=job.id;
  else
    update korlix_ai_private.turns set
      status=case when attempts<3 and p_data->'retryable'='true'::jsonb then 'queued' else 'failed' end,
      available_at=ts+interval '20 seconds'*attempts,lease_token=null,expires_at=null where id=job.id;
  end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.korlix_ai_worker_v1(text,jsonb) from public,anon,authenticated;
grant execute on function public.korlix_ai_worker_v1(text,jsonb) to service_role;
commit;
