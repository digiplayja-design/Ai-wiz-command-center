import {provisional,trackOrders} from './store-proceeds.mjs';
import {createHmac} from 'node:crypto';
import {dbStore,atomic} from './store.mjs';
import {stop,ONE,validId} from './catalog.mjs';
import {createHubStore} from './hub-store.mjs';

const validDigest=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const cents=new Map([[60,3000],[120,5500],[180,8000],[300,12499]]);
const prices={voice:1,voice_pro:2,video_call:3,camera:1,conference:1};

// No checkout, purchase restoration by email, or client-specified value.
// An existing store transaction must be bound to the signed-in Hub account.
export function registerHubPacks(app,{gas,requireUser,profile,database,getAppleConfig,
    env=process.env,store=dbStore(database),verifier=createHubStore({getAppleConfig,env}),clock=Date.now}){
  const enabled=gas.liveV2Only&&gas.mode()==='enforce'&&
    env.KORLIX_GAS2_SETTLEMENTS_ENABLED==='true'&&env.KORLIX_GAS2_HUB_PURCHASES==='true';
  if(!enabled)return;
  const margin=env.KORLIX_GAS2_MARGIN_PILOT==='true';
  const orders=margin?trackOrders({store,gas,verifier,env,clock}):null;
  const secret=env.KORLIX_GAS2_KEY;
  if(!secret||secret.length<32)throw Error('A dedicated GAS ledger key is required');
  const products=JSON.parse(env.KORLIX_GAS2_PRODUCTS||'{}');
  const config=JSON.parse(env.KORLIX_GAS2_CONFIG||'{}');
  const catalog=[];
  for(const [source,skus] of Object.entries(products)){
    if(!['apple','google'].includes(source))throw Error('Invalid Hub platform');
    const seen=new Set();
    for(const [product,item] of Object.entries(skus)){
      const credits=item.seconds/60;
      if(!validId(product)||/brain/i.test(product)||item.voiceOnly!==false||typeof item.seconds!=='number'||
         !cents.has(credits)||cents.get(credits)!==item.usdCents||seen.has(credits))
        throw Error('Invalid Hub credit pack');
      seen.add(credits);
      catalog.push({source,product,credits,usdCents:item.usdCents});
    }
  }
  const rates={};
  for(const [key,value] of Object.entries(prices)){
    const c=config.cards?.[key];
    if(!c?.approved)continue;
    if(c.ticksPerUnit*(key==='conference'?1:60)!==value*ONE)throw Error('Check Hub unit pricing');
    rates[key]={credits:value,unit:key==='conference'?'reply':'minute'};
  }
  const identity=(...ids)=>createHmac('sha256',secret).update(JSON.stringify(ids)).digest('hex');
  async function checkRate(user){
    const k='verification:'+identity('frequency',user.id);
    const now=clock();
    await atomic(store,[k],tx=>{
      const old=tx.get(k,{starts:[]}).starts.filter(t=>t>now-60000);
      if(old.length>=8)stop('limit',429);
      tx.set(k,{starts:[...old,now]});
    });
  }
  function endpoint(name,run){
    app.post('/api/gas2/'+name,async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{
        if(!req.is('application/json')||Object.keys(req.query||{}).length)stop('invalid_request',400);
        const user=await requireUser(req);
        if(!user?.id||user.is_anonymous===true)stop('unauthorized',401);
        const actor=await profile(user);
        if(!actor||actor.id!==user.id||actor.is_disabled)stop('access',403);
        const data=await run(user,req.body);
        return res.json(data);
      }catch(err){
        const code=[400,401,403,409,429].includes(err.statusCode)?err.statusCode:503;
        return res.status(code).json({error:'AI GAS purchase could not be confirmed.',retryable:code===503||code===429});
      }
    });
  }
  // A known pricing outage pauses new offers only. Always accept retries
  // for existing receipts. Never use store health as proof of a purchase.
  // Keep this short pause consistent across instances and restarts. Only a
  // verified store response can mark the platform as priced or unpriced.
  const healthKey=source=>'checkout-health:'+source;
  const pricingHealth=async(source,ok)=>{
    const key=healthKey(source);
    await atomic(store,[key],tx=>{
      const until=tx.get(key)?.until??0;
      if(!ok||until>clock())tx.set(key,{until:ok?0:clock()+300000});
    });
  };
  const checkoutReady=async()=>{
    const state=margin?await store.read(['apple','google'].map(healthKey)):{};
    const available=source=>catalog.some(p=>p.source===source)&&
      !(state[healthKey(source)]?.v?.until>clock());
    let apple=available('apple');
    if(apple&&getAppleConfig){
      try{
        const c=await getAppleConfig();
        apple=!!(c?.productionConfigured&&c.productionClient&&c.productionVerifier);
      }catch{apple=false;}
    }
    return {apple,google:available('google')};
  };
  endpoint('catalog',async()=>({version:2,currency:'USD',packs:catalog,rates,checkoutReady:await checkoutReady(),
    basicStarterCredits:config.starterCredits??0,priceSource:'store'}));
  endpoint('verify',async(user,body)=>{
    if(!body||typeof body!=='object'||Object.keys(body).sort().join(',')!=='product,source,token')
      stop('invalid_request',400);
    const {source,product,token}=body;
    const pack=catalog.find(p=>p.source===source&&p.product===product);
    if(!pack||typeof token!=='string'||!token.length||token.length>4096)stop('invalid_receipt',400);
    await checkRate(user);
    const {receiptHash,orderHash,consumed,orderId,basis={}}=await verifier.verify({userId:user.id,source,product,token});
    if(!validDigest(receiptHash)||orderHash!==null&&!validDigest(orderHash)||typeof consumed!=='boolean')
      stop('invalid_receipt',409);
    const receipt=source+':'+receiptHash;
    const key='storeclaim:'+identity('receipt',receipt);
    const owner=identity('buyer',user.id,source,product,pack.credits);
    function matches(prior){
      if(prior&&(prior.owner!==owner||(prior.orderHash&&orderHash&&prior.orderHash!==orderHash)))
        stop('receipt_conflict',409);
    }
    // Persist a non-spendable entitlement before consumption. If the worker
    // stops after consuming it, the same verified transaction can finish once.
    const claim=await atomic(store,[key],tx=>{
      const prior=tx.get(key);
      matches(prior);
      if(!prior&&!consumed)tx.set(key,{owner,orderHash,credited:false});
      return prior;
    });
    // Keep an unpriced purchase recoverable on the device. Never consume it
    // or grant unusable credits when financial access is temporarily missing.
    let estimate=margin?provisional(basis,pack.usdCents):null;
    if(margin&&!claim?.credited){
      await pricingHealth(source,estimate>0);
      if(!(estimate>0))stop('store_unavailable',503);
    }
    if(margin&&claim?.credited)estimate=null;
    if(source==='google'&&!consumed)await verifier.consume({source,product,token});
    // A consumed token without a matching claim is eligible for ledger replay
    // only. A durable pre-consumption claim already matched this purchase.
    const added=await gas.postVerifiedPurchase({user:{id:user.id},verified:true,storeVerified:true,
      receipt,product,seconds:pack.credits*60,voiceOnly:false,netMicros:null,orderHash:orderHash??claim?.orderHash??null,
      provisionalMicros:estimate,
      consumed:consumed&&!claim});
    if(orders&&source==='google'&&orderId)
      await orders.track({userId:user.id,product,orderId,receiptHash,seconds:pack.credits*60,usdCents:pack.usdCents},basis);
    if(!claim?.credited)await atomic(store,[key],tx=>{
      const prior=tx.get(key);
      matches(prior);
      tx.set(key,{owner,orderHash:orderHash??prior?.orderHash??null,credited:true});
    });
    return {verified:true,product,credits:pack.credits,creditedNow:added===true,finishTransaction:source==='apple'};
  });
  return {orders,checkCatalog:()=>Promise.all(catalog.filter(p=>p.source==='google')
    .map(p=>verifier.checkOffer(p.product,p.usdCents)))};
}
