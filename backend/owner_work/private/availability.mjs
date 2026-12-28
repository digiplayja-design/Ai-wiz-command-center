// The app's own read-only scheduling paths refresh free/busy information.
// Booking, invites and calendar writes are never available on this interface.
export async function refreshAvailability(spec,{port=process.env.PORT||'8787',request=globalThis.fetch}={}){
  if(!spec||typeof spec.slug!=='string'||!/^[a-z0-9][a-z0-9-]{5,79}$/.test(spec.slug)
    ||typeof spec.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(spec.date)
    ||typeof port!=='string'||!/^[1-9]\d{0,4}$/.test(port)||Number(port)>65535)return false;
  const path='http://127.0.0.1:'+port+'/api/scheduling/public/'+spec.slug+'/';
  const signal=AbortSignal.timeout(14000);
  const opts={method:'POST',redirect:'error',cache:'no-store',signal};
  const headers={'content-type':'application/json'};
  try{
    const first=await request(path+'context',{...opts,headers,body:'{}'});
    if(!first.ok){await first.body?.cancel();return false}
    const credential=first.headers.get('set-cookie')?.match(/^korlix_sched_browser=[0-9a-f]{64}(?=;|$)/)?.[0];
    const {context_token}=await first.json();
    if(!credential||typeof context_token!=='string'||!/^[0-9a-f]{64}$/.test(context_token))return false;
    const slots=await request(path+'slots',{...opts,headers:{...headers,cookie:credential},
      body:JSON.stringify({date:spec.date,context_token})});
    await slots.body?.cancel();
    // The database independently verifies current coverage before offering times.
    return slots.ok;
  }catch{return false}
}
