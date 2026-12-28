import Browserbase from '@browserbasehq/sdk';
import {Stagehand} from '@browserbasehq/stagehand';
import {setTimeout as wait} from 'node:timers/promises';
import {readSample} from './sample.mjs';

const uuid=x=>typeof x==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x);
const requireOK=v=>{if(!v)throw Error('Private browser unavailable')};
const keyOK=x=>typeof x==='string' && /^[!-~]{12,512}$/.test(x);
async function rpc(db,name,args){
  const {data,error}=await db.rpc(name,args);
  requireOK(!error);return data;
}
function connect(apiKey){
  requireOK(keyOK(apiKey));
  return new Browserbase({apiKey,baseURL:'https://api.browserbase.com',maxRetries:0,timeout:18000});
}
// Run only after verifying the free subscription in the provider dashboard.
// Cross-check project, free-tier limits and remaining time before each launch.
export async function verifyProject(apiKey,expected){
  try{
    const api=connect(apiKey);
    const projects=await api.projects.list();
    requireOK(Array.isArray(projects)&&projects.length===1);
    const [{id,concurrency}]=projects;
    requireOK(uuid(id)&&(!expected||id===expected)&&Number.isInteger(concurrency)&&concurrency>0&&concurrency<=3);
    const {browserMinutes,proxyBytes}=await api.projects.usage(id);
    requireOK(Number.isFinite(browserMinutes)&&browserMinutes>=0&&browserMinutes<=57&&Number.isFinite(proxyBytes)&&proxyBytes===0);
    return {id,browserMinutes};
  }catch{throw Error('Verify project and remaining free time')}
}
async function load({db,user}){
  requireOK(uuid(user?.id)&&!user.is_anonymous);
  const config=await rpc(db,'korlix_browser_config_v1',{p_owner:user.id});
  requireOK(config?.ready===true && config.plan==='free' && uuid(config.project) && keyOK(config.apiKey));
  await verifyProject(config.apiKey,config.project);
  return config;
}
export async function checkBrowser(input){
  try{await load(input);return true}catch{return false}
}
async function confirmClosed(api,session){
  let last;
  for(let i=0;i<9;i++){
    if(i)await wait(1000);
    last=await api.sessions.retrieve(session.id);
    requireOK(last.id===session.id && last.projectId===session.projectId);
    if(last.status==='COMPLETED')return last;
    if(i===0&&last.status==='RUNNING'){
      try{await api.sessions.update(session.id,{projectId:session.projectId,status:'REQUEST_RELEASE'})}catch{}
    }
  }
  throw Error('Browser closure unconfirmed');
}
// No browser credential, arbitrary URL, form, agent tool, or session handle is
// exposed to a web client. The database locks the operation before creation.
export async function inspectApprovedSample({db,user}){
  let status='configuration';
  try{
    const cfg=await load({db,user});
    const api=connect(cfg.apiKey);
    status='reservation';
    const sample=await rpc(db,'korlix_browser_trial_v1',{p_owner:user.id,p_step:'reserve'});
    requireOK(sample && typeof sample==='object');
    status='launch';
    const session=await api.sessions.create({projectId:cfg.project,api_timeout:90,keepAlive:false,proxies:false,
      browserSettings:{recordSession:false,logSession:false,solveCaptchas:false,ignoreCertificateErrors:false}});
    let stage,found,closed;
    try{
      status='connection';
      const dest=new URL(session.connectUrl);
      requireOK(uuid(session.id)&&session.projectId===cfg.project&&!session.keepAlive&&
        dest.protocol==='wss:'&&dest.hostname.endsWith('.browserbase.com')&&!dest.username&&!dest.password);
      // Use the local Stagehand controller over the new Browserbase session.
      // No remote model, provider-managed agent or additional model request.
      stage=new Stagehand({env:'LOCAL',localBrowserLaunchOptions:{cdpUrl:session.connectUrl},
        disableAPI:true,verbose:0,logger:()=>{}});
      await stage.init();
      status='reading';
      const pages=stage.context.pages();
      requireOK(pages.length===1);
      found=await readSample(pages[0],sample);
      status='closure';
    }finally{
      try{await stage?.close()}finally{closed=await confirmClosed(api,session)}
    }
    requireOK(closed?.status==='COMPLETED' && closed.proxyBytes===0);
    const duration=Date.parse(closed.endedAt||closed.updatedAt)-Date.parse(closed.startedAt);
    requireOK(Number.isFinite(duration)&&duration>=0&&duration<=100000);
    const receipt={...found,closed:true,browserSeconds:Math.ceil(duration/1000)};
    status='receipt';
    requireOK(await rpc(db,'korlix_browser_finish_v1',{p_owner:user.id,p_result:receipt})===true);
    return receipt;
  }catch{throw Error('Private browser stopped at '+status)}
}
