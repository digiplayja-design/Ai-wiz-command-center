import {loadRoster} from './worker/worker.mjs';
import {answer} from './worker/reply.mjs';

// This fixed text is the entire user input. The database must be armed separately.
// An atomic, metered reservation permits one model call across all instances.
export async function preflight({database,env,logger,fetchImpl=globalThis.fetch}) {
  const check=async p_action=>{
    const {data,error}=await database.rpc('korlix_ai_preflight_v1',{p_action});
    return !error && data===true;
  };
  try {
    if (!await check('reserve')) return;
    let state='failed';
    try {
      const agent=(await loadRoster()).get('tech01');
      const apiKey=env.KORLIX_AI_OPENAI_API_KEY || env.OPENAI_API_KEY;
      const response=await answer(agent,[{role:'user', content:'What is one simple check for an app that looks different on a tablet? Give one sentence.'}],{apiKey,fetchImpl});
      if (response.source==='model' && response.reply.startsWith('Rici · AI\n')) state='ok';
    } catch(e) {
      logger.warn?.('AI team readiness check',/^provider_\d{3}$/.test(e.message)?e.message:'unavailable');
    }
    await check(state);
  } catch { logger.warn?.('AI team readiness check unavailable'); }
}
