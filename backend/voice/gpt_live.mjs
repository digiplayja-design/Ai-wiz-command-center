import voice from './rici_pronunciation.cjs';
import reasoning from '../korlix_astra.cjs';

export const LIVE_MODEL = 'gpt-live-1.1';
export const LIVE_PROTOCOL = 'rici-duplex-v1';
const endpoint = 'https://api.openai.com/v1/live/sessions';
const table = 'korlix_gpt_live_calls';
export const validLiveId = id => typeof id === 'string' && /^live_[a-zA-Z0-9_-]{1,160}$/.test(id);
const unavailable = () => Object.assign(new Error('GPT-Live is temporarily unavailable. Try Live Conversation.'), {statusCode:503});

// A new client must explicitly select this transport. Never send an existing
// Realtime tool session, avatar, or stored context to a different API.
export function requestedDuplex(req) {
  const engine = req.headers?.['x-korlix-voice-engine'];
  const protocol = req.headers?.['x-korlix-brain-voice'];
  if (!engine && protocol !== LIVE_PROTOCOL) return false;
  if (engine !== LIVE_MODEL || (protocol && protocol !== LIVE_PROTOCOL) ||
      (req.headers?.['x-korlix-app'] === 'korlix_brain' && protocol !== LIVE_PROTOCOL) ||
      req.headers?.['x-korlix-rici-avatar'] || req.headers?.['x-korlix-video-meter'] ||
      (req.headers?.['x-korlix-live-convo-agent'] || 'general') !== 'general' ||
      Object.keys(req.query || {}).length || req.korlixAutoEmailVoice)
    throw Object.assign(new Error('Choose one voice mode.'),{statusCode:400});
  return true;
}

export async function closeLive(id,apiKey,fetchImpl=fetch) {
  if (!validLiveId(id)) throw unavailable();
  const response=await fetchImpl(endpoint+'/'+id+'/hangup',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+apiKey}});
  await response.body?.cancel();
  if (!response.ok && ![404,409,410].includes(response.status)) throw unavailable();
}

export async function connectLive({sdp,apiKey,safetyIdentifier,fetchImpl=fetch}) {
  if (!apiKey || typeof sdp !== 'string' || sdp.length>128000 || !/^v=0\r?\n/.test(sdp) ||
      !/^m=audio /m.test(sdp) || !/^a=fingerprint:/m.test(sdp)) throw unavailable();
  const response = await fetchImpl(endpoint, {
    method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey,'OpenAI-Safety-Identifier':safetyIdentifier},
    body:JSON.stringify({
      session:{model:LIVE_MODEL,store:false,audio:{output:{voice:'marin'}},
        instructions:voice.riciRealtimeInstructions(
          'You are Rici from Korlix. Listen while speaking and respond naturally and briefly in the language the caller uses. Delegate complex questions for reasoning. In this conversation you cannot access account records, save memories or perform actions. Suggest Live Conversation for these features.'),
        delegation:{type:'responses',responses:{model:reasoning.CHAT_MODELS.sol,reasoning:{effort:'low'},
          max_output_tokens:4096,instructions:'Return a concise answer for spoken delivery. No tools or account access are available.'}}},
      transport:{type:'webrtc',sdp},
    }),
  });
  if (!response.ok) {await response.body?.cancel();throw unavailable();}
  const result=await response.json(),id=result.session?.id;
  if (!validLiveId(id)) throw unavailable();
  if (result.transport?.type!=='webrtc' || typeof result.transport.sdp!=='string' || !result.transport.sdp.startsWith('v=')) {
    await closeLive(id,apiKey,fetchImpl);
    throw unavailable();
  }
  return {id,sdp:result.transport.sdp};
}

// The Hub keeps the same allowance and account checks. A durable short lease
// lets another instance end an abandoned call even after a process restart.
export function createHubLiveCalls({database,apiKey,fetchImpl=fetch,clock=Date.now,autoStart=true}) {
  const now=()=>new Date(clock()).toISOString();
  const stale=()=>new Date(clock()-45000).toISOString();
  const checked=async query=>{const {data,error}=await query;if(error)throw unavailable();return data;};
  async function start({sessionId,userId,limits,maxSeconds},id) {
    const cap=Math.min(Number(maxSeconds),Number(limits?.maxSessionSeconds));
    if (!database || !validLiveId(id) || !Number.isSafeInteger(cap) || cap<=0) throw unavailable();
    await checked(database.from(table).insert({session_id:sessionId,user_id:userId,provider_id:id,
      expires_at:new Date(clock()+cap*1000).toISOString()}));
  }
  async function terminate(row) {
    await closeLive(row.provider_id,apiKey(),fetchImpl);
    await checked(database.from(table).delete().eq('session_id',row.session_id).eq('user_id',row.user_id));
  }
  async function report(userId,sessionId,end) {
    if (!database) throw unavailable();
    const owned=query=>query.eq('session_id',sessionId).eq('user_id',userId);
    if (!end) {
      const updated=await checked(owned(database.from(table).update({last_seen_at:now()}))
        .gt('expires_at',now()).gt('last_seen_at',stale()).select('session_id').maybeSingle());
      if (updated) return;
    }
    const row=await checked(owned(database.from(table).select('*')).maybeSingle());
    if (row) await terminate(row);
    if (!end) throw unavailable();
  }
  let running=false;
  async function tick(){
    if (!database || running) return;
    running=true;
    try {
      const rows=await checked(database.from(table).select('*')
        .or('expires_at.lte.'+now()+',last_seen_at.lte.'+stale()).limit(50));
      await Promise.allSettled(rows.map(terminate));
    } catch {console.warn('GPT_LIVE_CLEANUP_RETRY');}
    finally {running=false;}
  }
  const timer=autoStart&&database?setInterval(()=>void tick(),10000):null;
  timer?.unref();
  return {start,report,tick,stop:()=>clearInterval(timer)};
}
