import {createRequire} from 'node:module';

export function connect(){
 const {SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:key,RENDER_GIT_COMMIT:build}=process.env;
 if(!url||!key||!build||!/^[a-f0-9]{40}$/.test(build)||!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url))throw Error('Configuration unavailable');
 const {createClient}=createRequire('/app/server.js')('@supabase/supabase-js');
 const database=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 async function rpc(op,lease=null,data=null){
   const {data:result,error}=await database.rpc('korlix_rici_worker_v1',
     {p_op:op,p_build:build,p_lease:lease,p_data:data}).abortSignal(AbortSignal.timeout(11000));
   if(error)throw Error('Private worker unavailable');
   return result;
 }
 return {database,rpc};
}
