import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {atomic,rows} from './store.mjs';
import {ONE,USD,stop,initial,policy,tariff,okInt,ensureInt,validId,validUser} from './catalog.mjs';

import {defaults,settings,companyKeys,requireMargin,checkCompany,stopped,recordAdmission,recordAgent,recordHealth} from './company.mjs';
import {marginBand,marginKey,pilotAdmission,pilotMargins} from './company.mjs';

const money=usd=>Math.round(usd*USD);
const parts=['included','starter','voice','purchased'];
const values=obj=>Object.values(obj).reduce((sum,x)=>sum+x,0);
const validKey=s=>typeof s==='string'&&s.length>=8&&s.length<=256;
const maxLots=64;
const storeDigest=/^(apple|google):[a-f0-9]{64}$/;
const orderDigest=/^[a-f0-9]{64}$/;
const proportional=(net,ticks,total)=>Number(BigInt(net)*BigInt(ticks)/BigInt(total));
const opened=r=>r && ['held','pending','review'].includes(r.status);
const account=user=>({user,voice:0,purchased:0,held:0,voiceBasis:0,purchasedBasis:0,
  limits:null,month:'',included:0,devices:[],capacity:0,notices:[]});
const total=w=>w.purchased+w.voice;
const walletKey=u=>'wallet:'+u;
const rkey=id=>'run:'+id;
const profileKeys=(scopes,day)=>scopes.flatMap(s=>['active:'+s,'spent:'+day+':'+s,'spent:'+day.slice(0,7)+':'+s]);
const threshold=(w)=>{
  if(!w.capacity)return [];
  const flags=[25,10,5].filter(n=>(total(w)+w.held)*100<=w.capacity*n&&!w.notices.includes(n));
  w.notices.push(...flags);
  return flags;
};
// Member credit is independent of old voice-only packs. The old held
// field tracks paid liabilities. eligibleHeld tracks unspent allocations,
// including free credits, across all concurrent reservations in this wallet.
const bump=w=>{w.creditVersion=ensureInt((w.creditVersion??0)+1);};
const includedOf=w=>w.included+(w.starter??0);
const memberBalance=w=>includedOf(w)+w.purchased;
function resetMemberThresholds(w) {
  w.memberCapacity=memberBalance(w)+(w.eligibleHeld??0);
  w.memberNotices=[];
}
// Track the highest verified grant, not the available balance. Spends, holds,
// and a down/up tier change must never make the same credits issuable again.
function syncAllowance(w,month,grant) {
  w.starter??=0;
  if(w.month>month)stop('quote_changed');
  if(w.month!==month){
    w.month=month;
    w.included=grant;
  }else if(okInt(w.monthlyGranted)&&grant>w.monthlyGranted){
    w.included=ensureInt(w.included+grant-w.monthlyGranted);
  }else{
    // Older wallets do not identify this month's original grant. Do not
    // infer it from an already spent balance or issue a duplicate.
    return false;
  }
  w.monthlyGranted=grant;
  resetMemberThresholds(w);
  return true;
}
function available(w,feature,member=false) {
  return memberBalance(w)+(feature==='voice'&&!member?w.voice:0);
}
function usageParts(run,ticks) {
  const held=run.allocation;
  const included=Math.min(ticks,includedOf(held));
  const legacy=Math.min(ticks-included,held.voice);
  const purchased=ticks-included-legacy;
  return {included,legacy,purchased,eligible:included+purchased};
}
function progress(w,r,ticks) {
  const {eligible}=usageParts(r,ticks);
  if(r.trackHold && eligible!==(r.liveSpent??0)){
    w.eligibleHeld=ensureInt(w.eligibleHeld+(r.liveSpent??0)-eligible);
    r.liveSpent=eligible;
    bump(w);
  }
}
function memberThresholds(w) {
  const value=memberBalance(w)+(w.eligibleHeld??0);
  const notices=w.memberNotices??=[];
  const flags=w.memberCapacity?[25,10,5].filter(n=>value*100<=w.memberCapacity*n&&!notices.includes(n)):[];
  notices.push(...flags);
  return flags;
}
// Never return another session's hold as spendable funds. Per-call usage
// remains stable across duplicate settlement, even when the wallet changes.
function reading(w,r,closed,warnings=[],ticks=closed?r.used+(r.applied??0):0) {
  const split=usageParts(r,ticks);
  const leftover=r.rate.amount-ticks;
  return {closed,warnings,remaining:available(w,r.feature,r.member)/ONE,
    heldCredits:closed?0:leftover/ONE,usedCredits:ticks/ONE,includedUsed:split.included/ONE,
    purchasedUsed:split.purchased/ONE,releasedCredits:closed?(leftover-(r.expiredIncluded??0))/ONE:0,
    creditVersion:w.creditVersion??0};
}
// A verified store pack may be spent before proceeds are known. Keep those
// ticks out of the pooled paid basis until its own evidence arrives. A lot is
// retained while it has unresolved holds. Completed historical runs need only
// immutable offsets into the purchase, never a list of jobs on the wallet.
function compactLots(w) {
  if(!w.lots)return;
  w.lots=w.lots.filter(lot=>{
    if(lot.held || (lot.free && lot.net===null))return true;
    if(lot.free){
      const key=lot.bucket+'Basis';
      const used=ensureInt(lot.total-lot.free);
      w[key]=ensureInt(w[key]+(lot.net-proportional(lot.net,used,lot.total)));
    }
    return false;
  });
}
function allocatePaid(w,held,name,amount){
  const basis=name+'Basis';
  const priority=lot=>lot.net!==null?0:okInt(lot.provisionalMicros)?1:2;
  const lots=(w.lots??[]).filter(x=>x.bucket===name&&x.free>0)
    .sort((a,b)=>priority(a)-priority(b));
  const pooled=ensureInt(w[name]-lots.reduce((sum,x)=>sum+x.free,0));
  const debit=Math.min(pooled,amount);
  held[basis]=debit?proportional(w[basis],debit,pooled):0;
  w[basis]-=held[basis];
  let rest=amount-debit;
  for(const lot of lots){
    if(!rest)break;
    const ticks=Math.min(rest,lot.free);
    lot.free-=ticks;
    lot.held+=ticks;
    rest-=ticks;
    (held.lots??=[]).push({ref:lot.ref,bucket:name,ticks});
    if(lot.net===null){
      held.pendingBasis=true;
      if(okInt(lot.provisionalMicros)){
        held.provisionalBasis=ensureInt((held.provisionalBasis??0)+proportional(lot.provisionalMicros,ticks,lot.total));
      }else held.missingBasis=true;
    }else held.knownFloor=ensureInt((held.knownFloor??0)+proportional(lot.net,ticks,lot.total));
  }
  if(rest)stop('invalid_amount',400);
}
function take(w,ticks,feature,member=false) {
  const held={included:0,starter:0,voice:0,purchased:0,voiceBasis:0,purchasedBasis:0};
  for(const name of parts){
    if(name==='voice'&&(feature!=='voice'||member))continue;
    const amount=held[name]=Math.min(w[name],ticks);
    if(name!=='included'&&name!=='starter'&&amount)allocatePaid(w,held,name,amount);
    w[name]-=amount;
    ticks-=amount;
  }
  if(ticks)stop('insufficient_gas',402);
  w.held+=held.voice+held.purchased;
  w.eligibleHeld=ensureInt((w.eligibleHeld??0)+includedOf(held)+held.purchased);
  bump(w);
  return held;
}
function settlePaid(w,out,h,name,consumed) {
  const pieces=(h.lots??[]).filter(x=>x.bucket===name);
  const pooled=ensureInt(h[name]-pieces.reduce((sum,x)=>sum+x.ticks,0));
  const debit=Math.min(consumed,pooled);
  const basis=name+'Basis';
  const earned=debit?proportional(h[basis],debit,pooled):0;
  w[basis]=ensureInt(w[basis]+(h[basis]-earned));
  out.revenue=ensureInt(out.revenue+earned);
  let rest=consumed-debit;
  for(const piece of pieces){
    const lot=w.lots?.find(x=>x.ref===piece.ref&&x.bucket===name);
    if(!lot||lot.held<piece.ticks)stop('invalid_amount',400);
    const used=Math.min(rest,piece.ticks);
    const start=ensureInt(lot.total-lot.free-lot.held),end=start+used;
    lot.held-=piece.ticks;
    lot.free+=piece.ticks-used;
    rest-=used;
    if(!used)continue;
    // Consecutive intervals partition the exact net amount, including the
    // last microdollar, even when two holds finish out of reservation order.
    if(lot.net===null)(out.pendingProceeds??=[]).push({ref:piece.ref,start,end});
    else out.revenue=ensureInt(out.revenue+
      (proportional(lot.net,end,lot.total)-proportional(lot.net,start,lot.total)));
  }
  if(rest)stop('invalid_amount',400);
}
function settle(w,run,ticks) {
  const h=run.allocation;
  const out={used:0,applied:0,revenue:0};
  if(run.trackHold)w.eligibleHeld=ensureInt(w.eligibleHeld-(includedOf(h)+h.purchased-(run.liveSpent??0)));
  bump(w);
  for(const name of parts) {
    const consumed=Math.min(ticks,h[name]??0);
    const returned=(h[name]??0)-consumed;
    if(name==='included'||name==='starter') {
      if(name==='starter')w.starter=(w.starter??0)+returned;
      else if(w.month===run.month)w.included+=returned;
      else if(returned){
        // An old monthly hold may still pay for this call, but unused
        // expired credit must not be reported as returned on any retry.
        out.expiredIncluded=returned;
        w.memberCapacity=Math.max(0,(w.memberCapacity??0)-returned);
      }
      out.applied+=consumed;
    }else{
      w.held-=h[name];
      w[name]+=returned;
      out.used+=consumed;
      settlePaid(w,out,h,name,consumed);
    }
    ticks-=consumed;
  }
  compactLots(w);
  if(out.pendingProceeds){
    out.knownRevenue=out.revenue;
    out.revenue=null;
  }
  return out;
}

// Project verified proceeds into read-only run snapshots. Finalization never
// needs an unbounded transaction updating every historical use of a pack.
export async function projectProceeds(store,runs) {
  const pending=runs.filter(r=>r.pendingProceeds?.length);
  if(!pending.length)return;
  const refs=[...new Set(pending.flatMap(r=>r.pendingProceeds.map(x=>x.ref)))];
  const receipts=new Map();
  for(let i=0;i<refs.length;i+=96){
    const batch=await store.read(refs.slice(i,i+96));
    for(const [ref,row] of Object.entries(batch))receipts.set(ref,row.v);
  }
  for(const run of pending){
    let amount=run.knownRevenue,verified=true;
    for(const {ref,start,end} of run.pendingProceeds){
      const receipt=receipts.get(ref);
      const net=receipt?.netMicros??receipt?.provisionalMicros;
      if(!okInt(receipt?.netMicros))verified=false;
      if(!okInt(net)||!okInt(receipt.ticks)||!receipt.ticks||
          !okInt(start)||!okInt(end,receipt.ticks)||end<=start){amount=null;break;}
      amount=ensureInt(amount+(proportional(net,end,receipt.ticks)-proportional(net,start,receipt.ticks)));
    }
    run.revenue=verified?amount:null;
    run.projectedRevenue=amount;
  }
}
function checkPolicy(all,s,defaultUser,w){
  const entry=all.policies.find(p=>p.scope+':'+p.id===s);
  if(s.startsWith('user:')) {
    const limits=[entry,defaultUser,w.limits].filter(Boolean);
    if(!limits.length)return null;
    const min=field=>Math.min(...limits.map(x=>x[field]));
    return {paused:limits.some(x=>x.paused),dailyUsd:min('dailyUsd'),monthlyUsd:min('monthlyUsd'),concurrent:min('concurrent')};
  }
  return entry;
}
function fallbackBudget(scope,id,limits){
  return limits?policy({...limits,scope,id,paused:limits.paused===true}):null;
}
function pricing(cfg,owner,actor,feature,units,opts) {
  // Access through a signed-in Live Convo route always uses that
  // member's allowance, even on developer or owner accounts.
  const developer=!opts.member&&cfg.developer(actor)===true;
  const group=opts.agent;
  if(group&&!validId(group))stop('invalid_agent',400);
  const rate=tariff({feature,units,preserve:opts.preserve||developer||opts.worker,
    includedSeconds:opts.includedSeconds},cfg.cards);
  const scopes={'global:*':rate.total,['feature:'+feature]:rate.total,['user:'+owner]:rate.total};
  for(const [provider,cap] of Object.entries(rate.providerMicros))scopes['provider:'+provider]=cap;
  if(group)scopes['agent:'+group]=rate.total;
  if(opts.background)scopes['background:*']=rate.total;
  return {rate,scopes};
}
// One credit can pay for a minute of sharing OR a teammate reply.
// Keep the more expensive alternative available in each shared budget.
// No funds are held for extras until the caller separately approves them.
function extrasBudget(cfg,reserve) {
  const result={};
  if(!reserve)return result;
  for(const feature of ['camera','conference']){
    if(!cfg.cards?.[feature]?.approved)continue;
    const rate=tariff({feature,units:1},cfg.cards);
    const costs={total:rate.total,...rate.providerMicros};
    for(const [name,unit] of Object.entries(costs)){
      const amount=(BigInt(unit)*BigInt(ONE)*BigInt(reserve)+BigInt(rate.ticks-1))/BigInt(rate.ticks);
      result[name]=Math.max(result[name]??0,ensureInt(Number(amount)));
    }
  }
  return result;
}
export function ledger(cfg) {
  const {store,secret,now=Date.now}=cfg;
  const pilot=cfg.marginPilot===true;
  if(!store||!secret||secret.length<24)stop('ledger_unavailable',503);
  const time=()=>new Date(now()).toISOString();
  const digest=(...args)=>createHmac('sha256',secret).update(JSON.stringify(args)).digest('hex');
  function who(actor){
    if(!validKey(actor?.id))stop('sign_in',401);
    return 'u_'+digest('identity',actor.id).slice(0,20);
  }
  function signature(data){
    const value=Buffer.from(JSON.stringify(data)).toString('base64url');
    return value+'.'+digest('approval',value);
  }
  function claims(token) {
    if(typeof token!=='string'|| !/^[\w-]{4,1200}\.[a-f0-9]{64}$/.test(token))stop('invalid_approval',403);
    const [v,mac]=token.split('.');
    if(!timingSafeEqual(Buffer.from(mac),Buffer.from(digest('approval',v))))stop('invalid_approval',403);
    const data=JSON.parse(Buffer.from(v,'base64url'));
    if(data.until<=now())stop('quote_expired',409);
    return data;
  }
  const event=(tx,type,u,data)=>tx.event({time:time(),type,user:u,...data});
  async function flag(u,kind,ref=u) {
    await atomic(store,['policy'],tx=>event(tx,'alert',u,{kind,ref}));
  }
  async function configure(input,actor) {
    const rule=policy(input);
    return atomic(store,['policy'],tx=>{
      const all=tx.get('policy',initial());
      if(input.version!==all.version)stop('settings_changed');
      all.policies=all.policies.filter(x=>x.scope!==rule.scope||x.id!==rule.id);
      if(all.policies.length>=1000)stop('policy_capacity');
      all.policies.push(rule);
      all.version++;
      tx.set('policy',all);
      event(tx,'policy',who(actor),{rule,version:all.version});
      return all;
    });
  }
  async function configureCompany(input,actor) {
    const next=settings(input?.settings);
    if(pilot&&((next.marginPct??0)<pilotMargins.minimumPct||
      Object.values(next.featureMargins).some(x=>x<pilotMargins.minimumPct)))stop('invalid_company',400);
    return atomic(store,['policy'],tx=>{
      const all=tx.get('policy',initial());
      if(input.version!==all.version)stop('settings_changed');
      all.company=next;
      delete all.marginOverride;
      all.version++;
      tx.set('policy',all);
      event(tx,'company',who(actor),{settings:next,version:all.version});
      return all;
    });
  }
  // Called only by the gateway after checking owner identity and origin.
  // The exception is single-feature, bounded and cannot bypass the emergency stop.
  async function overrideMargin(input,actor){
    if(!pilot)stop('disabled',403);
    const {feature,minutes,version,confirm}=input??{};
    if(!validId(feature)||!Object.hasOwn(cfg.cards,feature)||!cfg.cards[feature]?.approved||
       !okInt(minutes,60)||!okInt(version)||confirm!==true||
       Object.keys(input).sort().join(',')!=='confirm,feature,minutes,version')stop('invalid_override',400);
    const owner=who(actor);
    return atomic(store,['policy'],tx=>{
      const all=tx.get('policy',initial());
      if(version!==all.version)stop('settings_changed');
      if(!minutes&&all.marginOverride?.feature!==feature)stop('invalid_override',400);
      const rule=all.company??defaults;
      if(minutes&&Math.max(rule.marginPct??0,rule.featureMargins[feature]??0)>pilotMargins.minimumPct)
        stop('invalid_override',400);
      const override=minutes?{feature,minimumPct:pilotMargins.emergencyPct,until:now()+minutes*60000}:null;
      const previous=all.marginOverride??null;
      all.marginOverride=override;
      all.version++;
      tx.set('policy',all);
      event(tx,'margin_override',owner,{version:all.version,feature,previous,override});
      return {version:all.version,override};
    });
  }
  // Service boundary only. The authenticated store verifier binds the buyer,
  // app and product, and the server catalog supplies the pack size. A store
  // lookup cannot assert net proceeds. Only settled evidence supplies money.
  async function grant({user,receipt,product,seconds,netMicros,voiceOnly,verified,
      storeVerified=false,consumed,orderHash=null,provisionalMicros=null,existingOnly=false}) {
    const u=who(user),key=walletKey(u);
    if(verified!==true||!validKey(receipt)||!validId(product)||!okInt(seconds,360000)||!seconds||
      typeof voiceOnly!=='boolean'||typeof storeVerified!=='boolean'||typeof existingOnly!=='boolean'||
      (provisionalMicros!==null&&(!storeVerified||!okInt(provisionalMicros,100000000000)))||
      (orderHash!==null&&(typeof orderHash!=='string'||!orderDigest.test(orderHash)))||
      (storeVerified?netMicros!==null||typeof consumed!=='boolean'||!storeDigest.test(receipt)||
        /(?:^|[._-])brain(?:[._-]|$)/i.test(product):
        !okInt(netMicros,100000000000)||consumed!==undefined))stop('invalid_receipt',400);
    const ref='purchase:'+digest('receipt',receipt);
    const order=orderHash===null?null:'purchaseOrder:'+digest('order',orderHash);
    const ticks=seconds*1000;
    const hash=digest('grant',u,product,ticks,netMicros,voiceOnly);
    const identity=digest('grantTerms',u,product,ticks,voiceOnly);
    return atomic(store,[key,ref,...(order?[order]:[])],tx=>{
      const prior=tx.get(ref);
      if(!prior&&(consumed||existingOnly))stop('invalid_receipt',409);
      if(order){
        const linked=tx.get(order);
        if((linked&&linked.ref!==ref)||(prior?.order&&prior.order!==order))stop('receipt_conflict');
        if(!linked)tx.set(order,{ref});
      }
      if(prior){
        // Older, hash-only receipts need an exact final-evidence replay before
        // a store retry can safely be recognized without knowing the proceeds.
        if(!prior.identity){
          if(storeVerified||prior.hash!==hash)stop('receipt_conflict');
          tx.set(ref,{hash,identity,ticks,netMicros,order});
          return false;
        }
        if(prior.identity!==identity||
           (!storeVerified&&prior.netMicros!==null&&prior.netMicros!==netMicros))stop('receipt_conflict');
        const finalize=!storeVerified&&prior.netMicros===null;
        const estimate=storeVerified&&provisionalMicros!==null&&prior.netMicros===null;
        if(estimate&&prior.provisionalMicros!=null&&prior.provisionalMicros!==provisionalMicros)
          stop('receipt_conflict');
        const backfill=estimate&&prior.provisionalMicros==null;
        if(backfill){
          const w=tx.get(key);
          if(!w)stop('invalid_receipt',409);
          const lot=w.lots?.find(x=>x.ref===ref);
          if(lot){
            if(lot.net!==null||lot.total!==ticks)stop('receipt_conflict');
            lot.provisionalMicros=provisionalMicros;
            tx.set(key,w);
          }
          prior.provisionalMicros=provisionalMicros;
        }
        if(finalize){
          const w=tx.get(key);
          if(!w)stop('invalid_receipt',409);
          const lot=w.lots?.find(x=>x.ref===ref);
          if(lot){
            if(lot.net!==null||lot.total!==ticks)stop('receipt_conflict');
            lot.net=netMicros;
            compactLots(w);
            tx.set(key,w);
          }
          // A fully spent pack has no remaining lot. Its settled operations
          // still resolve against this receipt using their stored intervals.
          prior.netMicros=netMicros;
          prior.hash=hash;
          if(pilot&&prior.provisionalMicros!=null&&prior.provisionalMicros!==netMicros)
            event(tx,'margin_notice',null,{detail:'store_variance',product,
              deltaMicros:netMicros-prior.provisionalMicros});
          event(tx,'proceeds',u,{product,netMicros});
        }
        if(finalize||backfill||(order&&!prior.order))tx.set(ref,{...prior,order:prior.order??order});
        return false;
      }
      const w=tx.get(key,account(u)),bucket=voiceOnly?'voice':'purchased';
      if(storeVerified){
        w.lots??=[];
        if(w.lots.length>=maxLots)stop('pending_capacity',503);
        w.lots.push({ref,bucket,total:ticks,held:0,free:ticks,net:null,provisionalMicros});
      }else w[bucket+'Basis']=ensureInt(w[bucket+'Basis']+netMicros);
      w[bucket]=ensureInt(w[bucket]+ticks);
      w.capacity=total(w)+w.held;w.notices=[];
      if(!voiceOnly)resetMemberThresholds(w);
      bump(w);
      tx.set(key,w);tx.set(ref,{hash,identity,ticks,netMicros,order,provisionalMicros});
      event(tx,'purchase',u,{ticks,product,netMicros,voiceOnly});
      return true;
    });
  }
  // Only the trusted profile adapter supplies these values. A starter
  // allowance belongs to the account, survives monthly resets, and is never
  // counted as a purchase or credited twice after a tier change or retry.
  async function activate(actor,monthly,starter) {
    const u=who(actor),key=walletKey(u),month=time().slice(0,7);
    ensureInt(monthly);
    if(!okInt(starter,5))stop('invalid_starter',503);
    return atomic(store,[key],tx=>{
      const w=tx.get(key,account(u));
      const first=starter>0&&!w.starterIssued;
      if(!syncAllowance(w,month,monthly)&&!first)return;
      if(first){
        w.starter=starter*ONE;
        w.starterIssued=true;
        event(tx,'starter',u,{included:w.starter});
      }
      resetMemberThresholds(w);bump(w);tx.set(key,w);
    });
  }
  async function personal(actor,limits) {
    const u=who(actor),key=walletKey(u);
    return atomic(store,[key],tx=>{
      const w=tx.get(key,account(u));
      const {dailyCredits,monthlyCredits}=limits;
      if(!okInt(dailyCredits,100000)||!okInt(monthlyCredits,1000000)||dailyCredits>monthlyCredits)
        stop('invalid_limit',400);
      w.personal={dailyCredits,monthlyCredits};
      tx.set(key,w);
      event(tx,'settings',u,{personal:w.personal});
    });
  }
  async function admission(input) {
    const {user,feature,units,approval,key,device,fingerprint,agent,background=false,preflight=false}=input;
    const u=who(user);
    if(!validKey(fingerprint))stop('invalid_request',400);
    const flexible=input.member===true&&input.includedSeconds===0&&
      ['voice','voice_pro','video_call','camera'].includes(feature);
    const reserve=input.reserveCredits??0;
    if(!okInt(reserve,1000)||reserve&&(!flexible||feature==='camera'))stop('invalid_reserve',400);
    const extra=reserve*ONE;
    const budget=extrasBudget(cfg,reserve);
    const forExtras=name=>name.startsWith('feature:')?0:
      name.startsWith('provider:')?(budget[name.slice(9)]??0):(budget.total??0);
    if(!okInt(units,86400)||!units)stop('invalid_item',400);
    // Price one second before sizing a member call so a lower configured
    // maximum can bound the quote instead of disabling this feature.
    const base=pricing(cfg,u,user,feature,flexible?1:units,input);
    const nowIso=time(), day=nowIso.slice(0,10), month=day.slice(0,7);
    const ticket=approval?claims(approval):null;
    const requestKey=ticket?.key||key;
    const id='r_'+digest('operation',u,requestKey||randomUUID()).slice(0,32);
    const wk=walletKey(u),rk=rkey(id),dupe='recent:'+digest('recent',u,feature,fingerprint);
    const dkey='gas:'+u+':'+day,mkey='gas:'+u+':'+month;
    const names=Object.keys(base.scopes);
    const keys=[wk,rk,dupe,'policy',dkey,mkey,...profileKeys(names,day),...companyKeys(base.rate,agent,u)];
    if(pilot)keys.push(marginKey(feature));
    const included=ensureInt(input.planGrant||0);
    const defaultUser=fallbackBudget('user',u,cfg.defaultUser);
    return atomic(store,keys,tx=>{
      const all=tx.get('policy',initial());
      const w=tx.get(wk,account(u));
      syncAllowance(w,month,included);
      // A member with a small balance can buy a shorter call. Initial
      // quotes consider whole affordable seconds and personal ceilings.
      // Approval must bind exactly those seconds even if a top-up arrives.
      let quantity=units,includedOnly=false;
      if(pilot&&input.member&&tx.get(marginKey(feature))?.until>now())
        stop('margin',423,{detail:'verified_emergency'});
      if(flexible){
        if(ticket){
          if(!okInt(ticket.seconds,units)||!ticket.seconds)stop('quote_changed');
          quantity=ticket.seconds;
        }else{
          const cap=w.personal;
          const spending=cap?Math.max(0,Math.min(w.purchased,
            cap.dailyCredits*ONE-w.held-tx.get(dkey,0),
            cap.monthlyCredits*ONE-w.held-tx.get(mkey,0))):w.purchased;
          const seconds=Math.floor((includedOf(w)+spending-extra)/base.rate.ticks);
          if(seconds<1)stop(memberBalance(w)>=base.rate.ticks+extra?'personal_limit':'insufficient_gas',
            memberBalance(w)>=base.rate.ticks+extra?429:402);
          quantity=Math.min(quantity,seconds,cfg.cards[feature].maxUnits??units);
          for(const name of names){
            const policy=checkPolicy(all,name,defaultUser,w);
            if(!policy||policy.paused)continue; // Denied by the checks below.
            const held=tx.get('active:'+name,{held:0}).held;
            const dayLeft=money(policy.dailyUsd)-tx.get('spent:'+day+':'+name,0)-held;
            const monthLeft=money(policy.monthlyUsd)-tx.get('spent:'+month+':'+name,0)-held;
            quantity=Math.min(quantity,Math.floor((Math.min(dayLeft,monthLeft)-forExtras(name))/base.scopes[name]));
          }
          if(quantity<1)stop('limit',429);
          // A mixed quote can miss the floor even when either part works
          // separately. Only a fresh quote can switch to included time.
          // The normal signed approval binds seconds and a zero paid limit.
          const free=Math.floor(includedOf(w)/base.rate.ticks);
          if(pilot&&feature!=='camera'&&free>0&&quantity>free){
            const proposed=pricing(cfg,u,user,feature,quantity,input).rate;
            const preview=take(structuredClone(w),proposed.amount,feature,true);
            try{pilotAdmission(tx,all,proposed,preview,now());}
            catch(err){
              if(err.code!=='margin'||!['below_target','warning','below_minimum','emergency','missing_basis'].includes(err.detail))throw err;
              quantity=free;
              includedOnly=true;
            }
          }
        }
      }
      const {rate,scopes}=quantity===base.rate.units?base:pricing(cfg,u,user,feature,quantity,input);
      const hash=digest('action',u,fingerprint,rate,agent||'',!!background,reserve,!!input.member);
      if(ticket&&ticket.hash!==hash)stop('quote_changed',409);
      const original=tx.get(rk);
      if(original)stop('duplicate',409,{ref:id});
      const recent=tx.get(dupe);
      if(recent && (recent.until>now()||recent.open))stop('duplicate',409,{ref:recent.id});
      if(ticket&&ticket.version!==all.version)stop('quote_changed');
      const price=Math.max(0,rate.amount-includedOf(w));
      const remaining=available(w,feature,input.member);
      if(extra&&remaining<rate.amount+extra)stop('insufficient_gas',402);
      if(ticket&&ticket.max<price)stop('quote_changed');
      const cap=w.personal;
      const usedToday=tx.get(dkey,0),usedMonth=tx.get(mkey,0);
      const guardedPrice=Math.max(0,rate.amount+extra-includedOf(w));
      if(guardedPrice && cap && (guardedPrice+w.held+usedToday>cap.dailyCredits*ONE || guardedPrice+w.held+usedMonth>cap.monthlyCredits*ONE))stop('personal_limit',429);
      for(const s of names) {
        const p=checkPolicy(all,s,defaultUser,w);
        if(!p) {
          if(s.startsWith('agent:')||s.startsWith('feature:')||s.startsWith('provider:')||s.startsWith('user:'))
            stop('limit_not_set',429);
          continue;
        }
        if(p.paused)stop('paused',423);
        const active=tx.get('active:'+s,{count:0,held:0});
        if(active.count>=p.concurrent||active.held+scopes[s]+forExtras(s)+tx.get('spent:'+day+':'+s,0)>money(p.dailyUsd)
           ||active.held+scopes[s]+forExtras(s)+tx.get('spent:'+month+':'+s,0)>money(p.monthlyUsd))
          stop('limit',429);
      }
      const guards=all.company??defaults;
      checkCompany(tx,guards,{id,rate,day,agent},now());
      let marginCheck;
      if(price&&remaining>=rate.amount&&(pilot||(guards.featureMargins[feature]??guards.marginPct)!==null)){
        const preview=take(structuredClone(w),rate.amount,feature,input.member);
        if(pilot)marginCheck=pilotAdmission(tx,all,rate,preview,now());
        else {
          if(preview.pendingBasis)stop('margin',423);
          preview.purchasedBasis=ensureInt(preview.purchasedBasis+(preview.knownFloor??0));
          requireMargin(guards,rate,preview);
        }
      }
      // Signed quote binds an operation, user, exact request, rate, policy
      // version and maximum debit. Replays never dispatch a second job.
      if(!ticket&&!input.worker&&(rate.amount>0||input.confirm===true)){
        const until=now()+120000;
        const token=signature({hash,key:validKey(key)?key:randomUUID(),until,version:all.version,max:price,
          ...(flexible?{seconds:quantity}:{})});
        const quote={token,feature,units:quantity,unit:rate.unit,maxCredits:price/ONE,includedCredits:(rate.amount-price)/ONE,
          ...(includedOnly?{includedOnly:true}:{}),
          ...(flexible?{reserveCredits:reserve,voiceMode:feature==='voice'?'economy':'premium'}:{}),
          available:(remaining-includedOf(w))/ONE,expiresAt:new Date(until).toISOString()};
        stop(price>remaining-includedOf(w)?'insufficient_gas':'approval_required',402,{quote});
      }
      if(!validKey(requestKey))stop('request_key_required',428);
      if(rate.amount>remaining)stop('insufficient_gas',402);
      if(preflight)return {id,preflight:true};
      if(device){
        const fingerprint=digest('device',u,device);
        w.devices=w.devices.filter(x=>now()-x.at<3600000&&x.fingerprint!==fingerprint);
        w.devices.push({at:now(),fingerprint});
        if(w.devices.length>=4)event(tx,'alert',u,{kind:'sharing',ref:u});
        if(w.devices.length>12)w.devices=w.devices.slice(-12);
      }
      const allocation=take(w,rate.amount,feature,input.member);
      const run={id,user:u,agent:agent||null,feature,rate,scopes,day,month,status:'held',time:nowIso,
        expires:now()+Math.max(15*60000,(input.duration||0)*1000+120000),allocation,
        paid:price,dupe,background,member:!!input.member,trackHold:true,reported:0,cost:null,
        used:0,revenue:allocation.pendingBasis?null:0};
      if(marginCheck){
        run.marginCheck=marginCheck;
        if(['warning','below_minimum'].includes(marginCheck.band))event(tx,'margin_notice',null,
          {ref:id,feature,detail:'projected_'+marginCheck.band,override:marginCheck.override});
      }
      for(const s of names){
        const k='active:'+s,active=tx.get(k,{count:0,held:0});
        active.count++;active.held+=scopes[s];tx.set(k,active);
      }
      recordAdmission(tx,guards,run,now(),(kind,ref)=>event(tx,'alert',u,{kind,ref}));
      tx.set(wk,w);tx.set(rk,run);tx.set(dupe,{id,open:true,until:now()+60000});
      // Open holds count across midnight until closed. Closed spend counts once on settlement day.
      event(tx,'held',u,{ref:id,feature,ticks:price});
      return {id,...reading(w,run,false),maxSeconds:quantity};
    });
  }
  async function reserve(input) {
    try{return await admission(input);}catch(e){
      if(pilot&&e.code==='margin'){
        await atomic(store,['policy'],tx=>event(tx,'alert',null,
          {kind:'margin',ref:input.feature,detail:e.detail})).catch(()=>{});
        throw e;
      }
      const alert={margin:'margin',agent_limit:'agent_limit',duplicate:'duplicate',paused:'paused',unpriced:'unpriced',limit:'limit',limit_not_set:'limit'};
      if(Object.hasOwn(alert,e.code))await flag(who(input.user),alert[e.code],e.ref).catch(()=>{});
      throw e;
    }
  }
  async function load(id,user) {
    const k=rkey(id);
    const r=(await store.read([k]))[k]?.v;
    if(!r || (user&&who(user)!==r.user))stop('unknown_operation',404);
    return r;
  }
  const jobKey=(u,jobId)=>'job:'+digest('job',u,jobId);
  // Only a closed, fully matched paid reservation can change its feature's
  // emergency state. Forecasts never trigger a pause for unrelated buyers.
  function reviewVerified(tx,r,revenue){
    if(!pilot||r.marginReviewed||!r.marginCheck||!r.used||!okInt(revenue)||!okInt(r.cost))return;
    const {feature,id:ref}=r;
    const band=marginBand(revenue,r.cost);
    r.marginReviewed={revenue,cost:r.cost,band,at:time()};
    if(r.cost>r.rate.total)event(tx,'margin_notice',null,
      {feature,ref,detail:'provider_overrun',deltaMicros:r.cost-r.rate.total});
    if(['warning','below_minimum','emergency'].includes(band))
      event(tx,'margin_notice',null,{feature,ref,detail:'verified_'+band});
    if(band==='emergency'){
      const until=now()+86400000;
      tx.set(marginKey(feature),{feature,until,ref});
      event(tx,'alert',null,{kind:'margin',ref,feature,detail:'verified_emergency',until});
    }
  }
  // Daily recovery for late proceeds. Net and actual evidence are immutable.
  // Mark each reservation once, even if two workers scan the same minute.
  async function reviewMargins(){
    if(!pilot)return {reviewed:0,pending:0};
    const waiting=(await rows(store,{prefix:'run:'})).filter(r=>
      r.marginCheck&&!r.marginReviewed&&r.used&&okInt(r.cost)&&!opened(r));
    await projectProceeds(store,waiting);
    let reviewed=0,pending=0;
    for(const record of waiting){
      if(!okInt(record.revenue)){pending++;continue;}
      const k=rkey(record.id);
      const saved=await atomic(store,[k,marginKey(record.feature)],tx=>{
        const r=tx.get(k);
        if(!r||r.marginReviewed||opened(r)||r.cost!==record.cost) return false;
        reviewVerified(tx,r,record.revenue);
        if(!r.marginReviewed)return false;
        tx.set(k,r);
        return true;
      });
      if(saved)reviewed++;
    }
    return {reviewed,pending};
  }
  async function finish({id,user,outcome,units,jobId,costs,outageProvider}) {
    const previous=await load(id,user);
    const {feature,user:u}=previous;
    const at=time(),today=at.slice(0,10),nowMonth=at.slice(0,7);
    const names=Object.keys(previous.scopes);
    const wk=walletKey(u),rk=rkey(id),dk='gas:'+u+':'+today,mk='gas:'+u+':'+nowMonth;
    if(jobId!=null && (typeof jobId!=='string'||!jobId||jobId.length>512))stop('invalid_job',400);
    const jk=jobId?jobKey(u,jobId):null;
    return atomic(store,[wk,rk,previous.dupe,dk,mk,...profileKeys(names,today),'policy',
      ...companyKeys(previous.rate,previous.agent),...(pilot?[marginKey(feature)]:[]),...(jk?[jk]:[])],tx=>{
      const r=tx.get(rk),w=tx.get(wk);
      // A cleanup worker has no current tier evidence. Expire old credit
      // now and let the next verified profile read supply the new allowance.
      syncAllowance(w,nowMonth,0);
      if(!opened(r))return reading(w,r,true);
      if(jk) {
        if(tx.get(jk)?.id && tx.get(jk).id!==id)stop('job_conflict');
        tx.set(jk,{id});
      }
      const guards=tx.get('policy',initial()).company??defaults;
      const alert=(kind,ref)=>event(tx,'alert',u,{kind,ref});
      recordHealth(tx,guards,r,outcome,outageProvider,now(),alert);
      if(outcome==='pending'||outcome==='unknown') {
        if(r.status!=='review'){
          r.status=outcome==='pending'&&jk?'pending':'review';
          if(r.status==='review')event(tx,'alert',u,{kind:'unknown',ref:id});
        }
        tx.set(rk,r);
        return reading(w,r,false);
      }
      if(!['completed','failed','cancelled','expired'].includes(outcome))stop('invalid_outcome',400);
      const success=outcome==='completed';
      const billedUnits=success?(units??r.rate.units):0;
      if(!okInt(billedUnits,r.rate.units))stop('invalid_quantity',400);
      const amount=success?Math.min(r.rate.amount,Math.max(0,billedUnits-r.rate.included)*r.rate.ticks):0;
      Object.assign(r,settle(w,r,amount));
      const released=r.paid-r.used;
      tx.set(dk,ensureInt(tx.get(dk,0)+r.used));tx.set(mk,ensureInt(tx.get(mk,0)+r.used));
      r.status=outcome;r.ended=at;r.units=billedUnits;
      let actual=null;
      if(costs && Object.keys(costs).sort().join('|')===Object.keys(r.rate.providerMicros).sort().join('|')
        &&Object.values(costs).every(n=>okInt(n,USD*1000000)))actual=costs;
      r.actual=actual;r.cost=actual?values(actual):null;
      reviewVerified(tx,r,r.revenue);
      if(!actual)event(tx,'alert',u,{kind:'unknown',ref:id});
      if(!success)event(tx,'alert',u,{kind:outcome==='expired'?'expired':'failure',ref:id});
      for(const s of names) {
        const k='active:'+s,active=tx.get(k);
        active.count--;active.held-=r.scopes[s];tx.set(k,active);
        const cost=actual?(s.startsWith('provider:')?actual[s.slice(9)]:r.cost):r.scopes[s];
        for(const period of [today,nowMonth]){
          const key='spent:'+period+':'+s;
          tx.set(key,ensureInt(tx.get(key,0)+cost));
        }
        if(cost>r.scopes[s])event(tx,'alert',u,{kind:'limit',ref:id});
      }
      if(r.agent)recordAgent(tx,guards,r,tx.get('spent:'+today+':agent:'+r.agent,0),now(),alert);
      const warnings=r.member?memberThresholds(w):threshold(w);
      if(warnings.length)event(tx,'alert',u,{kind:'low_balance',ref:u,thresholds:warnings});
      tx.set(wk,w);tx.set(rk,r);
      tx.set(r.dupe,{id,open:false,until:now()+(['voice','voice_pro','video_call','camera'].includes(feature) ? 0 : 15000)});
      event(tx,outcome,u,{ref:id,feature,ticks:r.used,included:r.applied,released,cost:r.cost});
      return reading(w,r,true,warnings);
    });
  }
  async function completeJob(user,jobId,result) {
    const k=jobKey(who(user),jobId);
    const id=(await store.read([k]))[k]?.v?.id;
    if(!id)return false;
    const r=await load(id,user);
    if(result.feature&&result.feature!==r.feature)return false;
    return finish({...result,id,user,jobId});
  }
  async function liveUsage({id,user,seconds,ended,failed=false}) {
    const run=await load(id,user);
    const s=ensureInt(Math.ceil(seconds));
    const rk=rkey(id),wk=walletKey(run.user);
    const result=await atomic(store,[rk,wk,'policy',...companyKeys(run.rate,run.agent)],tx=>{
      const r=tx.get(rk),w=tx.get(wk),all=tx.get('policy',initial());
      const rolled=syncAllowance(w,time().slice(0,7),0);
      if(!opened(r))return reading(w,r,true);
      const halted=stopped(tx,all.company??defaults,r,now())||Object.keys(r.scopes).some(name=>{
        const p=checkPolicy(all,name,fallbackBudget('user',run.user,cfg.defaultUser),w);
        return !p||p.paused||!p.concurrent||!p.dailyUsd||!p.monthlyUsd;
      });
      r.reported=Math.max(r.reported,Math.min(s,r.rate.units));
      const ticks=Math.min(r.rate.amount,Math.max(0,r.reported-r.rate.included)*r.rate.ticks);
      const final=ended||halted||failed||r.reported>=r.rate.units||now()>r.expires;
      if(final){tx.set(rk,r);return {final,reported:r.reported};}
      if(rolled)bump(w);
      progress(w,r,ticks);
      let warnings;
      if(r.member){
        warnings=memberThresholds(w);
        if(warnings.length)event(tx,'alert',run.user,{kind:'low_balance',ref:run.user,thresholds:warnings});
      }else{
        const charge=Math.min(r.paid,Math.max(0,ticks-includedOf(r.allocation)));
        const left=total(w)+w.held-charge;
        warnings=w.capacity?[25,10,5].filter(n=>left*100<=w.capacity*n&&!(r.warned||[]).includes(n)):[];
        if(warnings.length)r.warned=[...(r.warned||[]),...warnings];
      }
      tx.set(wk,w);tx.set(rk,r);
      return {final,reported:r.reported,...reading(w,r,false,warnings,ticks)};
    });
    if(!result.final)return result;
    return finish({id,user,outcome:failed&&!result.reported?'failed':'completed',units:result.reported});
  }
  // A trusted service may supply actual costs after a completed job. The
  // old ceiling stays reserved until that whole-job evidence is available.
  async function reconcile(id,costs,receipt) {
    const run=await load(id);
    if(opened(run)||!validKey(receipt)||!costs||
       Object.keys(costs).sort().join('|')!==Object.keys(run.rate.providerMicros).sort().join('|')||
       !Object.values(costs).every(n=>okInt(n,USD*1000000)))stop('invalid_evidence',400);
    const audit='cost:'+digest('invoice',receipt);
    const day=run.ended.slice(0,10), names=Object.keys(run.scopes);
    if(pilot&&run.pendingProceeds)await projectProceeds(store,[run]);
    return atomic(store,[rkey(id),audit,'policy',...companyKeys(run.rate,run.agent),...profileKeys(names,day),
      ...(pilot?[marginKey(run.feature)]:[])],tx=>{
      if(tx.get(audit) && tx.get(audit).id!==id)stop('receipt_conflict');
      const r=tx.get(rkey(id));
      if(r.actual){
        if(tx.get(audit)?.id===id && Object.keys(r.actual).every(k=>costs[k]===r.actual[k]))return false;
        stop('already_reconciled');
      }
      r.actual=costs;r.cost=values(costs);
      reviewVerified(tx,r,run.revenue);
      for(const s of names) {
        const amount=s.startsWith('provider:')?costs[s.slice(9)]:r.cost;
        for(const period of [day,day.slice(0,7)]) {
          const key='spent:'+period+':'+s;
          tx.set(key,ensureInt(tx.get(key,0)+amount-r.scopes[s]));
        }
        if(amount>r.scopes[s])event(tx,'alert',r.user,{kind:'limit',ref:id});
      }
      if(r.agent&&day===time().slice(0,10))recordAgent(tx,tx.get('policy',initial()).company??defaults,
        r,tx.get('spent:'+day+':agent:'+r.agent,0),now(),(kind,ref)=>event(tx,'alert',r.user,{kind,ref}));
      tx.set(rkey(id),r);tx.set(audit,{id});
      event(tx,'reconciled',r.user,{ref:id,cost:r.cost});
      return true;
    });
  }
  async function snapshot(id,user) {
    const r=await load(id,user);
    await projectProceeds(store,[r]);
    return r;
  }
  return {configure,configureCompany,overrideMargin,reviewMargins,reserve,reconcile,grant,activate,personal,finish,completeJob,liveUsage,who,digest,load:snapshot,flag};
}
