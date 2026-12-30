// Company guardrails share the ledger's transaction and never launch a request.
// Amounts in state are integer USD millionths. Rules and reports use USD.
import {catalog,initial,USD,okInt,stop,ensureInt} from './catalog.mjs';

export const defaults = Object.freeze({
  marginPct:null,featureMargins:Object.freeze({}),agentDailyUsd:null,
  burstCalls:20,spikeUsd:null,outageFailures:3,cooldownSeconds:120
});
export const pilotMargins=Object.freeze({targetPct:50,warningPct:40,minimumPct:30,emergencyPct:20});
// Keep exact boundary decisions independent of display rounding.
export function marginBand(revenue,cost){
  if(!okInt(revenue)||!okInt(cost))return 'pending';
  if(!revenue)return cost?'emergency':'no_revenue';
  const below=pct=>BigInt(cost)*100n>BigInt(revenue)*BigInt(100-pct);
  if(below(pilotMargins.emergencyPct))return 'emergency';
  if(below(pilotMargins.minimumPct))return 'below_minimum';
  if(below(pilotMargins.warningPct))return 'warning';
  if(below(pilotMargins.targetPct))return 'below_target';
  return 'on_target';
}
export const marginKey=feature=>'margin-stop:'+feature;
export function pilotAdmission(tx,all,rate,preview,now){
  const s=all.company??defaults;
  const override=all.marginOverride;
  const floor=Math.max(pilotMargins.minimumPct,s.featureMargins[rate.feature]??0,s.marginPct??0);
  const allowed=floor===pilotMargins.minimumPct&&override?.feature===rate.feature&&override.until>now;
  const minimumPct=allowed?pilotMargins.emergencyPct:floor;
  const basis=ensureInt(preview.purchasedBasis+preview.voiceBasis+(preview.knownFloor??0)+
    (preview.provisionalBasis??0));
  if(tx.get(marginKey(rate.feature))?.until>now)stop('margin',423,{detail:'verified_emergency'});
  if(preview.missingBasis||!basis)stop('margin',423,{detail:'missing_basis'});
  const band=marginBand(basis,rate.total);
  if(BigInt(rate.total)*100n>BigInt(basis)*BigInt(100-minimumPct))
    stop('margin',423,{detail:band});
  return {basis,provisional:!!preview.pendingBasis,band,minimumPct,override:allowed};
}
const micros=n=>Math.round(n*USD);
const money=n=>n===null||Number.isFinite(n)&&n>=0.01&&n<=1000000&&Number(n.toFixed(2))===n;
const percent=n=>okInt(n,100);
const object=x=>x && typeof x==='object' && !Array.isArray(x);
const minute=60000;
const own=(x,k)=>Object.hasOwn(x,k);
export function settings(s) {
  if(!object(s)||Object.keys(s).length!==Object.keys(defaults).length||
      !Object.keys(defaults).every(k=>own(s,k))||
      !(s.marginPct===null||percent(s.marginPct))||!object(s.featureMargins)||
      !Object.entries(s.featureMargins).every(([k,v])=>own(catalog,k)&&percent(v))||
      !money(s.agentDailyUsd)||!money(s.spikeUsd)||
      !okInt(s.burstCalls,500)||s.burstCalls<2||!okInt(s.outageFailures,25)||s.outageFailures<2||
      !okInt(s.cooldownSeconds,3600)||s.cooldownSeconds<30)stop('invalid_company',400);
  return structuredClone(s);
}

const providerKey=p=>'company:provider:'+p;
const agentKey=a=>'company:agent:'+a;
const velocity='velocity:global';
const burst=u=>'velocity:user:'+u;
const providers=rate=>Object.keys(rate.providerMicros);
const current=(record,s,now)=>record&&record.until>now&&s.agentDailyUsd!==null&&s.agentDailyUsd<=record.limit;
const recent=(buckets,now)=>buckets.filter(b=>b.minute>=Math.floor(now/minute)-4);
export const companyKeys=(rate,agent,user)=>[
  ...providers(rate).map(providerKey),...(agent?[agentKey(agent)]:[]),...(user?[velocity,burst(user)]:[])
];

// No estimate can create sales revenue. Test against the pro-rata verified
// purchase basis of the exact credits this paid hold would consume.
export function requireMargin(s,rate,allocation) {
  const min=s.featureMargins[rate.feature]??s.marginPct;
  if(min===null||!allocation||!(allocation.purchased+allocation.voice))return;
  const basis=BigInt(allocation.purchasedBasis)+BigInt(allocation.voiceBasis);
  if(BigInt(rate.total)*100n>basis*BigInt(100-min))stop('margin',423);
}

export function stopped(tx,s,run,now) {
  if(run.agent&&current(tx.get(agentKey(run.agent)),s,now))return 'suspended';
  for(const provider of providers(run.rate)){
    const health=tx.get(providerKey(provider));
    if(health && (health.until>now || health.trial && health.trial!==run.id && health.trialUntil>now))
      return 'outage';
  }
  return null;
}

export function checkCompany(tx,s,run,now) {
  const hold=stopped(tx,s,run,now);
  if(hold)stop(hold,423);
  if(run.agent&&s.agentDailyUsd!==null) {
    const scope='agent:'+run.agent;
    const spent=tx.get('spent:'+run.day+':'+scope,0);
    const inFlight=tx.get('active:'+scope,{held:0}).held;
    if(spent+inFlight+run.rate.total>micros(s.agentDailyUsd))stop('agent_limit',429);
  }
}

export function recordAdmission(tx,s,r,now,alert) {
  // Exactly one already-authorized operation can test recovery. A quote
  // or a preflight never takes this slot or spends anything.
  for(const p of providers(r.rate)){
    const key=providerKey(p), health=tx.get(key);
    if(health?.until)tx.set(key,{...health,trial:r.id,trialUntil:r.expires});
  }
  const userKey=burst(r.user), state=tx.get(userKey,{starts:[],notified:0});
  state.starts=state.starts.filter(at=>at>now-minute).slice(-499);
  state.starts.push(now);
  if(state.starts.length>=s.burstCalls && (!state.notified||state.notified<=now-minute)) {
    state.notified=now;alert('burst',r.user);
  }
  tx.set(userKey,state);
  // Includes the current and four prior UTC minute buckets, regardless of
  // final provider invoices. Only count successful admissions.
  const m=Math.floor(now/minute);
  const v=tx.get(velocity,{buckets:[],notified:0});
  v.buckets=recent(v.buckets,now);
  let b=v.buckets.find(b=>b.minute===m);
  if(!b){b={minute:m,amount:0,calls:0};v.buckets.push(b);}
  b.amount=ensureInt(b.amount+r.rate.total);b.calls++;
  if(s.spikeUsd!==null && v.buckets.reduce((n,b)=>n+b.amount,0)>=micros(s.spikeUsd)
      && (!v.notified||v.notified<=now-5*minute)) {
    alert('spike',r.id);v.notified=now;
  }
  tx.set(velocity,v);
}

export function recordAgent(tx,s,r,spent,now,alert) {
  if(!r.agent||s.agentDailyUsd===null||spent<micros(s.agentDailyUsd))return;
  const k=agentKey(r.agent);
  if(current(tx.get(k),s,now))return;
  const until=(Math.floor(now/86400000)+1)*86400000;
  tx.set(k,{type:'agent',id:r.agent,until,limit:s.agentDailyUsd});
  alert('suspended',r.id);
}

// Server observations only. An ambiguous 5xx may trip a guard but cannot
// establish billable usage or release a hold. A 4xx alone is not an outage.
export function recordHealth(tx,s,r,outcome,signal,now,alert) {
  if(r.healthRecorded||outcome==='pending')return;
  const names=providers(r.rate);
  const affected=signal===true && names.length===1?names[0]:signal;
  for(const p of names){
    const k=providerKey(p), v=tx.get(k);
    const trial=v?.trial===r.id;
    if(v?.until&&!trial)continue; // Old in-flight work cannot reset a breaker.
    if(outcome==='completed'){
      if(v)tx.set(k,{type:'provider',id:p,failures:0,until:0});
    }else if(affected===p||trial) {
      const times=(v?.times||[]).filter(t=>t>now-5*minute).slice(-24);
      times.push(now);
      const until=trial||times.length>=s.outageFailures?now+s.cooldownSeconds*1000:0;
      tx.set(k,{type:'provider',id:p,failures:times.length,times,until});
      if(until)alert('outage',r.id);
      r.healthRecorded=true;
    }
  }
}

export function activeStops(records,s,now) {
  return records.filter(r=>r.type==='agent'?current(r,s,now):r.until>0)
    .map(r=>({type:r.type,id:r.id,until:new Date(r.until).toISOString(),
      state:r.until>now?'paused':r.trialUntil>now?'testing':'ready'}))
    .sort((a,b)=>a.id.localeCompare(b.id));
}

// Small fixed read for the visible spend monitor. No run, event or wallet scans.
export async function monitor(store,mode,now) {
  const asOf=new Date(now).toISOString(),day=asOf.slice(0,10),month=day.slice(0,7);
  const spent=period=>'spent:'+period+':global:*';
  const rows=await store.read(['policy','active:global:*',spent(day),spent(month),velocity]);
  const cfg=rows.policy?.v??initial();
  const active=rows['active:global:*']?.v??{count:0,held:0};
  const buckets=recent(rows[velocity]?.v.buckets||[],now);
  const total=period=>mode==='enforce'?((rows[spent(period)]?.v??0)+active.held)/USD:null;
  return {version:cfg.version,mode,asOf,dayReservedUsd:total(day),monthReservedUsd:total(month),
    heldUsd:mode==='enforce'?active.held/USD:null,active:active.count,
    recentCalls:buckets.reduce((n,b)=>n+b.calls,0),
    recentUsd:mode==='enforce'?buckets.reduce((n,b)=>n+b.amount,0)/USD:null};
}
