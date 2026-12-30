// Hub only. Timers close abandoned transports. The durable row lets another
// instance finish a disconnected call with the same cumulative counters.
import {randomUUID,createHash} from 'node:crypto';

const fail=(statusCode=503)=>{throw Object.assign(new Error('Live call unavailable.'),{statusCode});};
const valid=n=>Number.isSafeInteger(n)&&n>0;
const max=(n,cap)=>valid(n)?Math.min(n,cap):0;
const table='korlix_gas_live_leases',extensions='korlix_gas_voice_extensions';
const rpc=async q=>{
  const {data,error}=await q;
  if(error)fail(error.code==='23505'?409:503);
  return data;
};
export function leaseStore(db) {
  const owned=(q,sid,uid)=>q.eq('session_id',sid).eq('user_id',uid);
  return {
    extra:uid=>rpc(db.from(extensions).select('period,sessions,tokens').eq('user_id',uid).maybeSingle()),
    record:r=>rpc(db.from(extensions).upsert(r,{onConflict:'user_id'})),
    insert:r=>rpc(db.from(table).insert(r)),
    read:(sid,uid)=>rpc(owned(db.from(table).select('*'),sid,uid).maybeSingle()),
    async update(r,patch) {
      const q=owned(db.from(table).update({...patch,revision:r.revision+1}),r.session_id,r.user_id);
      return rpc(q.eq('revision',r.revision).select('*').maybeSingle());
    },
    remove:r=>rpc(owned(db.from(table).delete(),r.session_id,r.user_id).eq('revision',r.revision)),
    due(now,membersOnly=false) {
      const q=db.from(table).select('*').lte('due_ms',now);
      return rpc((membersOnly?q.eq('binding->>member','true'):q).order('due_ms').limit(64));
    },
  };
}

const seconds=(start,end,cap)=>start==null?0:Math.min(cap,Math.max(0,Math.ceil((end-start)/1000)));
const counters=['responseCount','inputTokens','outputTokens','totalTokens','inputAudioTokens',
  'outputAudioTokens','imageTokens','transcriptionTokens'];
const idle=90000;
// Only new member leases use the first accepted connect as their clock.
// Repeated connects cannot move it. Previously issued leases retain their cap.
const callEnd=b=>(b.connectedWindow ? b.connected : b.attached)+b.cap*1000;
function deadline(b) {
  if (b.final!=null) return b.final;
  if (!b.provider) return b.reserved+65000;
  if (b.connected==null) return b.attached+(b.connectedWindow?36000:Math.min(36000,b.cap*1000));
  const hard=callEnd(b);
  // Legacy video sends only connect/pulse/end. Its pulses prove liveness,
  // not speaking activity. Never infer silence from absent text or tokens.
  return Math.min(hard,b.seen+((b.owner||b.member)?24000:b.video?22000:36000),
    b.video&&!b.owner&&!b.member?Infinity:b.activity+idle,
    !b.camera?Infinity:b.camera.start==null?b.camera.held+8000:
      b.camera.start+b.camera.cap*1000+3500);
}

// Unused part of a reservation is distinct from funds free for extras.
// Use fixed-point credits when combining simultaneous readings. The latest
// version is authoritative for free balance, which must never be summed.
const creditFields=['usedCredits','includedUsed','purchasedUsed','heldCredits','releasedCredits'];
const ticks=v=>Number.isFinite(v)&&v>=0?Math.round(v*60000):0;
function readings(...rows) {
  const list=rows.filter(Boolean);
  const latest=list.filter(x=>Number.isFinite(x.remaining))
    .sort((a,b)=>(b.creditVersion??0)-(a.creditVersion??0))[0];
  const view={remaining:latest?.remaining,creditVersion:latest?.creditVersion,
    warnings:[...new Set(list.flatMap(x=>x.warnings||[]))]};
  for(const key of creditFields) {
    if(list.some(x=>Number.isFinite(x[key])))
      view[key]=list.reduce((n,x)=>n+ticks(x[key]),0)/60000;
  }
  return view;
}
// Carry only settled usage forward across camera toggles. Previous warnings
// cannot repeatedly alert or override a later call balance.
function accumulate(prior,next){
  const combined=readings(prior,next);
  return Object.fromEntries(creditFields.filter(k=>k!=='heldCredits'&&Number.isFinite(combined[k]))
    .map(k=>[k,combined[k]]));
}

export function realtimeId(response) {
  const location=response?.headers?.get('location')||'';
  const id=location.split(/[?#]/,1)[0].split('/').pop();
  if (!/^rtc_[\w-]{1,160}$/.test(id)) fail();
  return id;
}
export function hubOnly(req,isBrainVoice) {
  return !isBrainVoice(req) && !req.korlixBrainMeter && !req.korlixAutoEmailVoice &&
    !req.korlixWorkforceVoice && !req.korlixFieldProofVoice && !req.korlixBookkeepingVoice &&
    !req.korlixMusicVoice && !req.korlixCrmVoice;
}

// A consumer quota denial must be specifically for minutes. A denied
// session/token cap, bad tier or generic 429 can never enable an extension.
export function durationOnly(reservation,limits) {
  const u=reservation?.usage;
  if (reservation?.allowed!==false || reservation.code!=='monthly_duration_limit_reached' || !u) return false;
  const sessions=u.session_count;
  const tokens=u.total_tokens;
  return Number.isSafeInteger(u.duration_seconds)&&u.duration_seconds>=limits.monthlySeconds &&
    valid(limits.monthlySeconds)&&Number.isSafeInteger(sessions)&&sessions>=0&&sessions<limits.monthlySessions &&
    Number.isSafeInteger(tokens)&&tokens>=0&&tokens<limits.monthlyTokens;
}

export function createGasLive({
  gas2,database,apiKey,closeLive,report:voiceUsage,videoMeter,cancel,
  store=leaseStore(database),clock=Date.now,request=fetch,autoStart=true,
}) {
  const liveV2Only=gas2.liveV2Only===true;
  const active=()=>gas2.mode()==='enforce';
  const legacyActive=()=>!liveV2Only&&active();
  const timers=new Map();
  const save=(row,binding,due_ms=deadline(binding))=>store.update(row,{binding,due_ms});
  async function disconnect(provider) {
    if (!provider) return;
    if (/^live_[\w-]{1,160}$/.test(provider)) return closeLive(provider,apiKey());
    if (!/^rtc_[\w-]{1,160}$/.test(provider)) fail();
    const response=await request('https://api.openai.com/v1/realtime/calls/'+provider+'/hangup',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+apiKey()},
    });
    await response.body?.cancel();
    if (!response.ok && ![404,409,410].includes(response.status)) fail();
  }
  function schedule(r) {
    if(!autoStart)return;
    const sid=r.session_id;
    clearTimeout(timers.get(sid));
    const t=setTimeout(()=>{
      timers.delete(sid);
      void expire(r).catch(()=>{}); // Persistent sweep retries interruptions.
    },Math.max(0,r.due_ms-clock()));
    t.unref?.();
    timers.set(sid,t);
  }
  const settle=(id,user,seconds,ended,failed=false)=>gas2.liveUsage({id,user,seconds,ended,failed});
  async function allowance(r,user,limits) {
    const period=new Date(clock()).toISOString().slice(0,7);
    const extra=await store.extra(user.id);
    const {sessions,tokens}=extra?.period===period?extra:{sessions:0,tokens:0};
    if (![r.includedSessions,r.includedTokens,sessions,tokens].every(n=>Number.isSafeInteger(n)&&n>=0))fail(429);
    const remainingTokens=limits.monthlyTokens-r.includedTokens-tokens;
    if(r.includedSessions+sessions>=limits.monthlySessions||!valid(remainingTokens))fail(429);
    return {period,sessions,tokens,remainingTokens};
  }
  async function open({req,user,r,limits,owner=false,member=false,approval,strictOwner=false}) {
    // Member sessions are GAS-only. Keep Classic minutes and its subscription
    // ceilings independent. No client can choose this scope via a request header.
    if(liveV2Only&&!member)return;
    if(member&&(owner||!active()||!r.extension))fail();
    if(!active())return;
    const feature=r.video?'video_call':member&&r.voiceMode==='economy'?'voice':
      member||owner||req.korlixDuplex?'voice_pro':'voice';
    const cap=r.maxSeconds;
    if (!valid(cap)||cap>86400||(!member&&!valid(r.maxResponses))||!r.sessionId)fail(429);
    const selected=member||owner||req.korlixDuplex?'general':req.korlixLiveConvoAgentId||'general';
    const agent=selected==='general'?'tech01':/^[a-z][a-z0-9_-]{0,79}$/i.test(selected)?
      selected:'agent.'+createHash('sha256').update(String(selected)).digest('hex');
    const paidVoice=!member&&r.extension&&!r.video;
    if(paidVoice)await allowance(r,user,limits);
    const gas=await gas2.openLive({user,req,feature,sessionId:r.sessionId,agent,
      ...(member?{voiceMode:r.voiceMode??'premium',reserveCredits:r.reserveCredits??0}:{}),
      member:member||strictOwner,maxSeconds:cap,includedSeconds:r.extension?0:cap,approval:r.extension?approval:undefined});
    try {
      if(!valid(gas.maxSeconds)||!gas.id||gas.maxSeconds>cap)fail(429);
      r.maxSeconds=Math.min(cap,gas.maxSeconds);
      const b={owner,member,strictOwner,connectedWindow:member,video:!!r.video,extension:!!r.extension,unlimited:!!r.unlimited,
        gas:gas.id,cap:r.maxSeconds,responses:member?null:r.maxResponses,reserved:clock(),counts:{},
        limits:{monthlySeconds:limits?.monthlySeconds,monthlyTokens:limits?.monthlyTokens,
          maxSessionSeconds:limits?.maxSessionSeconds,maxResponses:limits?.maxResponses}};
      let row={session_id:r.sessionId,user_id:user.id,binding:b,revision:0,due_ms:deadline(b)};
      await store.insert(row);
      if(paidVoice) {
        // Recheck after the unique live extension lock. Another call could
        // have just ended while the user was deciding on a quote.
        try {
          b.extra=await allowance(r,user,limits);
          const updated=await save(row,b);
          if(!updated)fail(409);
          row=updated;
        } catch(error){await store.remove(row);throw error;}
      }
      r.metered=true;
      if(member)r.gasReference=gas.id;
      schedule(row);
    } catch(error) {
      await settle(gas.id,user,0,true,true);
      throw error;
    }
  }
  async function attach(userId,sessionId,provider) {
    try {
      if (!/^(?:rtc|live)_[\w-]{1,160}$/.test(provider))fail();
      const row=await store.read(sessionId,userId);
      if (!row||row.binding.provider||row.binding.final!=null||clock()>=row.due_ms)fail(409);
      const attached=clock();
      // Classic audio has no connect action. Its first cumulative heartbeat
      // may arrive 15s later. Start at the successful provider answer.
      const classic=!row.binding.owner&&!row.binding.member&&!row.binding.video;
      const saved=await save(row,{...row.binding,provider,attached,
        ...(classic?{connected:attached,activity:attached,seen:attached}:{})});
      if (!saved)fail(409);
      schedule(saved);
      // Record only the trusted provider response. Keep the provider on
      // the durable lease before attempting any further writes so a failed
      // hangup during setup can still be retried by the reaper.
      try {await gas2.recordProviderRef?.(row.binding.gas,'openai',provider);}
      catch {
        // Accounting and hangup use the durable hold, independently of
        // optional reconciliation. Retry its mapping at final settlement.
        const retry=await save(saved,{...saved.binding,refPending:true}).catch(()=>null);
        if(retry)schedule(retry);
      }
      if(clock()>=saved.due_ms)fail(409);
    } catch (err) {await disconnect(provider);throw err;}
  }
  async function quota(row,user,end,until,action) {
    const b=row.binding,sessionId=row.session_id;
    if(b.member)return {};
    if(b.extension) {
      if(end&&b.connected!=null&&b.extra) {
        const {period,sessions,tokens}=b.extra;
        // Write the absolute total. Retrying settlement cannot add twice.
        await store.record({user_id:user.id,period,sessions:sessions+1,
          tokens:tokens+(b.counts.totalTokens||0)});
      }
      return {};
    }
    if(b.video)return videoMeter(user,end?'end':action==='connect'?'connect':'pulse',sessionId);
    if(end && b.connected==null) {
      await cancel({sessionId,userId:user.id,reason:'provider_failed'},b.unlimited);
      return {};
    }
    const body={...b.counts,sessionId,durationSeconds:seconds(b.connected,until,b.cap),
      ended:end,...(end?{endReason:'completed'}:{})};
    return voiceUsage({user,body,limits:b.limits,entitlement:{unlimited:b.unlimited}});
  }
  async function finish(row,user) {
    const b=row.binding,until=b.final;
    const elapsed=seconds(b.connected,until,b.cap);
    // Closing the provider does not wait for either ledger. Keep a retryable
    // record if any one part fails. All reports are cumulative, never deltas.
    const jobs=[disconnect(b.provider),settle(b.gas,user,elapsed,true,b.connected==null),quota(row,user,true,until)];
    if(b.camera)jobs.push(settle(b.camera.id,user,seconds(b.camera.start,until,b.camera.cap),true,b.camera.start==null));
    const results=await Promise.allSettled(jobs);
    if(b.refPending&&b.provider) {
      try {await gas2.recordProviderRef?.(b.gas,'openai',b.provider);}
      catch {} // Keep unmatched provider events available for owner review.
    }
    if (results.some(t=>t.status==='rejected')||results[1].value?.closed!==true||
        (b.camera&&results[3]?.value?.closed!==true))fail();
    const summary={seconds:elapsed,closed:true,...readings(results[1].value,results[3]?.value,b.cameraUsage)};
    if(b.member&&b.connected!=null){
      // An enforced stop may beat the final browser report. Keep ten minutes
      // of account-scoped totals for that receipt, without any credential,
      // provider ID, message, transcript, active hold or extension lock.
      const retained=await save(row,{owner:false,member:true,video:b.video,
        final:until,summary},clock()+600000);
      if(!retained)fail(409);
      schedule(retained);
      return summary;
    }
    await store.remove(row);
    clearTimeout(timers.get(row.session_id));
    timers.delete(row.session_id);
    return {...summary,usage:results[2].value};
  }
  async function expire(snapshot) {
    if (snapshot.due_ms>clock())return;
    const b=snapshot.binding;
    if(b.summary){await store.remove(snapshot);return;}
    const saved=await save(snapshot,{...b,final:b.final??snapshot.due_ms},clock()+12000);
    if(saved)await finish(saved,{id:snapshot.user_id});
  }
  async function abort(user,sessionId) {
    for(let i=0;i<4;i++) {
      const r=await store.read(sessionId,user.id);
      if(!r)return;
      if(r.binding.final!=null)return r.binding.summary||{closed:true};
      const saved=await save(r,{...r.binding,final:Math.min(clock(),r.due_ms)},clock()+12000);
      if(saved)return finish(saved,user);
    }
    fail(409);
  }
  async function report({user,req,sessionId,owner=false,member=false,video=false,data,forced=false}) {
    const advanced=owner||member;
    if (liveV2Only&&!member)return null;
    if (!advanced&&!active())return null;
    const action=data.action,ending=data.ended===true||action==='end'||action==='pause';
    for(let i=0;i<4;i++) {
      const row=await store.read(sessionId,user.id);
      if (!row) return advanced?{closed:true}:null;
      const b=structuredClone(row.binding),now=clock();
      if (b.owner!==owner||!!b.member!==member||b.video!==video)fail(403);
      if (b.final!=null) return b.summary||{closed:true};
      if (!b.provider) fail(409);
      let end=forced||ending||!active()||now>=row.due_ms;
      if (!video&&data.unlimited!=null&&data.unlimited!==b.unlimited)end=true;
      if (b.connected==null&&!end) {
        if ((advanced||video)&&action!=='connect')fail(409);
        b.connected=b.activity=now;
      }
      let activity=false;
      for(const name of counters) {
        const n=max(data[name],2_000_000_000);
        if(n>(b.counts[name]||0)) {
          b.counts[name]=n;
          activity=true;
        }
      }
      b.counts.totalTokens=Math.max(b.counts.totalTokens||0,(b.counts.inputTokens||0)+(b.counts.outputTokens||0));
      if ((!member&&(b.counts.responseCount||0)>=b.responses) ||
          (b.extra&&b.counts.totalTokens>=b.extra.remainingTokens))end=true;
      const serial=max(data.activity,2_000_000_000);
      if(advanced&&serial>(b.serial||0)) {activity=true;b.serial=serial;}
      if(activity)b.activity=now;
      b.seen=now;
      if(end) {
        b.final=Math.min(now,row.due_ms);
        const saved=await save(row,b,now+12000);
        if(saved)return finish(saved,user);
        continue;
      }
      if (advanced && action==='camera_start') {
        if (b.camera)fail(409);
        const duration=data.page===true?4:60;
        const gas=await gas2.openLive({user,req,feature:'camera',sessionId:randomUUID(),
          agent:'tech01',member:member||!!b.strictOwner,maxSeconds:duration,includedSeconds:0,approval:data.approval});
        let saved;
        try {
          const started=clock();
          const cap=Math.min(duration,gas.maxSeconds,Math.floor((callEnd(b)-started)/1000));
          if(!gas.id||!valid(cap)||started>=row.due_ms)fail(409);
          b.camera={id:gas.id,held:started,cap};
          b.activity=started;
          saved=await save(row,b);
          if(!saved)fail(409);
        } catch(error){await settle(gas.id,user,0,true,true);throw error;}
        schedule(saved);
        return {closed:false,cameraSeconds:b.camera.cap,remaining:gas.remaining,warnings:gas.warnings,
          ...(member?{gasReference:gas.id}:{})};
      }
      if(advanced && action==='camera_connect') {
        if(!b.camera)fail(409);
        if (b.camera.start==null && b.camera.cap*1000>Math.max(0,callEnd(b)-now)) {
          b.camera.cap=Math.floor((callEnd(b)-now)/1000);
          if(!valid(b.camera.cap))fail(409);
        }
        // A failed local preview, page decode or track replacement never
        // spends camera time. Only a successfully attached track starts it.
        b.camera.start??=now;
        b.activity=now;
      }
      if(advanced && action==='camera_stop' && b.camera) {
        // Settle before clearing the durable child binding. A simultaneous
        // end retries the same cumulative child settlement by reservation ID.
        const result=await settle(b.camera.id,user,seconds(b.camera.start,now,b.camera.cap),true,b.camera.start==null);
        if(!result?.closed)fail();
        if(member)b.cameraUsage=accumulate(b.cameraUsage,result);
        b.camera=null;
      }
      const saved=await save(row,b);
      if(!saved)continue;
      schedule(saved);
      try {
        const elapsed=seconds(b.connected,now,b.cap);
        const [usage,gas,cam]=await Promise.all([
          quota(saved,user,false,now,action),
          settle(b.gas,user,elapsed,false),
          b.camera?.start!=null&&settle(b.camera.id,user,seconds(b.camera.start,now,b.camera.cap),false),
        ]);
        if(!usage||usage.limitReached||usage.ended||usage.closed||usage.allowed===false||gas.closed||cam?.closed) {
          const final=await abort(user,sessionId);
          return {closed:true,usage,...(member?final:{})};
        }
        return {closed:false,seconds:elapsed,usage,...readings(gas,cam,b.cameraUsage),
          secondsLeft:Math.ceil((callEnd(b)-now)/1000)};
      } catch (err){await abort(user,sessionId).catch(()=>{});throw err;}
    }
    fail(409);
  }
  let running=false;
  async function tick() {
    if(!active()||running)return;
    running=true;
    try {
      const rows=await store.due(clock(),liveV2Only);
      await Promise.allSettled(rows.filter(r=>!liveV2Only||r.binding?.member===true).map(expire));
    } finally {running=false;}
  }
  const sweep=autoStart&&database?setInterval(()=>void tick().catch(()=>{}),4000):null;
  sweep?.unref?.();
  function stop(){clearInterval(sweep);for(const t of timers.values())clearTimeout(t);timers.clear();}
  return {open,attach,abort,active,legacyActive,liveV2Only,report,tick,stop};
}
