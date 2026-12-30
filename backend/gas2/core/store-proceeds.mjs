// Keep order references encrypted. Never store purchase tokens or signed receipts.
// USD micros only. A conservative allowance is not a settled store payment.
import {createHash,createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {atomic,rows} from './store.mjs';
import {okInt,stop} from './catalog.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const day=86400000;
const json=value=>Buffer.from(JSON.stringify(value));
const validate=b=>{if(!b)stop('invalid_receipt',409);};
function micros(m){
  if(m?.currencyCode!=='USD'||!/^\d{1,6}$/.test(String(m.units??0))||!okInt(m.nanos??0,999999999))return null;
  return Number(m.units??0)*1000000+Math.floor((m.nanos??0)/1000);
}
export function assessOrder(row,{product,orderId,receiptHash}){
  validate(row?.orderId===orderId&&typeof row.purchaseToken==='string'&&hash(row.purchaseToken)===receiptHash&&
    row.lineItems?.length===1&&row.lineItems[0].productId===product&&row.state==='PROCESSED');
  const gross=micros(row.total);
  if(gross===null)return {};
  const tax=row.tax==null?0:micros(row.tax);
  const net=micros(row.developerRevenueInBuyerCurrency);
  validate(tax!==null&&tax<=gross&&(net===null||net<=gross));
  return {netMicros:net,grossMicros:gross-tax};
}
export function provisional({grossMicros,netMicros},usdCents){
  if(!okInt(grossMicros,1e11)||!okInt(usdCents,1000000))return null;
  return Math.min(Math.floor(Math.min(grossMicros,usdCents*10000)*0.60),okInt(netMicros)?netMicros:Infinity);
}
export function trackOrders({store,gas,verifier,env,clock=Date.now}){
  const secret=env.KORLIX_GAS2_ORDER_KEY;
  if(!/^[a-f0-9]{64}$/.test(secret??''))throw Error('Missing financial reference key');
  const key=Buffer.from(secret,'hex');
  function protect(id,data){
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
    c.setAAD(Buffer.from(id));
    return Buffer.concat([iv,c.update(json(data)),c.final(),c.getAuthTag()]).toString('base64');
  }
  function read(id,blob){
    const buf=Buffer.from(blob,'base64'),c=createDecipheriv('aes-256-gcm',key,buf.subarray(0,12));
    c.setAAD(Buffer.from(id));c.setAuthTag(buf.subarray(-16));
    return JSON.parse(Buffer.concat([c.update(buf.subarray(12,-16)),c.final()]).toString());
  }
  // A queue item may exist only AFTER an idempotent grant. Retrying it can
  // finalize proceeds, but can never grant a new purchase or consume a token.
  async function track(data,basis){
    const id='play-order:'+data.receiptHash;
    const now=clock();
    await atomic(store,[id],tx=>{
      if(tx.get(id))return;
      tx.set(id,{sealed:protect(id,data),expires:now+60*day,next:now,state:'unconfirmed'});
    });
    if(okInt(basis.netMicros))await check(id,basis);
  }
  async function check(id,prior){
    const token=randomUUID(),now=clock();
    const job=await atomic(store,[id],tx=>{
      const old=tx.get(id);
      if(!old?.sealed||old.next>now||old.until>now)return;
      if(old.expires<=now){tx.set(id,{state:old.state==='matched'?'closed':'review'});return;}
      tx.set(id,{...old,token,until:now+90000});return old;
    });
    if(!job)return;
    let state='pending',amount=job.amount??null;
    try{
      const item=read(id,job.sealed);
      const {product,userId,seconds,receiptHash,orderId,usdCents}=item;
      const net=prior??await verifier.readNet(item);
      if(net.grossMicros==null)state='currency_review';
      else if(okInt(net.netMicros)){
        if(amount!==null&&amount!==net.netMicros)state='review';
        else{
          const added=await gas.postVerifiedPurchase({verified:true,user:{id:userId},product,seconds,
            receipt:'google:'+receiptHash,voiceOnly:false,netMicros:net.netMicros,orderHash:hash(orderId),existingOnly:true});
          validate(added===false);
          state='matched';amount=net.netMicros;
        }
      }else if(net.grossMicros>0&&amount===null){
        await gas.postVerifiedPurchase({verified:true,storeVerified:true,user:{id:userId},product,seconds,
          receipt:'google:'+receiptHash,voiceOnly:false,netMicros:null,orderHash:hash(orderId),
          consumed:true,provisionalMicros:provisional(net,usdCents)});
      }
    }catch(err){state=err.code==='store_unavailable'?'unavailable':'review';}
    await atomic(store,[id],tx=>{
      if(tx.get(id)?.token!==token)return;
      tx.set(id,{...job,state,amount,next:clock()+(state==='matched'||state.includes('review')?day:3600000),until:0});
    });
  }
  async function refresh(){
    const due=[];let before='';
    for(let page=0;page<200;page++){
      const part=await store.scan({prefix:'play-order:',limit:500,before});
      due.push(...part.filter(j=>j.v.sealed&&j.v.next<=clock()&&!(j.v.until>clock())));
      if(part.length<500)break;
      before=part.at(-1).k;
    }
    for(const row of due.sort((a,b)=>a.v.next-b.v.next).slice(0,16))await check(row.k);
  }
  async function summary(){
    const all=await rows(store,{prefix:'play-order:'});
    return {tracked:all.length,matched:all.filter(j=>['matched','closed'].includes(j.state)).length,
      review:all.filter(j=>j.state.includes('review')).length,unavailable:all.filter(j=>j.state==='unavailable').length};
  }
  return {track,refresh,summary};
}
