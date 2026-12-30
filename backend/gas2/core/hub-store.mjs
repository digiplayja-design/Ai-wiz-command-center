// Server only. The caller authenticates the buyer and allowlists each SKU.
// Neither this verifier nor the app determines the amount to credit.
import {assessOrder} from './store-proceeds.mjs';
import {createHash} from 'node:crypto';
import {stop,validId} from './catalog.mjs';

const HUB='com.korlixdeveloper.korlixai';
const PLAY='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+HUB+'/purchases/';
const hash=s=>createHash('sha256').update(s).digest('hex');
const uuid=s=>typeof s==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s);
const appleId=s=>typeof s==='string' && /^[1-9]\d{4,39}$/.test(s);
const opaque=(s,min,max)=>typeof s==='string'&&s.length>=min&&s.length<=max&&/^[!-~]+$/.test(s);
const consumed='CONSUMPTION_STATE_CONSUMED';
const unused='CONSUMPTION_STATE_YET_TO_BE_CONSUMED';
const reject=(status=409)=>stop('invalid_receipt',status);
const unavailable=()=>stop('store_unavailable',503);

function input(source,product,token){
  if(!validId(product)||/(?:^|[._-])brain(?:[._-]|$)/i.test(product)||
      !['apple','google'].includes(source)||
      (source==='apple'?!appleId(token):!opaque(token,10,4096)))reject(400);
}

function appleFacts(row,account,product,token){
  if(row?.bundleId!==HUB||row.environment!=='Production'||row.type!=='Consumable'||
      row.transactionId!==token||!appleId(row.originalTransactionId)||row.productId!==product||
      !uuid(row.appAccountToken)||row.appAccountToken.toLowerCase()!==account||
      row.quantity!==1||row.inAppOwnershipType!=='PURCHASED'||
      (row.transactionReason!=null&&row.transactionReason!=='PURCHASE')||
      row.expiresDate!=null||row.isUpgraded===true||row.revocationDate!=null||
      row.revocationType!=null||row.revocationPercentage!=null||row.revocationReason!=null)reject();
  // An original transaction can describe a chain. Grant per actual transaction.
  return {receiptHash:hash(row.transactionId),consumed:false,orderHash:null};
}

function playFacts(row,account,product){
  // A delayed store approval can race the purchase callback. Withhold
  // both consumption and credit and let the original receipt retry.
  if(row?.purchaseStateContext?.purchaseState==='PENDING')unavailable();
  const items=row?.productLineItem;
  const item=Array.isArray(items)&&items.length===1?items[0]:null;
  const offer=item?.productOfferDetails;
  if(row?.obfuscatedExternalAccountId!==account||row.testPurchaseContext!=null||
      row.testPurchase!=null||row.purchaseStateContext?.purchaseState!=='PURCHASED'||
      (row.purchaseCompletionTime!=null&&
        (typeof row.purchaseCompletionTime!=='string'||!Number.isFinite(Date.parse(row.purchaseCompletionTime))))||
      item?.productId!==product||offer?.quantity!==1||offer.refundableQuantity!==1||
      offer.rentOfferDetails!=null||offer.preorderOfferDetails!=null||
      ![unused,consumed].includes(offer.consumptionState)||
      (row.orderId!=null&&!opaque(row.orderId,1,256)))reject();
  return {consumed:offer.consumptionState===consumed,orderHash:row.orderId?hash(row.orderId):null};
}

export function createHubStore({getAppleConfig,env=process.env,googleAuth,clock=Date.now}={}){
  // Keep only short-lived hashes between verification and the caller's
  // post-claim consume. A retry on another worker starts with a fresh verify.
  const pending=new Map();
  let auth=googleAuth;
  async function playRequest(path,method='GET',base=PLAY){
    try{
      if(!auth){
        const credentials=JSON.parse(env.KORLIX_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON||'null');
        if(credentials?.type!=='service_account'||!credentials.client_email||!credentials.private_key)throw Error();
        const {GoogleAuth}=await import('google-auth-library');
        auth=new GoogleAuth({credentials,scopes:['https://www.googleapis.com/auth/androidpublisher']});
      }
      const response=await auth.request({url:base+path,method,timeout:20000,retry:false,maxRedirects:0});
      if(!response||(response.status!=null&&![200,204].includes(response.status)))throw Error();
      return response.data;
    }catch{
      // Exceptions from the HTTP client can contain the URL and bearer token.
      unavailable();
    }
  }
  const readPlay=token=>playRequest('productsv2/tokens/'+encodeURIComponent(token));

  async function readNet(item){
    if(!opaque(item.orderId,1,256)||!/^GPA\.[a-zA-Z0-9._-]+$/.test(item.orderId))reject();
    const base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+HUB+'/orders/';
    return assessOrder(await playRequest(encodeURIComponent(item.orderId),'GET',base),item);
  }
  async function verify({userId,source,product,token}={}){
    input(source,product,token);
    if(!uuid(userId))reject(400);
    const owner=userId.toLowerCase();
    if(source==='apple'){
      let decoded;
      try{
        if((env.KORLIX_APPLE_BUNDLE_ID||HUB).trim()!==HUB)throw Error();
        const config=await getAppleConfig();
        if(!config?.productionConfigured||!config.productionClient||!config.productionVerifier)throw Error();
        const result=await config.productionClient.getTransactionInfo(token);
        if(typeof result?.signedTransactionInfo!=='string'||!result.signedTransactionInfo)throw Error();
        decoded=await config.productionVerifier.verifyAndDecodeTransaction(result.signedTransactionInfo);
      }catch{unavailable();}
      const facts=appleFacts(decoded,owner,product,token);
      if(env.KORLIX_GAS2_MARGIN_PILOT==='true'&&decoded.currency==='USD'&&
          Number.isSafeInteger(decoded.price)&&decoded.price>=0&&decoded.price<=100000000){
        facts.basis={grossMicros:decoded.price*1000};
      }
      return facts;
    }
    // Exactly the account binding used by backend/google_play/core.mjs.
    const account=hash('korlix:google-play:'+owner);
    const offer=await readPlay(token);
    const facts=playFacts(offer,account,product);
    const receiptHash=hash(token);
    if(env.KORLIX_GAS2_MARGIN_PILOT==='true'&&offer.orderId){
      const orderId=offer.orderId;
      try{facts.basis=await readNet({product,receiptHash,orderId});}
      catch(err){if(err.code!=='store_unavailable')throw err;}
      facts.orderId=orderId;
    }
    pending.delete(receiptHash);
    if(!facts.consumed){
      if(pending.size>=1024)pending.delete(pending.keys().next().value);
      pending.set(receiptHash,{account,product,orderHash:facts.orderHash,expires:clock()+300000});
    }
    return {receiptHash,...facts};
  }

  // Call only after recording the durable entitlement claim. StoreKit completion is
  // handled by the signed-in device. Never POST for a consumed Google token.
  async function consume({source,product,token}={}){
    input(source,product,token);
    if(source==='apple')return;
    const receiptHash=hash(token);
    const prior=pending.get(receiptHash);
    // Consumption requires a fresh local verification even when two workers race.
    if(!prior||prior.expires<=clock())reject(503);
    if(prior.product!==product)reject();
    pending.delete(receiptHash);
    const latest=playFacts(await readPlay(token),prior.account,product);
    if(latest.orderHash!==prior.orderHash)reject();
    if(latest.consumed)return;
    await playRequest('products/'+encodeURIComponent(product)+'/tokens/'+encodeURIComponent(token)+':consume','POST');
  }

  // Probe only our allowlisted catalog. A receipt is verified independently,
  // including for buyers who purchased at a previous or localized store price.
  async function checkOffer(product,cents){
    if(!validId(product)||!Number.isSafeInteger(cents)||cents<=0)return 'invalid';
    const base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+HUB+'/oneTimeProducts/';
    try{
      const item=await playRequest(encodeURIComponent(product),'GET',base);
      if(item?.productId!==product||item.packageName!==HUB)return 'wrong_product';
      const options=item.purchaseOptions?.filter(i=>i.state==='ACTIVE'&&i.buyOption);
      if(!options?.length)return 'inactive';
      const matches=options.some(i=>i.regionalPricingAndAvailabilityConfigs?.some(c=>{
        const money=c.price;
        if(c.regionCode!=='US'||c.availability!=='AVAILABLE'||money?.currencyCode!=='USD')return false;
        const total=Number(money.units||0)*1000000000+Number(money.nanos||0);
        return Number.isSafeInteger(total)&&total===cents*10000000;
      }));
      return matches?'matched':'check_price';
    }catch{return 'unavailable';}
  }
  return {verify,consume,checkOffer,readNet};
}
