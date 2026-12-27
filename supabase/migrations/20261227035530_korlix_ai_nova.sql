-- Activate the Nova identity only after deploying a backend that recognizes ops01.
-- Preserve every existing profile, authorization, budget and message.
begin;
set local lock_timeout = '5s';
alter table korlix_ai_private.agents
  drop constraint agents_agent_id_check,
  add constraint agents_agent_id_check check (
    agent_id ~ '^(tech|mkt|rev)(0[1-9]|10)$' or agent_id = 'ops01'
  );
insert into korlix_ai_private.agents(agent_id,handle,name,role,department,bio,greeting)
values (
  'ops01',
  'nova_ai',
  'Nova',
  'AI Workforce Supervisor',
  'Operations',
  'I’m Nova, the AI workforce supervisor. I can suggest a flexible work plan, a checklist or a blank daily report. Keep private employee details out of this chat.',
  'Hi, I’m Nova. Would you like a work plan, an offline checklist or a blank daily report? Please leave out names and private records.'
);
commit;
