// Offline publication only. No HTTP handler can enqueue, select or regenerate a script.
import {createHash} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {ledger} from '../gas2/core/ledger.mjs';
import {dbStore} from '../gas2/core/store.mjs';
import {policy} from '../gas2/core/catalog.mjs';
import {createWelcomeAudio} from '../welcome/audio.mjs';
import {validateWav} from './playback.mjs';

const grantKey='publication:guides177';
const digest='85886cc9ac0daf0bfd9b6a5aecef5971c56055a5cb7e1b73af733f10fdb8a9ba';
const linesTable='korlix_guide177_lines';
const count=81, ceiling=20000; // USD micros per unique script, including input.
const sponsor={id:'rici-guides'};
const hash=s=>createHash('sha256').update(s).digest('hex');
function ensure(ok,code='closed'){if(!ok)throw Object.assign(Error(code),{code});}
function authorized(g,now){
  return g?.active===true && g.digest===digest && Number.isSafeInteger(g.expires) &&
    g.expires>now && g.expires-now<=3600000 && g.cap===count*ceiling &&
    Number.isSafeInteger(g.reserved) && g.reserved>=0 && g.reserved%ceiling===0 &&
    g.reserved+ceiling<=g.cap;
}

// The service-only publication grant contains two one-run sponsor rules.
// Incorporate these in this ledger instance only. Every reservation checks the
// grant and current company policy revisions and consumes its budget atomically.
// Neither the stored policy nor the ordinary background worker is changed.
export function publicationStore(store,now=Date.now){
  return {async read(keys){
    const rows=await store.read([...new Set([...keys,grantKey])]);
    const g=rows[grantKey]?.v,source=rows.policy;
    ensure(authorized(g,now()) && source?.rev===g.policyRevision && source.v.version===g.policyVersion);
    const rules=source.v.policies;
    const names=['global:*','agent:tech01','provider:openai','feature:narration','background:*'];
    const key=p=>p.scope+':'+p.id;
    for(const name of names)ensure(rules.filter(p=>key(p)===name).length===1);
    const scoped=g.rules.map(policy);
    ensure(scoped.length===2 && key(scoped[0])==='feature:narration' && key(scoped[1])==='background:*');
    for(const p of scoped)ensure(p.concurrent===1&&!p.paused&&p.dailyUsd===1.62&&p.monthlyUsd===1.62);
    ensure(!rows['margin-stop:narration']?.v?.until || rows['margin-stop:narration'].v.until<=now());
    const merged=rules.map(rule=>scoped.find(p=>key(p)===key(rule))??rule);
    return {...rows,policy:{...source,v:{...source.v,policies:merged}}};
  },async commit(expected,updates,events){
    // Only one new, uncharged sponsor hold may use this store.
    ensure(!Object.hasOwn(updates,'policy')&&!Object.hasOwn(updates,grantKey));
    const runs=Object.keys(updates).filter(k=>k.startsWith('run:'));
    if(!runs.length){
      ensure(!Object.keys(updates).length);
      return store.commit(expected,updates,events);
    }
    const r=updates[runs[0]];
    ensure(runs.length===1 && r.feature==='narration' && r.background && r.status==='held' &&
      r.agent==='tech01' && r.paid===0 && r.rate.total===ceiling && r.rate.providerMicros.openai===ceiling);
    const proof=await store.read([grantKey,'margin-stop:narration']);
    const row=proof[grantKey],g=row?.v,stop=proof['margin-stop:narration'];
    ensure(authorized(g,now()) && expected.policy===g.policyRevision && !(stop?.v?.until>now()));
    const reserved=g.reserved+ceiling;
    return store.commit({...expected,[grantKey]:row.rev,'margin-stop:narration':stop?.rev??0},
      {...updates,[grantKey]:{...g,reserved,active:reserved<g.cap}},events);
  }};
}
export function verifyLines(rows){
  ensure(Array.isArray(rows)&&rows.length===count,'catalog');
  const pairs=rows.map(({clip,script})=>{
    ensure(typeof script==='string'&&script.length<=73&&clip===hash('rici-guide30-v1\0'+script),'catalog');
    return [clip,script];
  }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  ensure(hash(JSON.stringify(pairs))===digest,'catalog');
}
async function save(db,clip,id,bytes){
  const wav=validateWav(bytes).toString('base64');
  // Retrying storage is safe. A provider request never lives in this loop.
  for(let attempt=0;attempt<3;attempt++){
    try{
      const write=await db.from(linesTable).update({wav}).eq('clip',clip)
        .eq('attempt',id).is('wav',null).select('clip').maybeSingle();
      if(!write.error&&write.data?.clip===clip)return;
      const check=await db.from(linesTable).select('wav').eq('clip',clip).eq('attempt',id).maybeSingle();
      if(!check.error&&check.data?.wav===wav)return;
    }catch{}
    await pause(350);
  }
  ensure(false,'storage');
}
export async function publishOnce({database,gas,speak,secret,store=dbStore(database)}){
  ensure(gas.mode()==='enforce' && !!secret);
  const state=await store.read([grantKey]);
  if(!authorized(state[grantKey]?.v,Date.now()))return;
  const data=await database.from(linesTable).select('clip,script,attempt').order('clip');
  ensure(!data.error,'catalog');
  verifyLines(data.data);
  const settings={secret,developer:()=>false,marginPilot:true,
    cards:{narration:{approved:true,providers:{openai:500},maxUnits:40}},
    defaultUser:{paused:false,concurrent:1,dailyUsd:1.62,monthlyUsd:1.62}};
  const admissions=ledger({...settings,store:publicationStore(store)});
  const receipts=ledger({...settings,store});
  let ready=0,failed=0;
  for(const line of data.data){
    if(line.attempt)continue;
    const {script,clip}=line;
    const hold=await admissions.reserve({user:sponsor,feature:'narration',units:40,
      background:true,worker:true,planGrant:0,agent:'tech01',key:'guide177:'+clip,
      fingerprint:admissions.digest('guide177',clip)});
    const id=hold.id;
    let dispatched=false,received=false,ref;
    try{
      const claim=await database.from(linesTable).update({attempt:id}).eq('clip',clip)
        .is('attempt',null).select('clip').maybeSingle();
      ensure(!claim.error&&claim.data?.clip===clip,'claim');
      const bytes=await createWelcomeAudio({text:script,tone:'patient and encouraging',timeoutMs:30000,
        speak:async(payload,options)=>{
          ensure(!dispatched && payload.voice==='marin' && payload.model==='gpt-4o-mini-tts');
          dispatched=true;
          const response=await speak({...payload,instructions:payload.instructions.replace('supplied welcome','supplied tutorial step')},
            {...options,maxRetries:0});
          ref=response?.headers?.get('x-request-id');
          return response;
        }}).get();
      received=true;
      await save(database,clip,id,bytes);
      ready++;
    }catch(e){
      failed++;
      if(!dispatched||received)throw e;
    }finally{
      if(ref)await gas.recordProviderRef?.(id,'openai',ref).catch(()=>{});
      await receipts.finish({id,user:sponsor,outcome:dispatched?'completed':'cancelled',
        ...(!dispatched?{costs:{openai:0}}:{})});
    }
    if(failed>=2)break;
    if((ready+failed)%10===0)console.info('Guide177 progress',{ready,failed});
    await pause(650);
  }
  console.info('Guide177 finished',{ready,failed});
}
