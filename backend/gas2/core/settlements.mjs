import {createHash,randomUUID} from 'node:crypto';
import {atomic,dbStore} from './store.mjs';
import {okInt,validId,stop} from './catalog.mjs';

// Only already verified service evidence crosses this boundary. There is no
// public receipt, grant, invoice or balance import endpoint.
const actor=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const operation=v=>typeof v==='string'&&/^r_[a-f0-9]{32}$/.test(v);
const object=x=>x!=null&&typeof x==='object'&&!Array.isArray(x);
function check(value){if(!value)stop('review_evidence',400);}
function binding(provider,id){
  check(validId(provider)&&typeof id==='string'&&/^[a-zA-Z0-9._:-]{3,256}$/.test(id));
  return 'binding:'+createHash('sha256').update(JSON.stringify([provider,id])).digest('hex');
}

export function settlementBridge({database,env=process.env,getGas,store=dbStore(database)}) {
  const enabled=env.KORLIX_GAS2_SETTLEMENTS_ENABLED==='true'&&env.KORLIX_GAS2_MODE==='enforce';
  const products=enabled?JSON.parse(env.KORLIX_GAS2_PRODUCTS||'{}'):{};
  let running=false,timer;
  async function rpc(name,args){
    const result=await database.rpc('korlix_gas2_'+name,args);
    if(result.error||result.data==null)stop('ledger_unavailable',503);
    return result.data;
  }
  async function recordProviderRef(id,provider,providerId) {
    if(!enabled)return;
    check(operation(id));
    const key=binding(provider,providerId);
    await atomic(store,[key],tx=>{
      const prior=tx.get(key);
      if(prior)check(prior.id===id);
      else tx.set(key,{id});
    });
  }
  async function apply(row) {
    const {kind,actor:userId,source,receipt_hash:hash,facts:f}=row;
    check(object(f)&&f.verified===true&&f.environment==='production'&&
      typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)&&validId(source));
    const receipt=source+':'+hash;
    if(kind==='cost'){
      check(userId===null&&f.currency==='USD'&&f.final===true&&object(f.costs)&&
        Object.hasOwn(f.costs,source)&&Object.keys(f.costs).every(validId)&&
        Object.values(f.costs).every(x=>okInt(x,1000000000000)));
      let id=f.ref;
      if(f.providerId!=null){
        const key=binding(source,f.providerId);
        const linked=(await store.read([key]))[key]?.v?.id;
        if(!linked)stop('unmatched_evidence',409);
        check(id==null||id===linked);
        id=linked;
      }
      check(operation(id));
      await getGas().reconcileCost(id,f.costs,receipt);
      return;
    }
    check(['purchase','opening'].includes(kind)&&['apple','google','web'].includes(source)&&
      actor(userId)&&userId===f.userId&&f.app==='com.korlixdeveloper.korlixai'&&
      f.status==='settled'&&f.revoked===false&&f.refunded===false&&f.expiresAt===null&&
      validId(f.product)&&!/(?:^|[._-])brain(?:[._-]|$)/i.test(f.product)&&
      okInt(f.netMicros,100000000000)&&f.currency==='USD');
    const catalog=products?.[source];
    check(object(catalog)&&Object.hasOwn(catalog,f.product));
    const p=catalog[f.product];
    check(object(p)&&okInt(p.seconds,360000)&&p.seconds>0&&typeof p.voiceOnly==='boolean');
    let seconds=p.seconds;
    if(kind==='opening'){
      check(f.sourceClosed===true&&f.grantedSeconds===seconds&&f.heldSeconds===0&&
        okInt(f.usedSeconds,seconds-1));
      seconds-=f.usedSeconds;
    } else check(f.usedSeconds===0&&f.heldSeconds===0);
    // Preserve the pro-rata basis for an opening balance without rounding up.
    const netMicros=Number(BigInt(f.netMicros)*BigInt(seconds)/BigInt(p.seconds));
    await getGas().postVerifiedPurchase({user:{id:userId},receipt,product:f.product,
      seconds,netMicros,voiceOnly:p.voiceOnly,verified:true});
  }
  async function drain(id=null){
    const counts={applied:0,review:0,pending:0};
    if(!enabled)return counts;
    check(id===null||actor(id));
    const lease=randomUUID();
    const jobs=await rpc('claim_evidence',{p_actor:id,p_lease:lease});
    check(Array.isArray(jobs)&&jobs.length<=20);
    for(const row of jobs){
      let state='applied';
      try{
        check(id===null||id===row.actor);
        await apply(row);
      }catch(err){
        const permanent=['receipt_conflict','already_reconciled','invalid_receipt','review_evidence','invalid_amount'];
        state=permanent.includes(err.code)||row.attempt>=24?'review':'pending';
      }
      const ok=await rpc('finish_evidence',{p_id:row.id,p_lease:lease,p_state:state});
      if(ok!==true)stop('evidence_lease_expired',409);
      counts[state]++;
    }
    return counts;
  }
  async function beforeWallet(user){
    if(!enabled)return {};
    check(actor(user?.id));
    await drain(user.id);
    const linkedVoiceSeconds=await rpc('linked_voice',{p_actor:user.id});
    check(okInt(linkedVoiceSeconds));
    return {linkedVoiceSeconds};
  }
  function start(){
    if(!enabled||timer)return;
    timer=setInterval(async()=>{
      if(running)return;
      running=true;
      try{await drain();}
      catch{console.warn('AI GAS settlement check unavailable');}
      finally{running=false;}
    },60000);
    timer.unref?.();
  }
  return {beforeWallet,recordProviderRef,drain,start,stop(){clearInterval(timer);timer=null;}};
}
