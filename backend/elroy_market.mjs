// Private, read-only US quote snapshots for one paired practice iPad.
// Never accept a URL, key, exchange, raw utterance or account from a caller.
export const watch = ['META','AMZN','WMT','MSFT','NVDA','TSLA'];
const universe = new Set([...watch,'SPY','QQQ','DIA']);
export function marketQuery(input) {
  const list = input?.symbols;
  if (!Array.isArray(list) || !list.length || list.length > 6 || new Set(list).size !== list.length ||
      list.some(s=>!universe.has(s)) || typeof input.chart !== 'boolean' || (input.chart && list.length !== 1)) return null;
  return {symbols:list,chart:input.chart};
}

const fmt = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',
  day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function eastern(ms) {
  const d = Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]));
  return {date:d.year+'-'+d.month+'-'+d.day,minute:60*Number(d.hour)+Number(d.minute),
    weekend:['Sat','Sun'].includes(d.weekday),time:d.hour+':'+d.minute};
}
const validTime = (n,now) => Number.isSafeInteger(n) && n>now-5*86400000 && n<=now+5000;
function cents(value) {
  if(!/^[0-9]{1,7}(?:\.[0-9]{1,10})?$/.test(String(value)))return null;
  const n=Math.round((Number(value)+1e-9)*100);
  return n>0 && n<=100000000 ? n : null;
}
function us(q,symbol) {
  return q?.symbol===symbol && q.currency==='USD' &&
    (!q.country || ['United States','US','USA','United States of America'].includes(q.country)) &&
    /^(?:NASDAQ|NYSE|NYSE ARCA|NYSEARCA|NYSE MKT|AMEX|NYSE AMERICAN|BATS|CBOE BZX|CBOE)$/i.test(q.exchange||'');
}
export function readQuote(q,symbol,now,extended=false) {
  if(!us(q,symbol)||typeof q.is_market_open!=='boolean')return null;
  let ms=Number(q.last_quote_at)*1000,price=cents(q.close),base=cents(q.previous_close);
  if(!price||!validTime(ms,now))return null;
  const current=eastern(now),regular=eastern(ms);
  if(regular.weekend || regular.minute<570 || regular.minute>960 ||
      (q.datetime && String(q.datetime).slice(0,10)!==regular.date))return null;
  const open=q.is_market_open;
  if(open && (current.weekend || regular.date!==current.date || current.minute<570 || current.minute>=960))return null;
  const ext=Number(q.extended_timestamp)*1000,extPrice=cents(q.extended_price);
  let session=open?'regular':'closed';
  if(!open && extended && validTime(ext,now) && extPrice && ext>ms) {
    const stamp=eastern(ext);
    if(!current.weekend && stamp.date===current.date && (
      (stamp.minute>=420 && stamp.minute<570 && current.minute<570) ||
      (stamp.minute>=960 && stamp.minute<1200 && current.minute>=960 && current.minute<1200))) {
      session=stamp.minute<570?'pre':'after';
      ms=ext; base=price;price=extPrice;
    }
  }
  const stamp=eastern(ms);
  // Even a recent fetch may contain an old print. Always send the provider time.
  const delayed=session!=='closed' && now-ms>=120000;
  const bps=base?Math.round((price-base)*10000/base):null;
  return {symbol,price,ms,day:stamp.date,time:stamp.time,session,delayed,bps};
}
function bars(data,quote,now) {
  if(!us(data?.meta,quote.symbol)||data.meta.interval!=='1min'||!Array.isArray(data.values))return null;
  const points=new Map();
  for(const b of data.values.slice(0,390)) {
    if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(b?.datetime))continue;
    const t=Date.parse(b.datetime.replace(' ','T')+'Z'),n=cents(b.close);
    if(!n || !validTime(t,now) || t>quote.ms)continue;
    const stamp=eastern(t);
    if(stamp.date===quote.day && stamp.minute>=570 && stamp.minute<960)points.set(t,n);
  }
  const times=[...points.keys()].sort((a,b)=>a-b);
  if(times.length<2)return null;
  return {from:eastern(times[0]).time,to:eastern(times.at(-1)).time,points:times.map(t=>points.get(t))};
}

export function createMarket({key=process.env.ELROY_TWELVE_DATA_KEY,request=fetch,clock=Date.now,
    extended=process.env.ELROY_EXTENDED_HOURS==='true'}={}) {
  const cache=new Map(),pending=new Map();
  let minute=[],day=[],pause=0,prepost=extended;
  const fail=reason=>({ok:false,reason});
  async function get(path,args,cost) {
    const now=clock();
    minute=minute.filter(t=>now-t<60000);
    day=day.filter(t=>now-t<86400000);
    if(now<pause || minute.length+cost>8 || day.length+cost>800)throw 'quota';
    for(let i=0;i<cost;i++){minute.push(now);day.push(now);}
    const url=new URL('https://api.twelvedata.com/'+path);
    url.search=new URLSearchParams(args).toString();
    const r=await request(url,{headers:{Authorization:'apikey '+key,Accept:'application/json'},
      redirect:'error',signal:AbortSignal.timeout(4600)});
    const obj=await r.json().catch(()=>null);
    const code=Number(obj?.code||r.status);
    if(code===429){pause=clock()+60000;throw 'quota';}
    if(code===401||code===403)throw 'access';
    if(!r.ok||!obj||obj.status==='error')throw 'network';
    return obj;
  }
  async function read({symbols,chart}) {
    if(!key?.trim())return fail('setup');
    const at=clock();
    const needed=symbols.filter(s=>!cache.has(s) || at-cache.get(s).at>12000);
    // A three-fund summary followed immediately by a six-stock watchlist
    // can exceed the eight-symbol allowance. Get as many new quotes as fit.
    const remaining=at<pause?0:Math.max(0,Math.min(8-minute.filter(t=>at-t<60000).length,
      800-day.filter(t=>at-t<86400000).length));
    const missing=needed.sort((a,b)=>(cache.get(a)?.at??0)-(cache.get(b)?.at??0)).slice(0,remaining);
    let error=missing.length<needed.length?'quota':'missing';
    if(missing.length) {
      try {
        const args={symbol:missing.join(','),country:'United States',interval:'1day'};
        let data;
        try {data=await get('quote',prepost?{...args,prepost:'true'}:args,missing.length);}
        catch(e) {
          if(!prepost||e!=='access')throw e;
          prepost=false;data=await get('quote',args,missing.length);
        }
        for(const s of missing) {
          const q=missing.length===1 ? data : data[s];
          if(readQuote(q,s,clock(),prepost)) cache.set(s,{q,at:clock()});
          else cache.delete(s);
          if(Number(q?.code)===429)error='quota';
          if([403,401].includes(Number(q?.code)))error='access';
        }
      }catch(e){error=['quota','access'].includes(e)?e:'network';}
    }
    const now=clock();
    const quotes=symbols.map(s=>{
      const hit=cache.get(s);
      if(!hit||now-hit.at>60000 || (now-hit.at>12000 && error!=='quota'))return null;
      const row=readQuote(hit.q,s,now,prepost);
      if(row && row.session!=='closed' && now-hit.at>12000)row.delayed=true;
      return row;
    }).filter(Boolean);
    if(!quotes.length)return fail(error);
    let chartData=null;
    if(chart && !['pre','after'].includes(quotes[0].session)) {
      try{
        const data=await get('time_series',{symbol:symbols[0],country:'United States',interval:'1min',
          order:'desc',outputsize:'390',timezone:'UTC'},1);
        chartData=bars(data,quotes[0],clock());
      }catch{ /* A chart failure must not replace the actual quote. */ }
    }
    return {ok:true,source:'Twelve Data',checked:clock(),quotes,chart:chartData};
  }
  return async input=>{
    const query=marketQuery(input);
    if(!query)return fail('request');
    const id=JSON.stringify(query);
    if(!pending.has(id))pending.set(id,read(query).catch(()=>fail('network')).finally(()=>pending.delete(id)));
    return pending.get(id);
  };
}

// Check the stock and ETF feeds once at process start. No polling, no price,
// provider response, credential or installation information in service logs.
export function startMarket() {
  const market=createMarket();
  if(process.env.ELROY_TWELVE_DATA_KEY?.trim()) {
    market({symbols:['WMT','SPY'],chart:false}).then(result=>{
      const status=result.ok?result.quotes.map(q=>q.symbol+' '+q.session+' '+q.day+' '+q.time).join(', '):result.reason;
      console.info('[elroy-market] readiness '+status);
    });
  }
  return market;
}
