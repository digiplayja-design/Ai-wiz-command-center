import {createRequire} from 'node:module';
import {setTimeout as pause} from 'node:timers/promises';

// Retry only the two lease-scoped status reads. Every reservation, save,
// claim, handoff, calendar call, tool and provider operation stays single-use.
export function workerRpc(database,build,wait=pause){
 return async function rpc(op,lease=null,data=null){
   const canRetry=(op==='check'||op==='thread')&&typeof lease==='string'&&data===null;
   const args={p_op:op,p_build:build,p_lease:lease,p_data:data};
   for(let attempt=0;attempt<2;attempt++){
     try{
       const {data:result,error,status}=await database.rpc('korlix_rici_worker_v1',args)
         .abortSignal(AbortSignal.timeout(canRetry?6000:11000));
       if(!error)return result;
       if(![0,502,503,504].includes(status))break;
     }catch(e){
       if(e?.name!=='TimeoutError'&&!['ECONNRESET','ETIMEDOUT','UND_ERR_SOCKET'].includes(e?.code??e?.cause?.code))break;
     }
     if(!canRetry||attempt===1)break;
     await wait(250);
   }
   throw Error('Private worker unavailable');
 };
}

export function connect(){
 const {SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:key,RENDER_GIT_COMMIT:build}=process.env;
 if(!url||!key||!build||!/^[a-f0-9]{40}$/.test(build)||!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url))throw Error('Configuration unavailable');
 const {createClient}=createRequire('/app/server.js')('@supabase/supabase-js');
 const database=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 return {database,rpc:workerRpc(database,build)};
}
