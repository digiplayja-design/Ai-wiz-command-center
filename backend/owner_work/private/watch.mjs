// Co-locate the idle check with the existing backend. Nothing here accepts
// HTTP requests, text, code, environment overrides or job IDs from clients.
import {spawn} from 'node:child_process';
import {isMainThread} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {connect} from './access.mjs';

const runner=fileURLToPath(new URL('./worker.mjs',import.meta.url));
function child(){
 const env={NODE_ENV:'production',RAYON_NUM_THREADS:'1',TOKIO_WORKER_THREADS:'1'};
 for(const name of ['PATH','LANG','PORT','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','OPENAI_API_KEY','RENDER','RENDER_INSTANCE_ID','RENDER_GIT_COMMIT']){
  if(process.env[name])env[name]=process.env[name];
 }
 return new Promise(resolve=>{
   const p=spawn(process.execPath,[runner],{stdio:'ignore',env,timeout:900000});
   p.once('error',()=>resolve(false));
   p.once('close',code=>resolve(code===0));
 });
}
export function observe({open=connect,launch=child,schedule=(f,ms)=>setTimeout(f,ms).unref()}={}){
 let client;
 async function poll(){
  let wait=45000;
  try{
    client??=open();
    if(await client.rpc('scan')===true&&await launch())wait=1500;
  }catch{wait=60000}
  schedule(poll,wait);
 }
 schedule(poll,11000);
}
if(isMainThread&&process.argv[1]==='/app/server.js'&&process.env.RENDER_INSTANCE_ID&&process.env.RENDER_GIT_COMMIT)observe();
