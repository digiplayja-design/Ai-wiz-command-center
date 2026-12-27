import {readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {answer, indexRoster, MODEL} from './reply.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const rpcName = '/rest/v1/rpc/korlix_ai_worker_v1';
const safeCode = e => /^(?:db_\d{3}|provider_\d{3}|incomplete_reply|invalid_turn|invalid_claim|unknown_agent|empty_reply|invalid_ack)$/.test(e?.message) ? e.message : 'transport_failure';

export async function loadRoster() {
  return indexRoster(JSON.parse(await readFile(new URL('../roster.json', import.meta.url), 'utf8')));
}

export function config(env) {
  if (env.KORLIX_AI_ENABLED !== 'true') throw Error('disabled');
  const base = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '';
  const apiKey = env.OPENAI_API_KEY || '';
  const idle = Number(env.KORLIX_AI_IDLE_MS || '5000');
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(base)) throw Error('bad_database_host');
  if (!/^sb_secret_[\w-]{12,}$/.test(key) && !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key))
    throw Error('bad_database_secret');
  if (!/^sk-[\w-]{12,}$/.test(apiKey) || apiKey === key) throw Error('bad_model_secret');
  if (!Number.isSafeInteger(idle) || idle < 1000 || idle > 60000) throw Error('bad_poll_interval');
  return {base, key, apiKey, idle};
}

export function createWorker({base, key, apiKey}, roster, fetchImpl = globalThis.fetch) {
  const headers = {'Content-Type': 'application/json', apikey: key};
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  async function rpc(p_action, p_data) {
    const result = await fetchImpl(base + rpcName, {
      method: 'POST', redirect: 'error', headers, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({p_action, p_data})
    });
    if (!result.ok) throw Error('db_' + result.status);
    const raw = await result.text();
    // PostgREST can encode SQL NULL as an empty response.
    return raw.length ? JSON.parse(raw) : null;
  }

  return createDispatcher({rpc, roster, apiKey, fetchImpl});
}

// Shared by the standalone worker and the optional in-process pump.
export function createDispatcher({rpc, roster, apiKey, fetchImpl}) {
  // While the network is ambiguous, retry only a write tied to the same
  // job and lease. Never issue a second model call within a claim.
  async function settle(action, data) {
    for (let attempt = 1; attempt <= 3; ++attempt) {
      try {
        const ack = await rpc(action, data);
        if (typeof ack?.ok !== 'boolean') throw Error('invalid_ack');
        return ack.ok;
      } catch (err) {
        if (attempt === 3 || /^db_4(?!29)/.test(safeCode(err))) throw err;
        await sleep(250 * attempt);
      }
    }
  }

  async function tick() {
    const job = await rpc('claim', {});
    if (job === null) return {event: 'idle'};
    const {job_id, lease_token, agent_id, messages} = job;
    if (!uuid.test(job_id) || !uuid.test(lease_token) || typeof job_id !== 'string' || typeof lease_token !== 'string')
      throw Error('invalid_claim');
    const identity = {job_id, lease_token};
    let result;
    try {
      const agent = roster.get(agent_id);
      if (!agent) throw Error('unknown_agent');
      result = await answer(agent, messages, {apiKey, fetchImpl});
    } catch (error) {
      const reason = safeCode(error);
      const retryable = /^(?:provider_(?:408|429|5\d\d)|transport_failure|empty_reply|incomplete_reply)$/.test(reason);
      const accepted = await settle('fail', {...identity, retryable});
      return {event: accepted ? 'failed' : 'lease_lost', reason};
    }
    const accepted = await settle('complete', {...identity, content: result.reply});
    return {event: accepted ? 'answered' : 'lease_lost', source: result.source};
  }
  return {tick};
}

const log = fields => console.log(JSON.stringify({at: new Date().toISOString(), ...fields}));
async function main() {
  const roster = await loadRoster();
  if (process.argv.slice(2).join(' ') === '--check') {
    log({event: 'roster_validated_offline', agents: roster.size, model: MODEL});
    return;
  }
  if (process.argv.length > 2) throw Error('unknown_option');
  const settings = config(process.env);
  const worker = createWorker(settings, roster);
  const stop = new AbortController();
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => stop.abort());
  log({event: 'starting', agents: roster.size, model: MODEL});
  let failures = 0;
  let heartbeat = 0;
  while (!stop.signal.aborted) {
    let result;
    try { result = await worker.tick(); }
    catch (e) { result = {event: 'rpc_error', reason: safeCode(e)}; }
    if (result.event !== 'idle') log(result);
    if (Date.now() - heartbeat >= 300000) {
      log({event: 'heartbeat', poll: result.event});
      heartbeat = Date.now();
    }
    const unhealthy = result.event === 'rpc_error' || result.event === 'failed';
    failures = unhealthy ? Math.min(failures + 1, 6) : 0;
    const wait = unhealthy ? Math.min(60000, 1000 * 2 ** failures)
      : result.event === 'idle' ? settings.idle : 200;
    await sleep(wait, null, {signal: stop.signal}).catch(e => {
      if (e.name !== 'AbortError') throw e;
    });
  }
  log({event: 'stopped'});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const reason = /^(?:bad_(?:database_host|database_secret|model_secret|poll_interval|roster|identity)|unknown_option|disabled)$/.test(error.message)
      ? error.message : 'startup_failed';
    log({event: 'halted', reason});
    process.exitCode = 1;
  });
}
