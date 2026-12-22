// One Elroy installation. All addresses, symbols, times and phrases are fixed.
// Nothing in this module has access to a broker or to a practice ledger.
import {createHash,randomUUID} from 'node:crypto';
import Hourly from './elroy_signal.cjs';
import {appleSender} from './elroy_push.mjs';
const company={META:'Meta',AMZN:'Amazon',WMT:'Walmart',MSFT:'Microsoft',NVDA:'NVIDIA',TSLA:'Tesla'};
const fields='slot,revision,binding,device_token,lease_until,report,notified';
export const tokenOK=t=>typeof t==='string'&&/^(?:[a-f0-9]{2}){16,128}$/.test(t);
const binding=row=>createHash('sha256').update(JSON.stringify(
  [row.sponsor_id,row.key_id,row.paired_at,row.apple_bundle,row.apple_team])).digest('hex');
const paired=(row,now)=>row?.enabled===true&&!!row.key_id&&!!row.paired_at&&
  row.apple_bundle==='com.korlixdeveloper.elroytrading'&&Date.parse(row.valid_until)>now;

// Atomic compare-and-set prevents two processes or a foreground request from
// generating the same scan or claiming the same push twice during a deploy.
export function hourlyStore(db){
  const table=()=>db.from('elroy_hourly');
  return {
    async read(){
      const r=await table().select(fields).eq('slot',1).single();
      if(r.error||!r.data)throw Error('hourly storage');
      return r.data;
    },
    async change(old,changes){
      const r=await table().update({...changes,revision:randomUUID()}).eq('slot',1)
        .eq('revision',old.revision).select(fields).maybeSingle();
      if(r.error)throw Error('hourly storage');
      return r.data;
    }
  };
}

const extractToday=(report,now)=>Hourly.records([...(Array.isArray(report?.previous)?report.previous:[]),report],now);

export function createWatch({storage,link,market,clock=Date.now,send=null,preload=false}){
  async function register(row,token){
    if(!paired(row,clock())||!(token===null||send&&tokenOK(token)))return false;
    const b=binding(row);
    for(let n=0;n<3;n++){
      const old=await storage.read();
      if(old.binding===b&&old.device_token===token)return true;
      const current=await link();
      if(!paired(current,clock())||binding(current)!==b)return false;
      if(await storage.change(old,{binding:b,device_token:token}))return true;
    }
    return false;
  }

  async function archive(row){
    // A catch-up is read-only, including after the close and during a quota pause.
    if(!paired(row,clock()))return [];
    const state=await storage.read(),current=await link();
    if(!paired(current,clock())||binding(current)!==binding(row))return [];
    return extractToday(state.report,clock());
  }

  async function read(row){
    const s=Hourly.session(clock());
    if(!s.end||!paired(row,clock()))return null;
    const old=await storage.read();
    if(Hourly.valid(old.report,clock()))return old.report;
    if(!s.due||old.lease_until>clock())return null;
    const hold=await storage.change(old,{lease_until:clock()+20000});
    if(!hold)return null;
    let report=await market.hourly(s.end);
    // Never turn a quota error into a stale buy or sell. Permit a short retry
    // within the same hour, then send one explicit "data unavailable" result.
    if(!report&&clock()-s.end>=120000){
      report={version:1,source:'Twelve Data',end:s.end,checked:clock(),rows:Hourly.tickers.map(symbol=>({symbol}))};
    }
    if(!Hourly.valid(report,clock())||!Hourly.session(clock()).due)return null;
    const current=await link();
    if(!paired(current,clock())||binding(current)!==binding(row))return null;
    // A single revision holds the current scan and at most five older ones.
    // A new Eastern session replaces the previous day's excerpts.
    const previous=extractToday(hold.report,clock()).filter(r=>r.end<report.end).slice(-5);
    report={...report,directions:report.rows.map(r=>Hourly.side(r)),previous};
    const result=await storage.change(hold,{report,lease_until:0});
    return result?.report??null;
  }

  async function tick(){
    const s=Hourly.session(clock());
    if(!s.due||(!send&&!preload))return;
    const old=await storage.read();
    if(old.notified>=s.end)return;
    // An unregistered iPad can have a server-only report. Once the iPad
    // has chosen a setting, an opt-out must always supersede this flag.
    const waiting=preload&&old.binding==null&&old.device_token==null;
    if(!waiting&&(!send||!tokenOK(old.device_token)))return;
    const row=await link();
    if(!paired(row,clock())||(!waiting&&old.binding!==binding(row))){
      if(old.device_token)await storage.change(old,{device_token:null});
      return;
    }
    const report=await read(row);
    if(waiting)return;
    if(!Hourly.valid(report,clock())||!Hourly.session(clock()).due)return;
    const latest=await storage.read();
    if(latest.notified>=s.end||latest.binding!==old.binding||latest.device_token!==old.device_token)return;
    const claimed=await storage.change(latest,{notified:s.end});
    if(!claimed)return;
    // Re-check both the pairing and a possible opt-out immediately before send.
    const current=await link(),final=await storage.read(),now=clock();
    if(!paired(current,now)||binding(current)!==claimed.binding||claimed.revision!==final.revision||
       !Hourly.session(now).due||!Hourly.valid(report,now))return;
    const result=await send({token:claimed.device_token,expires:s.end+Hourly.life,
      title:'Rici · Practice only · '+s.label+' ET',
      body:Hourly.summary(report.rows,x=>company[x])+' No trades made.'});
    if(result==='invalid')await storage.change(claimed,{device_token:null});
  }
  return {read,register,tick,archive};
}

export function startWatch({store,market,available,clock}){
  if(process.env.ELROY_HOURLY_ENABLED!=='true'||!store?.hourly||!market?.hourly)return null;
  const send=appleSender();
  const preload=process.env.ELROY_MONITOR_BEFORE_REGISTRATION==='true';
  const watch=createWatch({storage:store.hourly,link:()=>store.read(),market,clock,send,preload});
  // Confirm the database path without fetching prices or exposing identifiers.
  void Promise.all([store.read(),store.hourly.read()]).then(([row,state])=>{
    const linked=paired(row,clock());
    const ready=tokenOK(state.device_token)&&linked&&binding(row)===state.binding;
    const mode=!linked?'unpaired':send&&ready?'alerts':preload&&!state.binding?'monitoring':'standby';
    const count=linked?extractToday(state.report,clock()).length:0;
    console.info('[elroy-hourly] storage ready, mode='+mode+', provider='+(send?'configured':'off')+', history=today, checks='+count);
  }).catch(()=>console.warn('[elroy-hourly] storage unavailable'));
  if(send||preload){
    let active=false,last=0;
    const run=async()=>{
      const s=Hourly.session(clock());
      if(active||!s.due||last===s.end||!available())return;
      active=true;
      try{
        await watch.tick();
        const row=await store.hourly.read();
        if(row.notified===s.end||(!tokenOK(row.device_token)&&Hourly.valid(row.report,clock()))){
          last=s.end;
          const count=row.report?.rows?.filter(r=>Hourly.side(r)!=='missing').length??0;
          console.info('[elroy-hourly] completed, verified='+count);
        }
      }catch{console.warn('[elroy] hourly check unavailable');}
      finally{active=false;}
    };
    setInterval(run,15000).unref();
    void run();
  }
  return watch;
}
