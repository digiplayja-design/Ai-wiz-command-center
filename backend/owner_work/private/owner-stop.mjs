// A failed check revokes this invocation. Never retry the model or bypass provider cleanup.
const steps=new Map([['rici',2],['daniel',3],['sales',4],['operations',5],['nova',6]]);
function held(){return new Error('Private review authorization lost')}
export function withOwnerStop(generate,gate){
 const used=new Set();
 let active=false,halted=false;
 return async request=>{
  const role=request?.role,step=steps.get(role);
  if(!step||used.has(role)||active||halted||request.signal!==undefined)throw held();
  used.add(role);active=true;
  const cancellation=new AbortController();
  let timer,pending,closed=false;
  function revoke(){halted=true;cancellation.abort(held())}
  async function check(){
   let limit;
   try{
    const timeout=new Promise((_,reject)=>{limit=setTimeout(()=>reject(held()),2500)});
    const position=await Promise.race([gate('check'),timeout]);
    if(position!==step)throw held();
   }catch{revoke()}finally{clearTimeout(limit)}
  }
  function schedule(){
   timer=setTimeout(()=>{
    if(closed)return;
    pending=check().then(()=>{if(!closed&&!halted)schedule()});
   },1000);
  }
  try{
   await check();
   if(halted)throw held();
   schedule();
   // Do not race the provider against a timer. Cancellation must finish its
   // own session cleanup or report that cleanup could not be confirmed.
   const answer=await generate({...request,signal:cancellation.signal});
   closed=true;clearTimeout(timer);
   await pending;
   if(!halted)await check();
   if(halted)throw held();
   return answer;
  }catch(e){
   revoke();throw e;
  }finally{
   closed=true;clearTimeout(timer);active=false;
  }
 };
}
