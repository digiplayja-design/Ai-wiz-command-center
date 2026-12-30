// Service-only, read-only reporting. Never grant or cancel an entitlement
// from monthly aggregates. Only an exact verified receipt settles that lot.
import {sign,randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {atomic} from './store.mjs';
import {createProviderImports} from './provider-import.mjs';
const MAX=12*1024*1024, DAY=86400000, lock='finance16:run';
const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
function requireValid(v){if(!v)throw Error('Unexpected finance report');}
export function parseApple(input,products,period){
  if(input[0]===31&&input[1]===139)input=gunzipSync(input,{maxOutputLength:MAX});
  requireValid(input.length<=MAX);
  const lines=input.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/);
  const split=line=>line.split('\t').map(x=>x.trim().replace(/^"(.*)"$/,'$1'));
  const head=split(lines.shift()).map(v=>v.toLowerCase());
  const column=(...names)=>{
    const i=head.findIndex(h=>names.includes(h));requireValid(i>=0);return i;
  };
  const vendor=head.indexOf('vendor identifier'),isrc=head.findIndex(h=>/^isrc\s*\/\s*isbn$/.test(h));
  requireValid(vendor>=0||isrc>=0);
  const q=column('quantity'),
    value=column('extended partner share'),currency=column('partner share currency'),type=column('sale or return');
  let netMicros=0,units=0,returns=0,unconverted=0;
  for(const line of lines){
    if(!line.trim())continue;
    const fields=split(line);
    if(!products.has(fields[vendor]||fields[isrc]))continue;
    requireValid(fields.length>=Math.max(q,value,currency,type)+1);
    if(fields[currency]!=='USD'){unconverted++;continue;}
    const count=Number(fields[q]),amount=fields[value],reversal=fields[type]==='R';
    requireValid(['S','R'].includes(fields[type])&&Number.isSafeInteger(count)&&count!==0&&
      (reversal||count>0)&&/^-?\d{1,10}(\.\d{1,6})?$/.test(amount));
    const n=Math.round(Number(amount)*1e6);
    requireValid(reversal?n<=0:n>=0);
    netMicros+=n;
    if(reversal)returns+=Math.abs(count);else units+=count;
    requireValid([netMicros,units,returns].every(Number.isSafeInteger));
  }
  return {period,netMicros,units,returns,unconverted};
}
async function appleReport(env,request,now){
  const products=new Set(Object.keys(JSON.parse(env.KORLIX_GAS2_PRODUCTS||'{}').apple||{}));
  const prefix='KORLIX_GAS2_APPLE_FINANCE_';
  const [kid,iss,privateKey,vendor]=['KEY_ID','ISSUER_ID','PRIVATE_KEY','VENDOR'].map(k=>env[prefix+k]);
  if(!products.size)return {state:'pending_products',months:[]};
  if(![kid,iss,privateKey,vendor].every(Boolean))return {state:'missing_access',months:[]};
  const iat=Math.floor(now/1000);
  requireValid(/^\d+$/.test(vendor));
  const months=[],stamp=new Date(now);
  for(let m=1;m<=2;m++){
    const period=new Date(Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth()-m,1)).toISOString().slice(0,7);
    const url=new URL('https://api.appstoreconnect.apple.com/v1/financeReports');
    for(const [field,v] of Object.entries({reportDate:period,regionCode:'ZZ',vendorNumber:vendor,reportType:'FINANCIAL'}))
      url.searchParams.set('filter['+field+']',v);
    // Apple checks the query filters when authorizing a scoped token.
    // Bind each short-lived token to just this vendor, period and report.
    const scope=['GET '+url.pathname+decodeURIComponent(url.search)];
    const content=enc({alg:'ES256',kid,typ:'JWT'})+'.'+enc({iss,iat,exp:iat+300,aud:'appstoreconnect-v1',scope});
    const jwt=content+'.'+sign('sha256',Buffer.from(content),{key:privateKey.replace(/\\n/g,'\n'),
      dsaEncoding:'ieee-p1363'}).toString('base64url');
    const r=await request(url.href,{headers:{Accept:'application/a-gzip',Authorization:'Bearer '+jwt},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(r.status===404)continue;
    if([401,403].includes(r.status))return {state:'access_denied',httpStatus:r.status,months:[]};
    if(!r.ok)return {state:'review',httpStatus:r.status,months:[]};
    requireValid(r.ok&&!r.redirected&&Number(r.headers.get('content-length')||0)<=MAX);
    const chunks=[];let n=0;
    for await(const part of r.body){n+=part.byteLength;requireValid(n<=MAX);chunks.push(part);}
    months.push(parseApple(Buffer.concat(chunks),products,period));
  }
  return {state:months.length?'imported':'waiting',months};
}
export function financeService({store,env=process.env,clock=Date.now,request=fetch,getGas,getPacks}){
  const enabled=env.KORLIX_GAS2_MODE==='enforce'&&env.KORLIX_GAS2_MARGIN_PILOT==='true';
  const providers=createProviderImports({store,env,clock,request});
  let timer,first,active=false;
  async function summary(){
    const [daily,google,provider]=await Promise.all([store.read([lock]),getPacks()?.orders?.summary(),providers.summary()]);
    return {providers:provider,google:google??null,apple:daily[lock]?.v?.apple??{state:'waiting',months:[]}};
  }
  async function tick(){
    if(!enabled||active)return;
    active=true;
    try{
      await getPacks()?.orders?.refresh();
      const token=randomUUID(),now=clock();
      const taken=await atomic(store,[lock],tx=>{
        const old=tx.get(lock,{});
        if(old.next>now||old.until>now)return false;
        tx.set(lock,{...old,token,until:now+300000});return true;
      });
      if(!taken)return;
      const audit=await getGas().reviewMargins();
      const result=await appleReport(env,request,now).catch(()=>({state:'review',months:[]}));
      const next=(Math.floor((now-10800000)/DAY)+1)*DAY+10800000;
      await atomic(store,[lock,...result.months.map(r=>'apple-finance:'+r.period)],tx=>{
        const old=tx.get(lock);
        if(old?.token!==token||old.until<=clock())return;
        const apple={...result,asOf:new Date(now).toISOString()};
        if(!apple.months.length&&old.apple?.months?.length)apple.previous=old.apple.months;
        for(const row of apple.months)tx.set('apple-finance:'+row.period,row);
        tx.set(lock,{next,apple,audit});
      });
    }finally{active=false;}
  }
  function start(){
    if(!enabled||timer)return;
    providers.start();
    const run=()=>tick().catch(()=>console.warn('GAS margins review unavailable'));
    first=setTimeout(run,12000);first.unref?.();
    timer=setInterval(run,900000);timer.unref?.();
  }
  return {start,summary,tick,stop(){providers.stop();clearInterval(timer);clearTimeout(first);timer=null;}};
}
