import {ONE,USD,initial} from './catalog.mjs';
import {defaults,activeStops,pilotMargins,marginBand} from './company.mjs';
import {rows} from './store.mjs';
import {projectProceeds} from './ledger.mjs';
const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0);
const cost=xs=>xs.some(n=>n==null)?null:sum(xs,x=>x)/USD;
const margin=(revenue,cost)=>cost==null||!revenue?null:100*(revenue-cost)/revenue;
const open=r=>['held','pending','review'].includes(r.status);
const sort=(a,b)=>(b.costUsd??-1)-(a.costUsd??-1)||b.calls-a.calls;
function group(list,selector,metrics) {
  const groups=new Map();
  for(const item of list)for(const id of selector(item)){
    if(!id)continue;
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(item);
  }
  return [...groups].map(([id,x])=>({id,...metrics(x,id)})).sort(sort);
}
function totals(rs) {
  const used=sum(rs,r=>r.used)/ONE;
  const revenueUsd=cost(rs.map(r=>r.revenue));
  const costUsd=cost(rs.map(r=>r.cost));
  return {used,calls:rs.length,costUsd,revenueUsd,marginPct:margin(revenueUsd,costUsd)};
}
// Projections use the full reserved provider ceiling until an invoice is
// available. A credit held for an open job contributes only to this view.
function projection(rs){
  const revenue=rs.map(r=>open(r)&&r.paid?r.marginCheck?.basis:r.revenue??r.projectedRevenue);
  const costs=rs.map(r=>r.cost??r.rate.total);
  const projectedRevenueUsd=cost(revenue),projectedCostUsd=cost(costs);
  const projectedMarginPct=margin(projectedRevenueUsd,projectedCostUsd);
  const band=projectedRevenueUsd===null||projectedCostUsd===null?'pending':
    marginBand(sum(revenue,x=>x),sum(costs,x=>x));
  return {projectedRevenueUsd,projectedCostUsd,projectedMarginPct,projectedBand:band,
    awaitingProceeds:rs.filter(r=>r.revenue===null).length,
    awaitingCosts:rs.filter(r=>r.cost===null).length};
}
export async function overview(store,mode,now=Date.now(),marginPilot=false) {
  const asOf=new Date(now).toISOString(),month=asOf.slice(0,7),today=asOf.slice(0,10);
  const yesterday=new Date(now-86400000).toISOString().slice(0,10);
  const pilot=mode==='enforce'&&marginPilot===true;
  const [config,wallets,recent,all,stops,marginStops]=await Promise.all([
    store.read(['policy','active:global:*','spent:'+today+':global:*','spent:'+month+':global:*']),rows(store,{prefix:'wallet:'}),rows(store,{events:true,since:yesterday<month?yesterday:month}),
    rows(store,{prefix:'run:'}),rows(store,{prefix:'company:'}),
    pilot?rows(store,{prefix:'margin-stop:'}):[],
  ]);
  const events=recent.filter(e=>e.time>=month);
  if(mode==='shadow')for(const e of recent.filter(e=>e.type==='observation')){
    all.push({...e,status:'observed',used:0,revenue:0,cost:null,rate:{providerMicros:{}}});
  }
  await projectProceeds(store,all.filter(r=>(r.ended||r.time)>=(yesterday<month?yesterday:month)));
  const rs=all.filter(r=>(r.ended||r.time)>=month);
  const outstanding=all.filter(open);
  const {used,costUsd,revenueUsd,marginPct}=totals(rs);
  const day=(r)=>(r.ended||r.time).slice(0,10);
  const dayCostUsd=cost(rs.filter(r=>day(r)===today).map(r=>r.cost));
  const elapsed=Math.max(1,(now-Date.parse(month+'-01T00:00:00Z'))/86400000);
  const daysInMonth=new Date(Date.UTC(+month.slice(0,4),+month.slice(5,7),0)).getUTCDate();
  const measures=list=>({...totals(list),...(pilot?projection(list):{})});
  const rank=key=>group(rs,r=>[r[key]],measures).slice(0,100);
  const state=config.policy?.v||initial();
  // Budget counters include reserved ceilings until provider receipts arrive.
  // Keep them separate from actual invoiced costs and realized margin.
  const pending=config['active:global:*']?.v?.held||0;
  const committed=period=>mode==='enforce'
    ? ((config['spent:'+period+':global:*']?.v||0)+pending)/USD:null;
  const projected=period=>{
    const charges=rs.filter(r=>day(r).startsWith(period));
    return cost(charges.map(r=>r.cost??r.rate.total??r.ceiling));
  };
  // Compute on demand so late invoices and changed job outcomes are reflected.
  // A run belongs to its settlement day, or its opening day while unresolved.
  const daily=date=>{
    const list=all.filter(r=>day(r)===date);
    const records=recent.filter(e=>e.time.slice(0,10)===date);
    const top=group(list,r=>[r.feature],measures).slice(0,5);
    return {day:date,...measures(list),top,
      sold:sum(records.filter(e=>e.type==='purchase'),e=>e.ticks)/ONE,
      failed:list.filter(r=>r.status==='failed').length,
      unconfirmed:list.filter(r=>r.status!=='observed'&&(r.cost===null||r.revenue===null)).length,
      exposureUsd:cost(list.map(r=>r.cost??r.rate.total??r.ceiling)),
      alerts:records.filter(e=>e.type==='alert'||e.type==='margin_notice').length};
  };
  const settings=state.company??defaults;
  const margins=pilot?{...pilotMargins,autoReprice:false,emergencyHours:24,
    override:state.marginOverride?.until>now?state.marginOverride:null,
    stops:marginStops.filter(s=>s.until>now),
    notices:recent.filter(e=>e.type==='margin_notice'||e.type==='alert'&&e.kind==='margin')
      .slice(0,100).map(({time,detail,ref,feature,product,deltaMicros,until})=>
        ({time,detail,ref,feature,product,deltaMicros,until})),
    overrides:recent.filter(e=>e.type==='margin_override').slice(0,50)
      .map(({time,feature,user,version,override})=>({time,feature,user,version,override}))}:null;
  return {
    company:{settings,stops:activeStops(stops,settings,now),reports:[daily(today),daily(yesterday)],
      ...(pilot?{margins}:{})},
    version:state.version,mode,asOf,month,policies:state.policies,
    summary:{
      sold:sum(events.filter(e=>e.type==='purchase'),e=>e.ticks)/ONE,
      outstanding:sum(wallets,w=>w.purchased+w.voice+w.held)/ONE,held:sum(wallets,w=>w.held)/ONE,
      used,revenueUsd,costUsd,marginPct,dayCostUsd,
      ...(pilot?projection(rs):{}),
      dayReservedUsd:mode==='shadow'?projected(today):committed(today),
      monthReservedUsd:mode==='shadow'?projected(month):committed(month),
      forecastUsd:costUsd===null?null:costUsd*daysInMonth/elapsed,
      unresolved:outstanding.length+rs.filter(r=>!open(r)&&r.status!=='observed'&&(r.cost===null||r.revenue===null)).length,
      failed:rs.filter(r=>r.status==='failed').length,
    },
    features:rank('feature'),users:rank('user'),agents:rank('agent'),
    providers:group(rs,r=>Object.keys(r.rate.providerMicros),(x,id)=>({calls:x.length,costUsd:cost(x.map(r=>r.actual?.[id]))})),
    days:group(rs,r=>[day(r)],measures).map(({id,...v})=>({day:id,...v})).sort((a,b)=>a.day.localeCompare(b.day)),
    alerts:events.filter(e=>e.type==='alert').slice(0,100).map(({time,kind,ref})=>({time,kind,ref})),
    reservations:[...outstanding,...rs.filter(r=>!open(r)&&r.status!=='observed'&&(!r.actual||r.revenue===null||r.status!=='completed'))]
      .sort((a,b)=>b.time.localeCompare(a.time)).slice(0,150)
      .map(r=>({id:r.id,user:r.user,feature:r.feature,held:open(r)?r.paid/ONE:0,
        status:open(r)&&r.expires<now?'review':r.status,costUsd:r.cost==null?null:r.cost/USD,time:r.time})),
  };
}
export async function wallet(store,u,planGrant=0,now=Date.now()) {
  const today=new Date(now).toISOString().slice(0,10),month=today.slice(0,7);
  const [state,events]=await Promise.all([store.read(['wallet:'+u,'gas:'+u+':'+today,'gas:'+u+':'+month]),
    store.scan({events:true,user:u,limit:100})]);
  const w=state['wallet:'+u]?.v;
  const starter=(w?.starter??0);
  const included=(w?.month===month?w.included:planGrant)+starter;
  return {
    balance:(w?.purchased||0)/ONE,voiceSeconds:(w?.voice||0)/1000,
    included:included/ONE,starter:starter/ONE,held:(w?.held||0)/ONE,
    eligibleCredits:(included+(w?.purchased??0))/ONE,heldCredits:(w?.eligibleHeld??0)/ONE,
    creditVersion:w?.creditVersion??0,eligibleWarnings:w?.memberNotices??[],
    limits:w?.personal||null,dayUsed:((state['gas:'+u+':'+today]?.v||0)+(w?.held||0))/ONE,
    monthUsed:((state['gas:'+u+':'+month]?.v||0)+(w?.held||0))/ONE,
    warnings:w?.notices||[],
    history:events.map(({v:e})=>({time:e.time,type:e.type,feature:e.feature,ref:e.ref,kind:e.kind,
      amount:(e.ticks||0)/ONE,released:(e.released||0)/ONE,included:(e.included||0)/ONE})),
  };
}
