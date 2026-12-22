import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { verifyAssertion, verifyAttestation } from 'node-app-attest';
import {startWatch,hourlyStore,tokenOK} from './elroy_hourly.mjs';
import {startMarket,marketQuery} from './elroy_market.mjs';
import {ELROY_LIVE_MODEL,liveOffer} from './elroy_live.mjs';

const root = '/api/elroy-voice/v1';
const noCall = Object.freeze({phase:'idle', ticket_hash:null, expires_at:null, session_id:null, started_at:null, voice_tier:null});
const hash = value => createHash('sha256').update(value).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
const iso = ms => new Date(ms).toISOString();
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9+/]{43}=$/.test(value);
const fields = ['slot','sponsor_id','enabled','apple_team','apple_bundle','valid_until','key_id','public_key',
  'counter','paired_at','revision','ticket_hash','phase','expires_at','session_id','started_at','voice_tier'].join(',');
class Closed extends Error { constructor(status) { super('voice unavailable'); this.status = status; } }
function need(condition, status=403) { if (!condition) throw new Closed(status); }

export function linkStore(db) {
  return {
    hourly:hourlyStore(db),
    async read() {
      const result = await db.from('elroy_voice_link').select(fields).eq('slot',1).maybeSingle();
      need(!result.error,503);
      return result.data;
    },
    async change(row, changes) {
      // Only one racing enrollment or ticket redemption can win. Recheck revocation
      // in the write condition, not just when reading the owner and the device.
      const result = await db.from('elroy_voice_link').update({...changes, revision:randomUUID()})
        .eq('slot',1).eq('enabled',true).eq('sponsor_id',row.sponsor_id).eq('revision',row.revision)
        .gt('valid_until',iso(Date.now())).select(fields).maybeSingle();
      need(!result.error,503);
      need(result.data,409);
      return result.data;
    },
  };
}

function decode(value, max) {
  need(typeof value === 'string' && value.length >= 20 && value.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(value));
  const bytes = Buffer.from(value,'base64');
  need(bytes.toString('base64') === value);
  return bytes;
}

export function appleProof(row, proof, validators = {verifyAttestation,verifyAssertion}) {
  const {challenge,keyId,attestation,assertion} = proof;
  need(validId(keyId) && typeof challenge === 'string');
  const application = {bundleIdentifier:row.apple_bundle,teamIdentifier:row.apple_team};
  let publicKey = row.public_key;
  try {
    if (row.key_id == null) {
      const result = validators.verifyAttestation({
        ...application,attestation:decode(attestation,32768),challenge,keyId,
        allowDevelopmentEnvironment:false,
        // Older systems omit both App Attest extensions. Only allow TestFlight
        // when the OS supplies the signed distribution category.
        authenticatorExtensions:{allowedValidationCategories:[2],allowedBundleVersions:['4','5','6','7','8','3.0'],required:false},
      });
      need(result.environment === 'production' && result.keyId === keyId && result.publicKey);
      publicKey = result.publicKey;
    } else {
      need(row.key_id === keyId && publicKey && attestation === undefined);
    }
    const {signCount} = validators.verifyAssertion({
      ...application, assertion:decode(assertion,4096), publicKey,
      payload:'elroy-voice-v1\n'+challenge, signCount:Number(row.counter),
    });
    need(Number.isSafeInteger(signCount) && signCount > Number(row.counter));
    return {key_id:keyId,public_key:publicKey,counter:signCount};
  } catch { throw new Closed(403); }
}

// Only the signed app's receive-only audio and its WebRTC control channel.
// No video, incoming microphone track, tool dispatch, account data or agent history.
export function practiceOffer(sdp) {
  if (typeof sdp !== 'string' || sdp.length > 64000 || !sdp.startsWith('v=0')) return false;
  const lines = sdp.split(/\r\n|\r|\n/);
  const media = lines.filter(line=>line.startsWith('m='));
  const directions = lines.filter(line=>/^a=(?:sendonly|sendrecv|recvonly|inactive)$/.test(line));
  return media.length === 2 && media[0].startsWith('m=audio ') && media[1].startsWith('m=application ')
    && directions.length === 1 && directions[0] === 'a=recvonly' && lines.indexOf('a=recvonly') > lines.indexOf(media[0])
    && lines.indexOf('a=recvonly') < lines.indexOf(media[1]) && lines.some(s=>s.startsWith('a=fingerprint:'))
    && lines.some(s=>s.startsWith('a=ice-ufrag:'));
}

export async function dialPractice({offer, model, safetyIdentifier, apiKey, request=fetch}) {
  need(model && apiKey && safetyIdentifier,503);
  const form = new FormData();
  form.set('sdp',offer.trimEnd().replace(/\r\n|\r|\n/g,'\r\n')+'\r\n');
  form.set('session',JSON.stringify({
    type:'realtime',model,output_modalities:['audio'],
    instructions:'Your spoken name is Risi, pronounced REE-see, with the s sound in see. Read the supplied script exactly in a warm, conversational tone. Trades are simulated. Preserve the source, date and time of market quotes. Do not offer advice or perform actions.',
    audio:{input:{turn_detection:null},output:{voice:'marin'}},tools:[],tool_choice:'none',
  }));
  const response = await request('https://api.openai.com/v1/realtime/calls',{
    method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(12500),
    headers:{Authorization:'Bearer '+apiKey,'OpenAI-Safety-Identifier':safetyIdentifier},
  });
  need(response.ok,502);
  const answer = await response.text();
  need(answer.startsWith('v=0') && !answer.includes('m=video '),502);
  return answer;
}

function clientQuota(usage) {
  return {remainingSeconds:usage.remainingSeconds,remainingTokens:usage.remainingTokens,
    remainingSessions:usage.remainingSessions,unlimited:usage.unlimited===true};
}

export function registerElroyVoice(app, {express,store,owner,available,quota,reserve,cancel,dial,report,duplex,
                                       proof=appleProof, clock=Date.now, market=startMarket(),
                                       watch=startWatch({store,market,available,clock})}) {
  // Single-use challenges are bounded, never persisted, and expire on restart.
  // The paired key and the last assertion counter survive deploys.
  const pending = new Map(), requests = new Map();
  const route = fn => async (req,res) => {
    res.set('Cache-Control','no-store');
    try {
      need(available(),503);
      need(!req.headers.origin && !Object.keys(req.query || {}).length,403);
      await fn(req,res);
    } catch (error) {
      if (!res.headersSent) res.status(error instanceof Closed ? error.status : 503).json({ok:false});
    }
  };
  const link = async () => {
    const row = await store.read();
    need(row?.enabled === true && Date.parse(row.valid_until) > clock());
    return row;
  };
  const valid = (row,phase,stamp) => row.phase===phase && row.ticket_hash===stamp && Date.parse(row.expires_at)>clock();
  const ticket = req => {
    const match = /^Elroy ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
    need(match,401);
    return hash(match[1]);
  };
  const trim = (map,when) => {for(const [k,v] of map) if(v.until <= when) map.delete(k);};
  function limit(req) {
    const now = clock();
    trim(requests,now);
    const id = req.ip || 'unknown';
    const entry = requests.get(id) || {count:0, until:now+60000};
    need(++entry.count<=90 && requests.size<1500,503);
    requests.set(id,entry);
  }
  app.get(root+'/health',route(async (_req,res)=>{
    await link();
    res.json({ok:true,version:1,practiceOnly:true,...(duplex?{audioOnly:true,liveModel:ELROY_LIVE_MODEL,ready:duplex.ready()}: {})});
  }));
  app.post(root+'/challenge',route(async (req,res)=>{
    limit(req);
    trim(pending,clock());
    need(pending.size<1024,503);
    const supplied=req.body?.keyId;
    need(supplied==='' || validId(supplied),400);
    const row=await link();
    need(row.key_id==null || row.key_id===supplied);
    const challenge=opaque();
    const quotes=req.body?.purpose==='market',alert=req.body?.purpose==='alerts';
    if(quotes||alert)need(!!row.key_id);
    const digest=alert?req.body?.digest:null;
    if(alert)need(watch&&row.paired_at&&typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest),400);
    pending.set(challenge,{until:clock()+90000,key:row.key_id,quotes,digest});
    res.json({ok:true,challenge,enroll:row.key_id==null});
  }));
  app.post(root+'/unlock',route(async (req,res)=>{
    limit(req);
    const input=req.body, id=input?.challenge;
    const attempt=pending.get(id);
    need(attempt && !attempt.quotes && !attempt.digest && attempt.until>clock());
    const row=await link();
    need(attempt.key===row.key_id && (!row.key_id || row.key_id===input.keyId));
    if (['opening','active'].includes(row.phase) && Date.parse(row.expires_at)>clock()) throw new Closed(409);
    need(pending.delete(id));
    const verified=proof(row,input);
    const sponsor=await owner(row.sponsor_id);
    const usage=clientQuota(await quota(sponsor));
    const allowed=usage.unlimited || (usage.remainingSeconds>5 && usage.remainingTokens>0 && usage.remainingSessions>0);
    const grant=opaque();
    await store.change(row,{...noCall,...verified,paired_at:row.paired_at||iso(clock()),
      ...(allowed ? {phase:'issued',ticket_hash:hash(grant),expires_at:iso(clock()+60000)} : {})});
    need(allowed,429);
    res.json({ok:true,ticket:grant,usage});
  }));

  // A quote cannot open or extend a call, place an order, or change a balance.
  app.post(root+'/market',route(async (req,res)=>{
    limit(req);
    const query=marketQuery(req.body);
    need(query && Object.keys(req.body).every(k=>['symbols','chart','proof','period','feed','replayDay'].includes(k)),400);
    const row=await pairedReader(req);
    if(query.chart && req.get('X-Elroy-Chart')==='ohlcv-1')query.series=true;
    res.json(await market(query));
  }));

  async function pairedReader(req){
    const row=await link();
    need(row.key_id && row.paired_at);
    if(req.headers.authorization) {
      need(valid(row,'active',ticket(req)),401);
    } else {
      // Still allow the local speaker to read prices on the paired iPad.
      // Single-use challenges are specific to quotes and cannot unlock voice.
      const input=req.body.proof,id=input?.challenge,attempt=pending.get(id);
      need(attempt?.quotes && attempt.until>clock() && attempt.key===row.key_id &&
        input.keyId===row.key_id && !input.attestation && pending.delete(id));
      proof(row,input);
    }
    return row;
  }

  app.post(root+'/signals',route(async (req,res)=>{
    limit(req);
    need(watch,503);
    need(req.body&&Object.keys(req.body).every(k=>k==='proof'||k==='archive'&&req.body.archive===true),400);
    const row=await pairedReader(req);
    if(req.body.archive===true)return res.json({version:1,checks:await watch.archive(row)});
    const report=await watch.read(row);
    res.json(report||{ok:false});
  }));

  // A push registration is a separate, purpose-bound App Attest operation.
  // A voice ticket, a quote proof or a replay cannot change a destination.
  app.post(root+'/alerts',route(async (req,res)=>{
    limit(req);
    need(watch,503);
    const {token,proof:input}=req.body||{};
    need((token===null||tokenOK(token))&&Object.keys(req.body).every(k=>['token','proof'].includes(k)),400);
    const id=input?.challenge,attempt=pending.get(id),row=await link();
    need(row.key_id&&row.paired_at&&attempt?.digest===hash(token??'off')&&attempt.until>clock()&&
         attempt.key===row.key_id&&input.keyId===row.key_id&&!input.attestation&&pending.delete(id));
    proof(row,input);
    need(await watch.register(row,token),503);
    res.json({ok:true});
  }));

  // Existing installations keep their receive-only contract. Only the
  // separately negotiated audio route can start a two-way conversation.
  const openCall=twoWay=>route(async (req,res)=>{
    const stamp=ticket(req);
    need(twoWay ? liveOffer(req.body) : practiceOffer(req.body),400);
    const row=await link();
    need(valid(row,'issued',stamp),401);
    if(twoWay)need(duplex?.ready() && row.key_id && row.paired_at,503);
    const sponsor=await owner(row.sponsor_id);
    const opening=await store.change(row,{phase:'opening',expires_at:iso(clock()+35000)});
    let held,active,provider,tracked=false,delivered=false;
    try {
      held=await reserve(sponsor);
      need(held?.allowed===true,429);
      const seconds=Math.min(3600,Number(held.maxSessionSeconds),Number(held.remainingSeconds??held.maxSessionSeconds));
      const responses=Number(held.maxResponses);
      need(held.sessionId && Number.isInteger(seconds) && seconds>5 && Number.isInteger(responses) && responses>0,429);
      let answer;
      if(twoWay){
        need(seconds>=15,429);
        need(!res.destroyed,503);
        provider=await duplex.open(req.body,sponsor,req.get('X-Elroy-Coaching'),req.get('X-Elroy-Greeting'),req.get('X-Elroy-Conversation'));
        answer=provider.sdp;
        await duplex.start(sponsor,held.sessionId,seconds,provider.id);
        tracked=true;
      }else answer=await dial(req.body,sponsor);
      need(!res.destroyed && Date.parse(opening.expires_at)>clock(),503);
      const now=clock();
      active=await store.change(opening,{session_id:held.sessionId,phase:'active',started_at:iso(now),
        voice_tier:twoWay?ELROY_LIVE_MODEL+'|'+sponsor.limits.tier:sponsor.limits.tier,expires_at:iso(now+40000)});
      need(!res.destroyed,503);
      // A profile, owner ID, plan name and account token never leave this route.
      res.set({'X-Korlix-Live-Convo-Session-Id':String(held.sessionId),
        'X-Korlix-Live-Convo-Max-Seconds':String(seconds),'X-Korlix-Live-Convo-Max-Responses':String(responses),
        'X-Korlix-Live-Convo-Remaining-Seconds':String(seconds)});
      if(twoWay)res.set('X-Korlix-Voice-Engine',ELROY_LIVE_MODEL);
      res.type('application/sdp').send(answer);
      delivered=true;
    } finally {
      if (!delivered) {
        if(tracked)await duplex.heartbeat(sponsor,held.sessionId,true).catch(()=>{});
        else if(provider)await duplex.close(provider.id).catch(()=>{});
        if (held?.allowed && held.sessionId) await cancel(sponsor,held.sessionId).catch(()=>{});
        await store.change(active||opening,noCall).catch(()=>{});
      }
    }
  });
  for(const [path,twoWay] of [['/session',false],['/live',true]]){
    app.post(root+path,express.text({type:'application/sdp',limit:'64kb'}),openCall(twoWay));
  }

  // Serialize a final report with any in-flight heartbeat on this single link.
  let last=Promise.resolve();
  app.post(root+'/usage',route(async (req,res)=>{
    const stamp=ticket(req);
    need(typeof req.body?.sessionId==='string',400);
    const action=last.then(async()=>{
      const row=await link();
      need(valid(row,'active',stamp) && row.session_id===req.body.sessionId,401);
      const sponsor=await owner(row.sponsor_id);
      const twoWay=row.voice_tier===ELROY_LIVE_MODEL+'|'+sponsor.limits.tier;
      need(twoWay || sponsor.limits.tier===row.voice_tier);
      const body={sessionId:row.session_id, ended:req.body.ended===true,
        durationSeconds:Math.max(0,Math.floor((clock()-Date.parse(row.started_at))/1000))};
      if(body.ended) body.endReason=['goodbye','left_foreground','idle','unavailable','voice_change'].includes(req.body.endReason)
        ? req.body.endReason : 'closed';
      for (const name of ['responseCount','totalTokens','inputTokens','outputTokens','inputAudioTokens','outputAudioTokens']) {
        // GPT-Live is duration based. Never use client-supplied duration,
        // tokens or engine name to charge a call or to select its lease.
        const n=twoWay && name!=='responseCount'?0:(req.body[name]??0);
        need(Number.isSafeInteger(n) && n>=0 && n<=2000000000,400);
        body[name]=n;
      }
      const result=await report(sponsor,body);
      const ok=result?.allowed===true && result.limitReached!==true;
      if(twoWay)await duplex.heartbeat(sponsor,row.session_id,body.ended||!ok);
      await store.change(row,body.ended || !ok ? noCall : {expires_at:iso(clock()+40000)});
      const usage={allowed:ok};
      for (const name of ['remainingSessionSeconds','remainingResponses','remainingMonthlySeconds','remainingMonthlyTokens']) {
        if (Number.isFinite(result?.[name])) usage[name]=result[name];
      }
      res.status(ok?200:429).json({ok,allowed:ok,usage});
    });
    last=action.catch(()=>{});
    await action;
  }));
}
