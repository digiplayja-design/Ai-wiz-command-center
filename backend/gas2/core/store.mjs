import {randomUUID} from 'node:crypto';
import {stop} from './catalog.mjs';

// The whole transaction retries only before any provider dispatch. The caller
// supplies a pure function, so compare-and-swap conflicts never retry paid work.
export async function atomic(store,keys,fn) {
  keys=[...new Set(keys)];
  if(!keys.length||keys.length>96)stop('invalid_scope',400);
  for(let retry=0;retry<12;retry++) {
    const rows=await store.read(keys);
    const pending={},events=[];
    const tx={
      get(k,fallback=null) {
        if(!keys.includes(k))throw Error('Unobserved record');
        return structuredClone(Object.hasOwn(pending,k)?pending[k]:rows[k]?.v??fallback);
      },
      set(k,v) {
        if(!keys.includes(k))throw Error('Unobserved write');
        pending[k]=structuredClone(v);
      },
      event(e) {events.push({id:randomUUID(),...e});},
    };
    const result=fn(tx);
    if (result?.then)throw Error('External work inside GAS transaction');
    if(!Object.keys(pending).length&&!events.length)return result;
    const expected=Object.fromEntries(keys.map(k=>[k,rows[k]?.rev||0]));
    if(await store.commit(expected,pending,events))return result;
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,1<<retry)*Math.random()));
  }
  stop('busy',503);
}

// Service role only. Reads and receipt projection are deliberately independent
// of customer profile tables and unrelated standalone app purchases.
export function dbStore(database,space='enforce') {
  async function rpc(name,args) {
    const result=await database.rpc('korlix_gas2_'+name,{p_space:space,...args});
    if(result.error||result.data==null)stop('ledger_unavailable',503);
    return result.data;
  }
  return {
    read:keys=>rpc('read',{p_keys:keys}),
    commit:(expected,pending,events)=>rpc('commit',{p_expected:expected,p_updates:pending,p_events:events}),
    scan:({prefix='',since='',user='',limit=500,before='',events=false})=>
      rpc('scan',{p_prefix:prefix,p_since:since,p_user:user,p_limit:limit,p_before:before,p_events:events}),
  };
}
export async function rows(store,query) {
  const all=[];let before='';
  do {
    const list=await store.scan({...query,before,limit:500});
    if(!Array.isArray(list))stop('ledger_unavailable',503);
    all.push(...list);
    if(list.length<500)return all.map(r=>r.v);
    before=list.at(-1).k;
    if(!before || all.length>100000)stop('report_limit',503);
  }while(true);
}
