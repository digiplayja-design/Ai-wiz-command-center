// Use this pump OR the standalone polling process. No action on import.
import {readFileSync} from 'node:fs';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {indexRoster} from './reply.mjs';
import {createDispatcher} from './worker.mjs';

const off = Object.freeze({ready: false, wake() {}});
const report = (logger, code) => {
  try { logger?.warn?.('[korlix-ai] ' + code); } catch { /* logging cannot block the host */ }
};

export function buildPump({
  database, env = process.env, logger = console, autoStart = true,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    if (env?.KORLIX_AI_ENABLED !== 'true') return off;
    const apiKey = env.KORLIX_AI_OPENAI_API_KEY || env.OPENAI_API_KEY;
    if (typeof database?.rpc !== 'function' || typeof fetchImpl !== 'function'
        || typeof apiKey !== 'string' || !/^sk-[\w-]{12,}$/.test(apiKey)) {
      report(logger, 'missing_configuration');
      return off;
    }
    const roster = indexRoster(JSON.parse(readFileSync(new URL('../roster.json',import.meta.url),'utf8')));
    const rpc = async (p_action, p_data) => {
      const query = database.rpc('korlix_ai_worker_v1', {p_action, p_data});
      const result = await (typeof query?.abortSignal === 'function'
        ? query.abortSignal(AbortSignal.timeout(10000)) : query);
      if (result?.error || !result || !Object.hasOwn(result,'data')) throw Error('database_failure');
      return result.data;
    };
    const {tick} = createDispatcher({rpc, roster, apiKey, fetchImpl});
    let current = null;
    let again = false;
    async function drain() {
      try {
        do {
          again = false;
          const result = await tick();
          if (result.event === 'failed') {
            report(logger, result.reason);
            // Release the event loop and let a timer or another send resume.
            break;
          }
          if (result.event !== 'idle') {
            again = true;
            await yieldTurn();
          }
        } while (again);
      } catch {
        report(logger, 'queue_unavailable');
      } finally {
        current = null;
      }
    }
    function wake() {
      again = true;
      // A shared promise coalesces same-tick sends and wakes during an empty poll.
      current ??= Promise.resolve().then(drain);
      return current;
    }
    if (autoStart) {
      setInterval(wake, 60000).unref();
      void wake();
    }
    return {ready: true, wake};
  } catch {
    report(logger, 'initialization_failed');
    return off;
  }
}
