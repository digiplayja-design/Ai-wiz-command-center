import {LIVE_MODEL, LIVE_PROTOCOL} from '../voice/gpt_live.mjs';
import policy from '../korlix_astra.cjs';

// Pin an authenticated session to one model. Legacy build acknowledgements
// must keep reporting the actual model those clients verify before speaking.
const {CHAT_MODELS, TEXT_EFFORT: BRAIN_EFFORT} = policy;
export {BRAIN_EFFORT};
export const BRAIN_MODEL = CHAT_MODELS.astra;
export const BRAIN_PROTOCOL = 'astra-6.3-max-v1';
export const BRAIN_LIVE_PROTOCOL = 'rici-live-v1';
const profile = (protocol, family, label, model = CHAT_MODELS[family]) =>
  Object.freeze({protocol, family, model, effort: BRAIN_EFFORT, label});
export const BRAIN_PROFILES = Object.freeze([
  Object.freeze({protocol: BRAIN_LIVE_PROTOCOL, model: 'gpt-realtime-2.1', effort: 'low', label: 'Rici Live Conversation', live: true}),
  Object.freeze({protocol:LIVE_PROTOCOL, model:LIVE_MODEL, effort:null, label:'GPT-Live', live:true, duplex:true}),
  profile(BRAIN_PROTOCOL, 'astra', 'GPT-6.3 Astra Max'),
  profile('sol-6.2-max-v1', 'sol', 'GPT-6.2 Sol Max'),
  profile('terra-6.1-max-v1', 'terra', 'GPT-6.1 Terra Max'),
  profile('luna-6-max-v1', 'luna', 'GPT-6 Luna Max'),
  profile('sol-6.1-max-v1', 'sol', 'GPT-6.1 Sol Max', 'gpt-6.1-sol'),
  profile('astra-max-v1', 'astra', 'GPT-6 Astra Max', 'gpt-6-astra'),
]);
export const profileForProtocol = protocol => BRAIN_PROFILES.find(profile => profile.protocol === protocol) || null;
export const brainProfile = req => profileForProtocol(req.headers?.['x-korlix-brain-voice']);
export const isBrainVoice = req => brainProfile(req) !== null;
export const matchesBrainModel = (actual, expected) => typeof actual === 'string' &&
  (actual === expected || (actual.startsWith(expected + '-') && /^\d{4}-\d{2}-\d{2}$/.test(actual.slice(expected.length + 1))));
