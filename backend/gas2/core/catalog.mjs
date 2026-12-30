// One GAS credit = one standard voice minute. Store integer ticks to avoid
// rounding up every short heartbeat. Provider money uses integer USD micros.
export const ONE=60000, USD=1000000;
const product=(provider,unit,ticks)=>Object.freeze({provider,unit,ticks});
const piece=(price,provider='openai')=>product(provider,'item',price*ONE);
const second=(perMinute,provider='openai')=>product(provider,'second',perMinute*1000);
export const catalog=Object.freeze({
  chat:piece(0),voice:second(1),voice_pro:second(2),video_call:second(3,'anam'),
  camera:second(1),conference:piece(1),reasoning:piece(2),
  image:piece(2),photo:piece(3),logo:piece(3),video:second(180,'video'),
  cinematic:second(null,'video'),long_video:second(null,'video'),
  avatar:piece(20,'avatar'),music:piece(0,'music'),narration:second(2),
  agent:piece(3),multi_agent:piece(3),research:piece(6),code:piece(15),
  business:piece(5),marketing:piece(3),sales_call:second(2,'telephony'),
  support:piece(1),document:piece(1),social:piece(2),podcast:second(2,'audio'),
  tax:piece(2),
});
export function stop(code,statusCode=409,fields={}) {
  throw Object.assign(new Error('AI GAS · '+code.replaceAll('_',' ')),{code,statusCode,...fields});
}
export const okInt=(n,cap=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=cap;
export const validId=id=>typeof id==='string' && /^[a-zA-Z][a-zA-Z0-9_.:-]{0,79}$/.test(id);
export const validUser=id=>typeof id==='string' && /^u_[0-9a-f]{20}$/.test(id);
export function ensureInt(n) { if(!okInt(n)) stop('invalid_amount',400);return n; }
export function tariff(spec,cards) {
  const {feature,units}=spec;
  if (!Object.hasOwn(catalog,feature) || !okInt(units,86400) || !units) stop('invalid_item',400);
  const c=catalog[feature], card=cards?.[feature];
  // Quotes are disabled until reviewed cost ceilings exist. Never infer
  // provider cost from customer prices or from a client request.
  if (!card || card.approved!==true || !card.providers || !Object.keys(card.providers).length)
    stop('unpriced',503);
  const rates={};
  for (const [name,amount] of Object.entries(card.providers)) {
    if(!validId(name)||!okInt(amount,10000000000)||!amount)stop('unpriced',503);
    rates[name]=amount;
  }
  if(feature==='video_call' && (!rates.anam||!rates.openai))stop('unpriced',503);
  if (Object.keys(rates).length>8 || (card.maxUnits!=null &&
      (!okInt(card.maxUnits,86400)||units>card.maxUnits))) stop('size_limit',400);
  const ticks=card.ticksPerUnit??c.ticks;
  if(!okInt(ticks,ONE*100000)||(!ticks && !['music','chat'].includes(feature)&&!spec.preserve))
    stop('unpriced',503);
  const providerMicros=Object.fromEntries(Object.entries(rates).map(([k,v])=>[k,ensureInt(v*units)]));
  const total=ensureInt(Object.values(providerMicros).reduce((s,v)=>s+v,0));
  const included=spec.includedSeconds??0;
  if (!okInt(included,units)) stop('invalid_included',400);
  return {unit:c.unit,ticks,providerMicros,total,units,feature,included,
    // Existing video packs, music purchases and explicit plan grants remain
    // authoritative. Provider costs are always budgeted, even when paid elsewhere.
    amount:spec.preserve || ['chat','music'].includes(feature)?0:ensureInt(ticks*(units-included))};
}
export function policy(input) {
  const {scope,id,paused,dailyUsd,monthlyUsd,concurrent}=input;
  const valid=scope==='user'?validUser(id):scope==='global'||scope==='background'?id==='*':
    scope==='feature'?Object.hasOwn(catalog,id):['provider','agent'].includes(scope)&&validId(id);
  const money=n=>Number.isFinite(n)&&n>=0&&n<=1000000&&Math.abs(Math.round(n*100)-n*100)<1e-6;
  if (!valid || typeof paused!=='boolean'||!money(dailyUsd)||!money(monthlyUsd)||
      dailyUsd>monthlyUsd||!okInt(concurrent,1000))stop('invalid_policy',400);
  return {scope,id,paused,dailyUsd,monthlyUsd,concurrent};
}
export const blocked=scope=>({scope,id:'*',paused:true,dailyUsd:0,monthlyUsd:0,concurrent:0});
export const initial=()=>({version:0,policies:[blocked('global'),blocked('background')]});
