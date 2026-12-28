import {withOwnerStop} from './owner-stop.mjs';
import {connect} from './access.mjs';
import {coordinate} from './coordinator.mjs';
import {createProvider} from './provider.mjs';
import {openOwnerMemory} from '/app/chat_memory/owner.mjs';
import {runPrivateReview} from '/opt/temporal_pilot/pilot.mjs';
import * as tools from './tools.mjs';
import OpenAI from 'openai';
import {refreshAvailability} from './availability.mjs';

async function main(){
 const {database,rpc}=connect();
 // Never claim until the owner binding and both runtime dependencies exist.
 const api=openOwnerMemory(database);
 if(!process.env.OPENAI_API_KEY?.trim()||!await api.resume())throw Error();
 const job=await rpc('claim');
 if(!job)return;
 const gate=(op,data=null)=>rpc(op,job.lease,data);
 try{
   if(!api.owns({id:job.owner}))throw Error();
   if(job.step===0&&job.plan?.thread){
     const spec=await gate('calendar');
     if(spec){
       const refreshed=await refreshAvailability(spec);
       if(await gate('times',{refreshed})!==true)throw Error();
     }
   }
   const recall=async(role,command)=>api.recall({user:{id:job.owner},enabled:true,command});
   const record=async event=>{
     const detail={...event,job:job.id,pilot:'private-owner-work-v1'};
     const {error}=await database.from('korlix_command_audit_v3').insert({
       owner_id:job.owner,attempt_id:event.attemptId,detail
     }).abortSignal(AbortSignal.timeout(5500));
     if(error)throw Error();
   };
   const provider=(completed,usagePolicy)=>{
     const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY,baseURL:'https://api.openai.com/v1',
      logLevel:'off',maxRetries:0,fetchOptions:{redirect:'error'}});
     return withOwnerStop(createProvider({client,record,completed,usagePolicy,jobId:job.id}),gate);
   };
   return await coordinate({job,gate,recall,tools,provider,workflow:runPrivateReview});
 }catch{
   await gate('hold',{code:'config'}).catch(()=>{});
   throw Error();
 }
}
main().then(()=>process.exit(0),()=>process.exit(1));
