// Read-only provider APIs. Aggregate usage, signed-off billing totals and
// per-operation evidence have separate trust boundaries and storage keys.
import {createHash,randomUUID} from 'node:crypto';
import {atomic} from './store.mjs';

const DAY=86400000, HOUR=3600000, LOCK='provider-import:lease';
const LABEL='korlix-ai-gas-v2';
const hash=value=>createHash('sha256').update(value).digest('hex');
const iso=ms=>new Date(ms).toISOString();
const day=ms=>iso(ms).slice(0,10);
const month=ms=>day(ms).slice(0,7);
const validInt=(n,cap=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=cap;
const validHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const secret=s=>typeof s==='string'&&/^[!-~]{8,4096}$/.test(s);
class InvalidData extends Error {}
function check(ok){if(!ok)throw new InvalidData();}
class AccessDenied extends Error {}
const MAX_BODY=2*1024*1024;
async function fetchPage(request,url,key,until,clock){
  const remaining=until-clock();
  if(remaining<1000)throw Error('deadline');
  const result=await request(url.href,{method:'GET',redirect:'error',cache:'no-store',
    headers:{Accept:'application/json',Authorization:'Bearer '+key},
    signal:AbortSignal.timeout(Math.min(15000,remaining))});
  if(result.status===401||result.status===403)throw new AccessDenied();
  if(!result.ok||result.redirected)throw Error('provider unavailable');
  check(Number(result.headers?.get('content-length')||0)<=MAX_BODY);
  if(!result.body?.getReader)return result.json();
  const reader=result.body.getReader(),parts=[];
  let count=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      count+=value.byteLength;
      if(count>MAX_BODY){await reader.cancel();throw new InvalidData();}
      parts.push(value);
    }
  }finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

// Daily USD cost buckets, including account credits. One project only.
// Do not attribute a shared project total to a specific app, session or user.
async function openai(source,start,end,read){
  const url=new URL('https://api.openai.com/v1/organization/costs');
  url.search=new URLSearchParams({start_time:String(start/1000),end_time:String(end/1000),
    bucket_width:'1d',group_by:'project_id',project_ids:source.project,limit:'100'});
  const days={},cursors=new Set();
  for(;;){
    const row=await read(url);
    check(row?.object==='page'&&Array.isArray(row.data)&&typeof row.has_more==='boolean');
    for(const bucket of row.data){
      const timestamp=bucket?.start_time*1000;
      check(bucket?.object==='bucket'&&validInt(bucket.start_time)&&validInt(bucket.end_time)&&
        timestamp>=start&&timestamp<end&&timestamp%DAY===0&&bucket.end_time*1000===timestamp+DAY&&
        Array.isArray(bucket.results)&&bucket.results.length<=1);
      const date=day(timestamp);
      check(!Object.hasOwn(days,date));
      let amount=0;
      for(const entry of bucket.results){
        check(entry?.object==='organization.costs.result'&&entry.project_id===source.project&&
          ['usd','USD'].includes(entry.amount?.currency)&&Number.isFinite(entry.amount.value));
        amount=Math.round(entry.amount.value*1000000);
        check(Number.isSafeInteger(amount)&&Math.abs(amount)<=1e13);
      }
      days[date]={amountMicros:amount};
    }
    if(!row.has_more){check(row.next_page==null);break;}
    check(typeof row.next_page==='string'&&row.next_page.length>0&&row.next_page.length<2048&&
      !cursors.has(row.next_page)&&cursors.size<5);
    cursors.add(row.next_page);
    url.searchParams.set('page',row.next_page);
  }
  // Missing days are not zero-cost days. Never publish a partial read.
  check(Object.keys(days).length===(end-start)/DAY);
  return days;
}

// Only completed, explicitly labelled v2 sessions. Never request transcripts,
// recordings or persona snapshots. Store elapsed time by UTC session start.
async function anam(source,start,end,read){
  const url=new URL('https://api.anam.ai/v1/sessions');
  url.search=new URLSearchParams({search:LABEL,from:iso(start),to:iso(end),
    includePersonaConfig:'false',active:'false',perPage:'100'});
  const seen=new Set(),days={};
  for(let date=start;date<end;date+=DAY)days[day(date)]={sessions:0,sessionMs:0};
  let total;
  for(let page=1;page<=20;page++){
    url.searchParams.set('page',String(page));
    const row=await read(url);
    const m=row?.meta;
    check(Array.isArray(row?.data)&&row.data.length<=100&&m?.currentPage===page&&
      validInt(m.total,2000)&&validInt(m.lastPage,20)&&m.perPage===100&&
      (m.lastPage===Math.ceil(m.total/100)||(!m.total&&m.lastPage===1))&&
      (total===undefined||total===m.total));
    total=m.total;
    for(const session of row.data){
      check(typeof session?.id==='string'&&session.id.length>0&&!seen.has(session.id));
      seen.add(session.id);
      // The provider's search is a substring match, not an authorization boundary.
      if(session.clientLabel!==LABEL)continue;
      const began=Date.parse(session.startTime),ended=Date.parse(session.endTime);
      check(typeof session.startTime==='string'&&typeof session.endTime==='string'&&
        began>=start&&began<end&&ended>=began&&ended-began<=DAY);
      const duration=session.sessionLengthMs??(ended-began);
      check(validInt(duration,DAY));
      const bucket=days[day(began)];
      bucket.sessions++;bucket.sessionMs+=duration;
    }
    if(page>=m.lastPage){check(m.next==null&&seen.size===total);return days;}
    check(m.next===page+1);
  }
  throw new InvalidData();
}

function windowAt(now){
  // After 02:00 UTC process all closed days. Revisit the two last calendar
  // months for late usage, provider adjustments and revised statements.
  const end=Math.floor((now-2*HOUR)/DAY)*DAY;
  const d=new Date(end),start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-2,1);
  const periods=[month(start),month(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1,1))];
  return {start,end,periods,next:end+DAY+2*HOUR};
}
function providers(env){
  const project=env.KORLIX_GAS2_OPENAI_PROJECT_ID;
  const projectOk=typeof project==='string'&&/^proj_[A-Za-z0-9_-]{1,128}$/.test(project);
  const admin=env.KORLIX_GAS2_OPENAI_ADMIN_KEY;
  const sessionKey=env.KORLIX_GAS2_ANAM_REPORTS_KEY??env.RICI_AVATAR_BETA_KEY;
  return [
    {name:'openai',scope:'project',hash:projectOk?hash(project):null,project,key:admin,
      ready:projectOk&&secret(admin)&&admin!==env.OPENAI_API_KEY,load:openai},
    {name:'anam',scope:'live_v2',hash:hash(LABEL),key:sessionKey,
      ready:secret(sessionKey)&&!!env.RICI_AVATAR_BETA_ID,load:anam}
  ];
}
function groupDays(source,days){
  const monthly={};
  for(const [date,values] of Object.entries(days)){
    const m=date.slice(0,7);
    const group=monthly[m]??={period:m,days:0};
    group.days++;
    if(source.name==='openai')group.amountMicros=(group.amountMicros??0)+values.amountMicros;
    else{
      group.sessions=(group.sessions??0)+values.sessions;
      group.sessionMs=(group.sessionMs??0)+values.sessionMs;
    }
  }
  return monthly;
}

// The only invoice input is the private service-role state store. A trusted
// connector validates the issuer and normalizes the final scoped USD invoice
// (including corrections) at invoice-feed:<provider>:<YYYY-MM>. No raw bill,
// customer identifier, or API-reported estimate is accepted as a final charge.
function invoice(row,source,period,prior){
  if(row==null)return {state:prior?'imported':'waiting',value:prior};
  const valid=row.source===source.name&&row.scope===source.scope&&!!source.hash&&
    row.scopeHash===source.hash&&validHash(row.digest)&&row.period===period&&
    row.verified===true&&row.final===true&&row.environment==='production'&&
    row.currency==='USD'&&Number.isSafeInteger(row.amountMicros)&&Math.abs(row.amountMicros)<=1e15&&
    validInt(row.version)&&row.version>0&&(row.sessionMs==null||
      (source.name==='anam'&&validInt(row.sessionMs)));
  if(!valid)return {state:'review',value:prior};
  const value={period,version:row.version,amountMicros:row.amountMicros,
    sessionMs:row.sessionMs??null,digest:row.digest};
  if(prior&&(row.version<prior.version||
      (row.version===prior.version&&(row.digest!==prior.digest||row.amountMicros!==prior.amountMicros||
      value.sessionMs!==prior.sessionMs))||(row.version!==prior.version&&row.digest===prior.digest)))
    return {state:'review',value:prior};
  return {state:'imported',value};
}
function publicInvoice(state,value,period,totals){
  if(!value)return {state,period};
  const delta=totals?.amountMicros!=null?value.amountMicros-totals.amountMicros:null;
  const elapsed=totals?.sessionMs!=null&&value.sessionMs!=null?value.sessionMs-totals.sessionMs:null;
  return {state,period,version:value.version,amountMicros:value.amountMicros,
    differenceMicros:delta,differenceMs:elapsed,
    comparison:delta==null&&elapsed==null?'unavailable':
      (delta||elapsed)?'discrepancy':'matched'};
}
const statusKey=s=>'provider-import:status:'+s.name;
const slot=(s,m)=>'provider-import:month:'+s.name+':'+s.hash+':'+m;
const feed=(s,m)=>'invoice-feed:'+s.name+':'+m;

export function createProviderImports({store,env=process.env,clock=Date.now,request=fetch}){
  const enabled=env.KORLIX_GAS2_PROVIDER_IMPORTS==='true'&&env.KORLIX_GAS2_MODE==='enforce'&&
    env.KORLIX_GAS2_SETTLEMENTS_ENABLED==='true';
  const sources=providers(env);
  // A newly connected reporting account can sync without waiting for a
  // previously scheduled retry. Do not persist any credential or key hash.
  const access=JSON.stringify([sources.map(s=>[s.hash,s.ready]),!!env.KORLIX_GAS2_ANAM_REPORTS_KEY]);
  let timer,initial;
  async function summary(){
    if(!enabled)return {enabled:false};
    const data=await store.read(sources.map(statusKey));
    const result={enabled:true,currency:'USD',interval:'daily_utc',jobAttribution:false};
    for(const s of sources){
      const status=data[statusKey(s)]?.v;
      result[s.name]=status?.scopeHash===s.hash&&status?.ready===s.ready?status.report:
        {scope:s.scope,state:s.ready?'pending':'missing_access',invoices:[]};
    }
    return result;
  }
  async function save(source,run,range,days,state){
    const key=statusKey(source);
    const grouped=days?groupDays(source,days):{};
    const periods=[...new Set([...range.periods,...Object.keys(grouped)])];
    const keys=[LOCK,key,...periods.map(m=>slot(source,m)),...range.periods.map(m=>feed(source,m))];
    const now=clock();
    return atomic(store,keys,tx=>{
      const lease=tx.get(LOCK);
      if(lease?.token!==run||lease.until<=clock())return false;
      const report={state,scope:source.scope,attemptedAt:iso(now),through:days?day(range.end-DAY):null,
        months:Object.values(grouped),invoices:[]};
      for(const m of periods){
        const k=slot(source,m),prev=tx.get(k,{});
        const next={...prev};
        if(days){
          next.days=Object.fromEntries(Object.entries(days).filter(([date])=>date.startsWith(m)));
          next.totals=grouped[m];
        }
        if(range.periods.includes(m)){
          const incoming=tx.get(feed(source,m));
          const parsed=invoice(incoming,source,m,prev.invoice);
          if(parsed.value)next.invoice=parsed.value;
          const item=publicInvoice(parsed.state,next.invoice,m,grouped[m]);
          report.invoices.push(item);
          if(parsed.state==='imported'&&next.invoice.version!==prev.invoice?.version)
            tx.event({time:iso(now),type:'provider_invoice',source:source.name,period:m,
              amountMicros:next.invoice.amountMicros,version:next.invoice.version});
          const issue=parsed.state==='review'?'invoice_review':
            item.comparison==='discrepancy'?'invoice_discrepancy':null;
          if(issue&&issue!==prev.issue)
            tx.event({time:iso(now),type:'finance_notice',kind:issue,ref:source.name+'-'+m});
          next.issue=issue;
        }
        if(days||next.invoice||next.issue||prev.issue)tx.set(k,next);
      }
      tx.set(key,{scopeHash:source.hash,ready:source.ready,report});
      return true;
    });
  }
  async function tick(){
    if(!enabled)return {state:'disabled'};
    const now=clock(),range=windowAt(now),token=randomUUID(),until=now+5*60000;
    const taken=await atomic(store,[LOCK],tx=>{
      const prior=tx.get(LOCK);
      if(prior?.until>now||(prior?.next>now&&prior.access===access))return false;
      tx.set(LOCK,{token,until});
      return true;
    });
    if(!taken)return {state:'scheduled'};
    let retry=false;
    for(const source of sources){
      let days=null,state='missing_access';
      if(source.ready){
        try{
          days=await source.load(source,range.start,range.end,url=>fetchPage(request,url,source.key,until-15000,clock));
          state='imported';
        }catch(err){
          // Never log raw responses, credentials, provider IDs or request URLs.
          state=err instanceof AccessDenied?'access_denied':err instanceof InvalidData?'review':'unavailable';
          retry=true;
        }
      }
      if(!await save(source,token,range,days,state))return {state:'lease_expired'};
    }
    const next=retry?Math.min(range.next,now+6*HOUR):range.next;
    return atomic(store,[LOCK],tx=>{
      const lease=tx.get(LOCK);
      if(lease?.token!==token||lease.until<=clock())return {state:'lease_expired'};
      tx.set(LOCK,{next,access});
      return {state:'processed',next:iso(next)};
    });
  }
  function start(){
    if(!enabled||timer)return;
    const poll=()=>tick().catch(()=>console.warn('Provider billing import unavailable'));
    initial=setTimeout(poll,25000);initial.unref?.();
    timer=setInterval(poll,15*60000);timer.unref?.();
  }
  return {start,tick,summary,stop(){clearTimeout(initial);clearInterval(timer);timer=null;}};
}
