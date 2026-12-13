-- Permit a Live WebRTC ID alongside a Realtime call ID. Preserve the deployed
-- allowance logic and grants. Abort unless the expected guard occurs once.
do $migration$
declare
  definition text := pg_get_functiondef('public.korlix_brain_billing_command(uuid,text,jsonb)'::regprocedure);
  previous text := '^rtc_[a-zA-Z0-9_-]{1,160}$';
  revised text := '^(rtc|live)_[a-zA-Z0-9_-]{1,160}$';
begin
  if position(revised in definition) = 0 then
    if cardinality(string_to_array(definition,previous)) <> 2 then
      raise exception 'Unexpected Brain voice session validation';
    end if;
    execute replace(definition,previous,revised);
  end if;
end
$migration$;

-- Only Hub sessions use this short-lived binding. Paid Brain sessions already
-- have a durable call ID, heartbeat and retry worker. No transcripts or audio.
create table public.korlix_gpt_live_calls (
  session_id uuid primary key references public.korlix_live_convo_sessions(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_id text not null unique check (provider_id ~ '^live_[a-zA-Z0-9_-]{1,160}$'),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now()
);
alter table public.korlix_gpt_live_calls enable row level security;
revoke all on table public.korlix_gpt_live_calls from public,anon,authenticated;
grant select,insert,update,delete on table public.korlix_gpt_live_calls to service_role;
create index korlix_live_heartbeat_idx on public.korlix_gpt_live_calls(last_seen_at);
