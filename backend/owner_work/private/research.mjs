// Server only. No input from mail, models or the owner selects a destination.
// The only finding that may leave this module is the hosted-page capability.
const guide='https://docs.stripe.com/payments/checkout.md';
const byteLimit=1_000_000;
const requireMatch=value=>{if(!value)throw Error()};
function unavailable(){
  return Object.assign(Error('Checkout verification unavailable'),{code:'SOURCE_OFFLINE'});
}

async function readGuide(fetchImpl,signal){
  let response;
  try{response=await fetchImpl(guide,{
    method:'GET',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
    cache:'no-store',headers:{Accept:'text/markdown, text/plain'},signal
  })}catch{throw unavailable()}
  const reader=response.body?.getReader();
  try{
    if([403,429,502,503,504].includes(response.status))throw unavailable();
    requireMatch(!signal.aborted&&response.status===200&&response.redirected===false&&
      response.url===guide&&reader&&!response.headers.has('content-range'));
    const mime=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    requireMatch(['text/plain','text/markdown','text/x-markdown'].includes(mime));
    const length=response.headers.get('content-length');
    if(length!==null)requireMatch(/^[0-9]{1,7}$/.test(length)&&Number(length)<=byteLimit);

    // Count decoded bytes too. Content-Length can be absent or refer to compressed data.
    const decode=new TextDecoder('utf-8',{fatal:true});
    let bytes=0,body='';
    while(true){
      const {done,value}=await reader.read();
      requireMatch(!signal.aborted);
      if(done)break;
      requireMatch(value instanceof Uint8Array&&value.byteLength>0);
      bytes+=value.byteLength;
      requireMatch(bytes<=byteLimit);
      body+=decode.decode(value,{stream:true});
    }
    body+=decode.decode();
    requireMatch(bytes>200&&!body.includes('\0'));
    const text=body.replace(/\s+/g,' ');
    requireMatch(/\bStripe Checkout\b/i.test(text));
    // Require an affirmative capability in a single sentence. No URLs, text,
    // pricing, or instructions from the page are forwarded or executed.
    const finding=/\b(?:redirect(?:ed)? (?:customers )?to (?:a |the )?Stripe[- ]hosted (?:checkout |payment )?page|Stripe[- ]hosted (?:checkout |payment )page)\b/i;
    requireMatch(text.split(/[.!?]/).some(sentence=>finding.test(sentence)&&
      !/\b(?:no|not|never|unsupported|unavailable|disabled|cannot|discontinued|deprecated|removed|without)\b|n['’]t\b/i.test(sentence)));
    return {source:'checkout',hosted:true};
  }finally{
    if(reader){
      void reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
  }
}

export async function verifyResearch({fetchImpl=globalThis.fetch}={}){
  const controller=new AbortController();
  let timer;
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(Error())},12_000);
  });
  try{
    return await Promise.race([readGuide(fetchImpl,controller.signal),deadline]);
  }catch(error){
    // Fetch errors and response text may contain arbitrary remote data.
    if(error?.code==='SOURCE_OFFLINE'||controller.signal.aborted)throw unavailable();
    throw Error('Checkout verification unavailable');
  }finally{
    clearTimeout(timer);
    controller.abort();
  }
}
