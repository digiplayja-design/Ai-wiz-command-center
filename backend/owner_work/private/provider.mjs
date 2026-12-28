import {ids,price as spendLimit} from './core.mjs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import OpenAI from 'openai';

// Each authorized attempt gets a new, tool-free session. No client is created here.
const model = 'gpt-6.1-terra';
// USD cents. The backend reserves the full amount before entering this adapter.
const expiry = { anchor: 'last_active_at', minutes: 15 };
const readOptions = { maxRetries: 0, timeout: 4000 };
const timeout = 90_000;
import {taskRequest,render,validRoute} from './roles.mjs';
const isId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const completeUsage = usage => count(usage?.input_tokens)>0 && count(usage?.output_tokens)>0 &&
  (usage.total_tokens == null || usage.total_tokens===usage.input_tokens+usage.output_tokens);
// A partial or malformed usage record must never turn into a missing-count
// exception. A complete read of this same completed session can fill the gap.
function captureUsage(state,usage,key='usage'){
  if(usage==null)return;
  if(completeUsage(usage)){
    state[key]=usage;
  }else if(typeof usage!=='object'||Array.isArray(usage)||usage.input_tokens!=null||
            usage.output_tokens!=null||usage.total_tokens!=null){
    state.incomplete=true;
    state.partial=usage;
  }
}
function verify(condition) {
  if (!condition) throw new Error('Unverified agent response');
}
const failureEvents = new Set(['error', 'agent.session.failed', 'agent.session.expired',
  'agent.session.budget_reached', 'agent.session.environment.failed', 'agent.session.turn.failed',
  'agent.session.turn.cancelled', 'agent.session.requires_action']);
function checkSession(session, state) {
  verify(session?.id === state.id && isDeepStrictEqual(session.metadata,state.metadata) &&
    session.spend_control?.limit === spendLimit &&
    (session.spend_control.consumed == null || count(session.spend_control.consumed)!==null) &&
    session.expires_after?.anchor === expiry.anchor && session.expires_after.minutes === expiry.minutes &&
    !session.error && session.required_actions?.length === 0 && (!session.vault_ids || session.vault_ids.length===0) &&
    ['in_progress', 'idle'].includes(session.status));
}
// Each isolated session has a single root turn, no subagents and no tools.
// Use the provider's session total as a fallback when turn reporting is late.
// Never add the two numbers together or infer tokens from a dollar limit.
function captureSession(session, state) {
  checkSession(session,state);
  verify(session.status==='idle');
  const charge=count(session.spend_control.consumed);
  if(charge!==null)state.consumed=Math.max(state.consumed??0,charge);
  captureUsage(state,session.usage,'sessionUsage');
}
function checkTurn(turn, state) {
  verify(turn?.id === state.turn && turn.session_id === state.id && turn.subagent_id === null);
}
function checkMessage(message, state) {
  verify(message?.turn_id === state.turn && message.status === 'completed' && message.role === 'assistant' &&
    (message.phase === 'final_answer' || message.phase === null) && Array.isArray(message.content) &&
    message.content.every(p => p.type === 'output_text' && typeof p.text === 'string'));
}

// A disconnected stream can leave a completed turn behind. Inspect that exact turn
// once, without resending the brief or accepting data from another conversation.
async function recover(sessions, state, signal) {
  const options = { ...readOptions, signal };
  const session = await sessions.retrieve(state.id, options);
  captureSession(session,state);
  const turn = await sessions.turns.retrieve(state.turn, { session_id: state.id }, options);
  checkTurn(turn, state);
  verify(turn.status === 'completed');
  state.done = true;
  captureUsage(state,turn.usage);
  const page = await sessions.turns.items.list(state.turn, {
    session_id: state.id, order: 'asc', limit: 50
  }, options);
  verify(page.has_more === false && Array.isArray(page.data));
  const replies = page.data.filter(i => i.type === 'message' && i.role === 'assistant' && i.phase !== 'commentary');
  verify(replies.length === 1);
  checkMessage(replies[0], state);
  await state.log('recovered');
  return replies[0].content.map(p => p.text).join('');
}

async function* observe(events) {
  try {
    yield* events;
  } catch (error) {
    // Only lost transport qualifies for recovery. Validation and server failures
    // in the consuming loop are never downgraded to a successful answer.
    if (!(error instanceof OpenAI.APIConnectionError || error?.cause?.code === 'UND_ERR_SOCKET' ||
          error?.code === 'ECONNRESET')) throw error;
  }
}

async function collect(sessions, state, events, signal) {
  let idle = false, answer = false;
  events.withResultCollection();
  for await (const e of observe(events)) {
    if (e.type === 'agent.session.created') {
      verify(!state.id && isId(e.session?.id) && !state.sessionIDs.has(e.session.id));
      state.sessionIDs.add(e.session.id);
      state.id = e.session.id;
      await state.log('session');
      checkSession(e.session, state);
    }
    signal.throwIfAborted();
    verify(!failureEvents.has(e.type) && !e.type.startsWith('agent.session.subagent.') &&
      (!e.session_id || e.session_id === state.id) &&
      (!e.session || e.session.id === state.id));
    if (e.type === 'agent.session.turn.created') {
      verify(state.id && !state.turn && isId(e.turn_id));
      state.turn = e.turn_id;
      checkTurn(e.turn, state);
      await state.log('turn');
    }
    if (e.type === 'agent.session.turn.item.done' && e.item?.type === 'message' &&
        e.item.role === 'assistant' && e.item.phase !== 'commentary') {
      verify(!answer && state.turn && e.turn_id === state.turn);
      checkMessage(e.item, state);
      answer = true;
    }
    if (e.type === 'agent.session.turn.completed') {
      verify(!state.done && state.turn && e.turn_id === state.turn && e.turn.status === 'completed');
      checkTurn(e.turn, state);
      state.done = true;
      captureUsage(state,e.turn.usage);
      captureUsage(state,e.usage);
    }
    if (e.type === 'agent.session.idle' && state.done) {
      captureSession(e.session,state);
      idle = true;
      break;
    }
  }
  signal.throwIfAborted();
  verify(state.turn);
  if (!idle || !answer) return recover(sessions, state, signal);
  const result = await events.finalResult();
  verify(result.turn_id === state.turn && result.session_id === state.id && result.turn.status === 'completed' &&
    result.messages.length === 1 && result.messages[0].role === 'assistant');
  checkTurn(result.turn, state);
  if (!completeUsage(state.usage))captureUsage(state,result.turn.usage);
  return result.output_text;
}

// Use fresh request options for remote cancellation and deletion, even after a
// local timeout. Failure to confirm deletion blocks delivery of the draft.
async function close(sessions, state) {
  const cancel = () => sessions.events.create(state.id, { events: [{ type: 'agent.session.input.cancel' }] }, readOptions);
  if (!state.done) await cancel().catch(() => {});
  try {
    // Some completed turns publish counts after the final stream event.
    // Only read the exact isolated session and its completed root turn.
    if (state.done && state.turn) {
      const signal = AbortSignal.timeout(22_000);
      for (const delay of [0,250,500,750,1250,2000,3000,4000,5500]) {
        if (delay) await pause(delay,undefined,{signal}).catch(()=>{});
        if (signal.aborted) break;
        const session=await sessions.retrieve(state.id,{...readOptions,signal}).catch(()=>null);
        if(session)captureSession(session,state);
        if(completeUsage(state.usage))break;
        const turn=await sessions.turns.retrieve(state.turn,{session_id:state.id},
          {...readOptions,signal}).catch(()=>null);
        if(turn){
          checkTurn(turn,state);
          verify(turn.status==='completed' && !turn.error);
          captureUsage(state,turn.usage);
        }
        if(completeUsage(state.usage)||completeUsage(state.sessionUsage))break;
      }
      if(!completeUsage(state.usage))state.usage=state.sessionUsage??null;
    }
    const reading=state.usage??state.partial;
    const usage = {
      inputTokens: count(reading?.input_tokens), outputTokens: count(reading?.output_tokens),
      consumedCents: count(state.consumed)
    };
    await state.log('usage', usage);
    verify(!state.incomplete||completeUsage(state.usage));
    return usage;
  } finally {
    let deleted = false;
    for (let i = 0; i < 3; i++) {
      try {
        const d = await sessions.delete(state.id, readOptions);
        deleted = d?.deleted === true && d.id === state.id;
        break;
      } catch (error) {
        if (error.status !== 409 || i === 2) break;
        await cancel().catch(() => {});
        await pause((i + 1) * 200);
      }
    }
    await state.log(deleted ? 'deleted' : 'cleanup_pending');
    if (!deleted) throw new Error('Session removal not confirmed');
  }
}

async function uncertainCreate(sessions, state) {
  let resolved = false;
  try {
    const page = await sessions.list({ metadata: state.metadata, limit: 10 }, readOptions);
    for (const session of page.data) {
      if (!isId(session.id) || session.metadata?.request_id !== state.metadata.request_id ||
          session.metadata.workflow !== state.metadata.workflow) continue;
      const log = (event, extra) => state.log(event, { ...extra, session_id: session.id });
      await close(sessions, { ...state, id: session.id, log });
      resolved = page.has_more === false;
    }
  } catch { resolved = false; }
  if (!resolved) await state.log('unresolved_create');
}

export function createProvider({ client, record, completed=[], jobId, usagePolicy } = {}) {
  if (!(client instanceof OpenAI) || !client.beta?.agents?.sessions?.create || typeof record !== 'function') {
    throw new Error('An explicit OpenAI client and private audit callback are required');
  }
  const sessions = client.beta.agents.sessions;
  // The coordinator must load a verified contiguous prefix from its durable
  // receipts before resuming. A completed role cannot run again here.
  verify(Array.isArray(completed) && isDeepStrictEqual(completed,ids.slice(0,completed.length)) && spendLimit===4);
  const reserveMissing=usagePolicy!==undefined;
  if(reserveMissing)verify(isId(jobId)&&isDeepStrictEqual(usagePolicy,{
    job:jobId,mode:'reserve_missing',reservedCents:spendLimit
  }));
  const attempts = new Set(), sessionIDs = new Set();
  let nextRole=ids[completed.length]??null, route=completed.length?ids.slice(1):null;
  let source=null;
  return async function generate(request) {
    const {instructions,input,schema}=taskRequest(request);
    const {role,attemptId,signal}=request;
    const {memory,observation,prior,thread,receipts}=structuredClone({
      memory:request.memory,observation:request.observation,prior:request.prior,thread:request.thread,receipts:request.receipts
    });
    if(reserveMissing)verify(thread);
    if(source)verify(isDeepStrictEqual(source,{memory,observation,thread}));
    if(role!==nextRole || attempts.has(attemptId))throw Error('Stale or unauthorized recall.');
    const clock = AbortSignal.timeout(timeout);
    const stop = signal ? AbortSignal.any([signal, clock]) : clock;
    const metadata = { request_id: randomUUID(), workflow: 'korlix_private_owner_review' };
    const state = { metadata, sessionIDs, id: null, turn: null, done: false, usage: null, consumed: null };
    state.log = async (event, extra) => {
      try {
        const entry={ event, attemptId, role, request_id: metadata.request_id, session_id: state.id,
          turn_id: state.turn, ...extra };
        if (JSON.stringify(entry).toLowerCase().includes(memory.reference)) throw Error();
        await record(entry);
      } catch { throw new Error('Private audit unavailable'); }
    };
    stop.throwIfAborted();
    // Consume before the first await. A failed or concurrent create cannot retry.
    nextRole = null;
    source={memory,observation,thread};
    attempts.add(attemptId);
    await state.log('start', { delegatedBy: role === 'rici' ? 'owner' : 'rici' });
    stop.throwIfAborted();
    let events, draft, usage;
    const abort = () => events?.controller.abort();
    try {
      events = await sessions.create({
        agent: {
          model, instructions, tools: [], multi_agent: { enabled: false },
          service_tier: 'default', reasoning: { effort: 'none' }, text: { format: { type: 'json_schema', schema } }
        },
        metadata, spend_control: { limit: spendLimit }, expires_after: expiry,
        environment: { type: 'none' }, stream: true, input
      }, { signal: stop, timeout, maxRetries: 0 });
      stop.addEventListener('abort', abort, { once: true });
      const raw = await collect(sessions, state, events, stop);
      stop.throwIfAborted();
      verify(typeof raw === 'string' && raw.length <= 20000);
      let answer;
      try { answer = JSON.parse(raw); } catch { answer = null; }
      draft = render(role,answer,memory,observation,prior,thread,receipts);
      await state.log(draft.guard?'held':'validated',{flagged:draft.flagged,source:'private_owner_review',
        ...(draft.repairs?{repairs:draft.repairs}:{}),
        ...(draft.guard?{reason:draft.reason}:{}),
        observationsMatch:draft.recall?.observationsMatch===true,
        ...(thread&&draft.recall?.threadChecked===true?{
          threadChecked:true,followUpDecision:draft.recall.followUpDecision,changeDecision:draft.recall.changeDecision
        }:{}),
        ...(role==='nova'?{draftsMatch:draft.recall?.draftsMatch===true}:{}),
        ...(draft.route?{route:[...draft.route]}:{})});
    } catch (error) {
      if (!state.id && (!error?.status || error.status >= 500 || error.status === 408)) {
        await uncertainCreate(sessions, state);
      }
      await state.log('failed', { http: count(error?.status) });
      throw new Error('No verified recall. Check the private audit.');
    } finally {
      stop.removeEventListener('abort', abort);
      abort();
      if (state.id) usage = await close(sessions, state);
    }
    signal?.throwIfAborted();
    // Only verified, cleaned-up sessions can unlock another reservation. Never
    // issue another model request here. The runner must explicitly dispatch it.
    // As in core.settle(), a missing final charge is distinct from missing token usage.
    const covered=reserveMissing&&draft.recall?.threadChecked===true&&
      isDeepStrictEqual(usage,{inputTokens:null,outputTokens:null,consumedCents:null});
    const metered=usage.inputTokens&&usage.outputTokens&&(usage.consumedCents===null||usage.consumedCents<spendLimit)
      &&usage.inputTokens*2.5+usage.outputTokens*5<spendLimit*10000;
    if (draft.flagged===false && draft.recall?.observationsMatch===true && (metered||covered)) {
      if (role==='rici' && !draft.flagged && validRoute(draft.route)) route=[...draft.route];
      const next=ids.indexOf(role)+1;
      nextRole=route && route[next-1]===ids[next] ? (ids[next] ?? null) : null;
    }
    return { ...draft, ...usage };
  };
}
