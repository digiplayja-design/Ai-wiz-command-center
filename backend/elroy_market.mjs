// Private, read-only US quote snapshots for one paired practice iPad.
// Never accept a URL, key, exchange, raw utterance or account from a caller.
import Hourly from './elroy_signal.cjs';
export const watch = ['META','AMZN','WMT','MSFT','NVDA','TSLA'];
const extra = ['AAPL','COST','GOOGL','AMD','NFLX','DIS'];
const universe = new Set([...watch,...extra,'SPY','QQQ','DIA']);
const horizons={week:7,month:31,year:366,fiveYears:1827};
const issuers={WMT:'0000104169',NVDA:'0001045810',MSFT:'0000789019',AMZN:'0001018724',TSLA:'0001318605',META:'0001326801',AAPL:'0000320193',GOOGL:'0001652044',COST:'0000909832',AMD:'0000002488',NFLX:'0001065280',DIS:'0001744489'};
function dayOK(value){
  return typeof value==='string' && /^20\d\d-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10)===value;
}
function daily(data,quote,period){
  if(!us(data?.meta,quote.symbol)||data.meta.interval!=='1day'||!Array.isArray(data.values))return null;
  const end=Date.parse(quote.day),days=horizons[period],start=end-days*86400000;
  const map=new Map();
  for(const row of data.values.slice(0,1400)){
    const d=row?.datetime,p=cents(row?.close);
    if(dayOK(d)&&p&&Date.parse(d)>=start&&d<=quote.day&&![0,6].includes(new Date(d).getUTCDay()))map.set(d,p);
  }
  const dates=[...map.keys()].sort();
  if(dates.length<2||Date.parse(dates[0])-start>5*86400000||end-Date.parse(dates.at(-1))>5*86400000)return null;
  return {period,from:dates[0],to:dates.at(-1),points:dates.map(d=>map.get(d)),dates};
}
// Opt-in OHLCV series for the new chart renderer. Older clients retain the
// small close-only response. A missing value can never become a made-up wick.
// Daily warm-up rows predate the requested view and are not separate calls.
function chartSeries(data,q,period,now) {
  const daily=!!period;
  if(!us(data?.meta,q.symbol)||data.meta.interval!==(daily?'1day':'1min')||
     !Array.isArray(data.values)||data.values.length>(daily?1700:390))return null;
  const rows=new Map(),end=Date.parse(q.day);
  for(const bar of data.values) {
    const dt=bar?.datetime;
    let key;
    if(daily){
      if(!dayOK(dt))return null;
      const t=Date.parse(dt);
      if(t>end || end-t>2500*86400000 || [0,6].includes(new Date(t).getUTCDay()))continue;
      key=dt;
    }else{
      if(typeof dt!=='string'||!/^20\d\d-\d\d-\d\d [0-2]\d:[0-5]\d:00$/.test(dt)||!dayOK(dt.slice(0,10))||+dt.slice(11,13)>23)return null;
      const t=Date.parse(dt.replace(' ','T')+'Z');
      if(!validTime(t,now)||t>q.ms)continue;
      const stamp=eastern(t);
      if(stamp.date!==q.day||stamp.minute<570||stamp.minute>=960)continue;
      key=stamp.time;
    }
    const prices=[bar.open,bar.high,bar.low,bar.close];
    if(!prices.every(v=>typeof v==='number'||typeof v==='string'))return null;
    const [o,h,l,c]=prices.map(cents);
    if(!o||!h||!l||!c||l>Math.min(o,c)||h<Math.max(o,c)||rows.has(key))return null;
    const vol=bar.volume;
    const v=(typeof vol==='string'||typeof vol==='number')&&/^\d{1,15}$/.test(String(vol))?Number(vol):null;
    rows.set(key,[key,o,h,l,c,v]);
  }
  if(rows.size<2)return null;
  const sorted=[...rows.values()].sort((a,b)=>a[0].localeCompare(b[0]));
  return {version:1,symbol:q.symbol,day:q.day,interval:daily?'day':'minute',rows:sorted};
}
// No external headlines, HTML, prompts or links reach the model. Return a
// finite event code, a filing/release date, and a verified issuer only.
function filings(data,symbol,feed,now){
  const rows=data?.filings?.recent;
  if(String(data?.cik).padStart(10,'0')!==issuers[symbol]||!data?.tickers?.includes(symbol)||!Array.isArray(rows?.form))return [];
  const events=[],today=eastern(now).date;
  for(let i=0;i<Math.min(rows.form.length,400);i++){
    const date=rows.filingDate?.[i],form=rows.form[i],items=String(rows.items?.[i]||'').split(/,\s*/);
    if(!dayOK(date)||date>today||now-Date.parse(date)>160*86400000)continue;
    const kind=form==='10-Q'?'quarter':form==='10-K'?'annual':form!=='8-K'?null:
      items.includes('2.02')?'results':items.includes('5.02')?'officers':items.includes('5.07')?'vote':
      items.includes('1.01')?'agreement':'report';
    if(!kind||(feed==='earnings'&&!['results','quarter','annual'].includes(kind)))continue;
    events.push({date,kind,symbol});
    if(events.length===3)break;
  }
  return events;
}
function releases(raw,now){
  const events=[],today=eastern(now).date;
  for(const block of raw.replace(/\r?\n[ \t]/g,'').split('BEGIN:VEVENT').slice(1)){
    if(/STATUS:CANCELLED/i.test(block))continue;
    const d=block.match(/^DTSTART[^:\n]*:(\d{4})(\d\d)(\d\d)/m);
    const name=block.match(/^SUMMARY:(.*)/m)?.[1]||'';
    const kind=/consumer price index/i.test(name)?'cpi':/employment situation/i.test(name)?'jobs':/producer price index/i.test(name)?'ppi':null;
    if(!d||!kind)continue;
    const date=d.slice(1).join('-');
    if(dayOK(date)&&date>today&&Date.parse(date)-now<=90*86400000)events.push({date,kind});
  }
  return events.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,4);
}
export function marketQuery(input) {
  const list = input?.symbols;
  if (!Array.isArray(list) || !list.length || list.length > 6 || new Set(list).size !== list.length ||
      list.some(s=>!universe.has(s)) || typeof input.chart !== 'boolean' || (input.chart && list.length !== 1)) return null;
  if(input.replayDay!==undefined){
    if(!dayOK(input.replayDay)||list.length!==1||input.feed!==undefined||input.period!==undefined||input.chart)return null;
    return {symbols:list,chart:false,replayDay:input.replayDay};
  }
  if(input.feed!==undefined){
    if(!['news','earnings','events','facts'].includes(input.feed)||input.chart||input.period!==undefined||list.length!==1||!Object.hasOwn(issuers,list[0]))return null;
    return {symbols:list,chart:false,feed:input.feed};
  }
  if(input.period!==undefined){
    if(!input.chart||typeof input.period!=='string'||!Object.hasOwn(horizons,input.period))return null;
    return {symbols:list,chart:true,period:input.period,...(input.series===true?{series:true}:{})};
  }
  return {symbols:list,chart:input.chart,...(input.chart&&input.series===true?{series:true}:{})};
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

// A report is made of audited fields, never paragraphs or instructions from a filing.
// Use matched fiscal periods. Q4 is not manufactured from a yearly filing.
function results(data,symbol,now){
  if(String(data?.cik).padStart(10,'0')!==issuers[symbol])return null;
  const gaap=data?.facts?.['us-gaap'],today=eastern(now).date;
  if(!gaap)return null;
  const rows=(key,unit='USD')=>{
    const a=gaap[key]?.units?.[unit];
    return !Array.isArray(a)?[]:a.filter(r=>r&&['10-K','10-Q'].includes(r.form)&&dayOK(r.filed)&&r.filed<=today&&dayOK(r.end)&&
      r.end<=r.filed&&Number.isFinite(r.val)&&Math.abs(r.val)<=1e14).sort((a,b)=>b.filed.localeCompare(a.filed));
  };
  const span=r=>dayOK(r.start)?(Date.parse(r.end)-Date.parse(r.start))/86400000+1:0;
  const cadence=r=>span(r)>=78&&span(r)<=100?'quarter':span(r)>=350&&span(r)<=380?'year':null;
  const profit=rows('NetIncomeLoss').filter(cadence).sort((a,b)=>b.end.localeCompare(a.end));
  const current=profit[0];
  if(!current||now-Date.parse(current.end)>220*86400000)return null;
  const old=profit.find(r=>cadence(r)===cadence(current)&&Math.abs(span(r)-span(current))<=8&&
    Math.abs((Date.parse(current.end)-Date.parse(r.end))/86400000-365)<=9);
  const forPeriod=(key,period,unit)=>period?rows(key,unit).find(r=>r.end===period.end&&r.start===period.start)?.val??null:null;
  const latest=key=>rows(key).find(r=>r.end===current.end&&!r.start&&r.val>=0)?.val??null;
  const rev=['RevenueFromContractWithCustomerExcludingAssessedTax','Revenues','SalesRevenueNet'].find(k=>forPeriod(k,current)!==null);
  const debt=latest('LongTermDebtNoncurrent')??latest('LongTermDebtAndFinanceLeaseObligationsNoncurrent');
  const dividend=forPeriod('CommonStockDividendsPerShareDeclared',current,'USD/shares');
  return {symbol,period:cadence(current),date:current.end,filed:current.filed,form:current.form,
    profit:current.val,previous:old?.val??null,previousDate:old?.end??null,revenue:rev?forPeriod(rev,current):null,
    previousRevenue:rev?forPeriod(rev,old):null,noncurrentDebt:debt,dividend:dividend>=0&&dividend<=10000?dividend:null};
}
// A replay uses the actual open, high, low and close. Do not infer which
// extreme came first or depict an invented path between the four values.
function replayBar(data,symbol,day){
  if(!us(data?.meta,symbol)||data.meta.interval!=='1day'||!Array.isArray(data.values))return null;
  const b=data.values.find(row=>row?.datetime===day);
  if(!b)return null;
  const [open,high,low,close]=[b.open,b.high,b.low,b.close].map(cents);
  if(![open,high,low,close].every(Boolean)||low>Math.min(open,close)||high<Math.max(open,close))return null;
  return {symbol,day,open,high,low,close};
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
  const reports=new Map();
  let publicAt=0;
  async function bulletin(symbol,feed){
    const government=feed==='events',facts=feed==='facts',id=government?'events':facts?'facts-'+symbol:symbol,at=clock();
    let data=reports.get(id);
    if(!data||at-data.at>900000){
      if(at-publicAt<300)return fail('quota');
      publicAt=at;
      const url=government?'https://www.bls.gov/schedule/news_release/bls.ics':
        facts?'https://data.sec.gov/api/xbrl/companyfacts/CIK'+issuers[symbol]+'.json':
        'https://data.sec.gov/submissions/CIK'+issuers[symbol]+'.json';
      const r=await request(new URL(url),{headers:{'User-Agent':'Korlix Elroy Practice (https://korlixdeveloper.com)',
        Accept:government?'text/calendar, text/plain':'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!r.ok||Number(r.headers?.get('content-length'))>18000000)return fail('network');
      const body=await r.text();
      if(body.length>18000000)return fail('network');
      const doc=government?body:JSON.parse(body);
      data={at,raw:facts?results(doc,symbol,at):doc};
      reports.set(id,data);
    }
    if(facts)return data.raw?{ok:true,source:'SEC',feed:'facts',checked:clock(),facts:data.raw}:fail('missing');
    const items=government?releases(data.raw,at):filings(data.raw,symbol,feed,at);
    return items.length?{ok:true,source:government?'BLS':'SEC',feed,checked:clock(),items}:fail('missing');
  }
  async function read({symbols,chart,period,feed,replayDay,series}) {
    if(feed)return bulletin(symbols[0],feed);
    if(!key?.trim())return fail('setup');
    const at=clock();
    if(replayDay){
      if(replayDay>=eastern(at).date||at-Date.parse(replayDay)>1830*86400000)return fail('request');
      const key='day-'+symbols[0]+'-'+replayDay;
      const hit=cache.get(key);
      let bar=hit?.bar;
      if(!bar){
        const data=await get('time_series',{symbol:symbols[0],country:'United States',interval:'1day',adjust:'splits',
          start_date:replayDay,end_date:replayDay,order:'desc',outputsize:'1'},1);
        bar=replayBar(data,symbols[0],replayDay);
        if(bar&&cache.size<75)cache.set(key,{bar,at});
      }
      return bar?{ok:true,source:'Twelve Data',checked:clock(),bar}:fail('missing');
    }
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
      if(row && ['regular','closed'].includes(row.session))row.previousClose=cents(hit.q.previous_close);
      if(row && row.session!=='closed' && now-hit.at>12000)row.delayed=true;
      return row;
    }).filter(Boolean);
    if(!quotes.length)return fail(error);
    let chartData=null,ohlcv=null;
    if(chart && (period || !['pre','after'].includes(quotes[0].session))) {
      try{
        const data=await get('time_series',{symbol:symbols[0],country:'United States',interval:period?'1day':'1min',
          order:'desc',...(period?{adjust:'splits',outputsize:(series?{week:'310',month:'340',year:'590',fiveYears:'1650'}:{week:'10',month:'32',year:'270',fiveYears:'1320'})[period]}:{outputsize:'390',timezone:'UTC'})},1);
        if(series)ohlcv=chartSeries(data,quotes[0],period,clock());
        chartData=period?daily(data,quotes[0],period):bars(data,quotes[0],clock());
      }catch{ /* A chart failure must not replace the actual quote. */ }
    }
    return {ok:true,source:'Twelve Data',checked:clock(),quotes,chart:chartData,...(series?{series:ohlcv}:{})};
  }
  const lookup=async input=>{
    const query=marketQuery(input);
    if(!query)return fail('request');
    const id=JSON.stringify(query);
    if(!pending.has(id))pending.set(id,read(query).catch(e=>fail(['quota','access'].includes(e)?e:'network')).finally(()=>pending.delete(id)));
    return pending.get(id);
  };
  // One guarded request for the regular session and six intraday series.
  // All seven credits share the same limits as manual price and chart requests.
  lookup.hourly=async end=>{
    const at=clock(),s=Hourly.session(at);
    if(!key?.trim()||!s.due||s.end!==end)return null;
    if(at<pause||minute.filter(t=>at-t<60000).length>1||day.filter(t=>at-t<86400000).length>793)return null;
    const empty=()=>Hourly.tickers.map(symbol=>({symbol}));
    const report=rows=>({version:1,source:'Twelve Data',end,checked:clock(),rows});
    const dayOf=eastern(end).date;
    // SPY is only a session check. Never use it as a substitute for a stock.
    let guard;
    try{
      const status=await get('quote',{symbol:'SPY',country:'United States',interval:'1day'},1);
      guard=readQuote(status,'SPY',clock());
    }catch(e){if(e==='quota')return null;}
    if(guard?.session!=='regular'||guard.delayed||guard.ms<end-60000||guard.day!==dayOf)return report(empty());
    const rows=await Promise.all(Hourly.tickers.map(async symbol=>{
      try{
        const data=await get('time_series',{symbol,country:'United States',interval:'1min',
          order:'desc',outputsize:'390',timezone:'UTC',prepost:'false'},1);
        // A bar timestamp is its start. Exclude anything in the next hour,
        // including the still-forming minute at the boundary.
        const series=chartSeries(data,{symbol,day:dayOf,ms:end-1},undefined,clock());
        return Hourly.measure(symbol,series?.rows,s.endMinute);
      }catch{return {symbol};}
    }));
    return report(rows);
  };
  return lookup;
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
