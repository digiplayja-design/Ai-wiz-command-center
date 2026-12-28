// Daytona v2 private pilot. The caller verifies owner identity, nonrenewing
// credits and spending headroom, and atomically reserves each authorized run.
// Only fixed server-side code may supply callbacks. No model gets a tool.
import {setTimeout as delay} from 'node:timers/promises';

const api='https://api.daytona.com';
const lifecycle={timeout_seconds:120,on_timeout:'stop',idle_expiry_seconds:60,on_idle_timeout:'stop',wake_on_request:false};
const max={cores_max:1,memory_max_mib:2048,disk_max_mib:3072};
const validId=s=>typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/.test(s);
const validJob=s=>typeof s==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
class Hold extends Error{
  constructor(stage){super('Desktop held: '+stage)}
}
function requireOK(ok,stage){if(!ok)throw new Hold(stage)}
function safe(e,stage){return e instanceof Hold?e:new Hold(stage)}
function requestFor(base,key){
  requireOK(typeof key==='string'&&/^[!-~]{12,8192}$/.test(key),'credential');
  return async function request(stage,path,method='GET',body,ms=10000){
    requireOK(ms>0,'time budget');
    try{
      const r=await fetch(base+path,{method,signal:AbortSignal.timeout(ms),redirect:'error',cache:'no-store',
        headers:{authorization:'Bearer '+key,accept:'application/json',
          ...(body===undefined?{}:{'content-type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      if(!r.ok){
        await r.body?.cancel().catch(()=>{});
        throw new Hold(stage+' HTTP '+r.status);
      }
      const raw=await r.text();
      return raw.trim()?JSON.parse(raw):null;
    }catch(e){throw safe(e,stage)}
  };
}
function validate(row,id,job,name){
  requireOK(row?.id===id&&typeof name==='string'&&!!name&&row.name===name&&validJob(job)&&row.labels?.job===job,'identity');
  requireOK(row.persistent===true&&(!row.class||row.class==='linux')&&!row.gpu_count&&
    Object.entries(max).every(([k,v])=>row[k]===v)&&
    row.cpu<=1&&row.memory_mib<=2048&&row.disk_mib<=3072,'resource limits');
  requireOK(row.desktop==null||row.desktop.environment==='xfce','desktop configuration');
  requireOK(Array.isArray(row.port_map)&&!row.port_map.length,'ports');
  requireOK(typeof row.toolbox_proxy_url==='string'&&
    /^https:\/\/(?:(?:[a-z0-9-]+\.)+daytona\.(?:com|io)|proxy\.iad-2\.us-east\.daytona\.app)\/toolbox\/?$/.test(row.toolbox_proxy_url),'proxy');
  requireOK(Object.entries(lifecycle).every(([k,v])=>row.lifecycle_policy?.[k]===v),'stop policy');
}
function denied(rules){
  return rules?.block_all===true&&!rules.outbound_proxy&&
    ['allow_cidrs','allow_domains','passthrough_domains'].every(k=>rules[k]==null||Array.isArray(rules[k])&&!rules[k].length);
}
async function preflight(request,id,name){
  requireOK(validId(id),'binding');
  const key=await request('key','/api-keys/current');
  const p=key?.project_permissions;
  requireOK(Array.isArray(p)&&p.includes('write:sandboxes')&&p.every(s=>['read:sandboxes','write:sandboxes'].includes(s)),'key scope');
  const path='/sandboxes/'+id;
  const row=await request('owner computer',path);
  const job=row?.labels?.job;
  validate(row,id,job,name);
  requireOK(row.status==='stopped'&&!row.start_pending,'already active');
  const policy=await request('network',path+'/network-policy');
  requireOK(denied(policy?.desired),'egress policy');
  return job;
}
export async function preflightV2({apiKey,sandboxId,name}){
  await preflight(requestFor(api,apiKey),sandboxId,name);
  return {ready:true};
}

const allowedGets=['display/windows'];
const allowedPosts=['start','stop','keyboard/key'];
async function withTools(request,row,callback,stage,deadline){
  const path='/sandboxes/'+row.id;
  const remaining=()=>deadline-Date.now();
  // A fresh boot applies a fresh policy revision. Never use an open,
  // partially applied or stale policy.
  let verified=false;
  for(let i=0;i<18;i++){
    const net=await request('network',path+'/network-policy','GET',undefined,Math.min(8000,remaining()));
    requireOK(denied(net?.desired),'egress policy');
    if(!net.error&&(!net.status||net.status==='applied')&&denied(net.applied)&&Number.isInteger(net.applied_revision)&&net.applied_revision===net.desired_revision){
      verified=true;
      break;
    }
    await delay(450);
  }
  requireOK(verified,'egress unconfirmed');
  const url=row.toolbox_proxy_url;
  // The project key is only sent to api.daytona.com, never to a VM or proxy.
  const ops=['toolbox:exec','desktop'];
  const token=await request('sandbox token',path+'/access-token','POST',
    {operations:ops,ports:[],ttl_seconds:120},Math.min(10000,remaining()));
  requireOK(token?.token_type==='Bearer'&&Array.isArray(token.ports)&&!token.ports.length&&
    Array.isArray(token.operations)&&token.operations.length===2&&ops.every(op=>token.operations.includes(op)),'token scope');
  const tool=requestFor(url.replace(/\/$/,'')+'/'+row.id,token.access_token);
  let live=true;
  const toolTime=ms=>{
    requireOK(live&&remaining()>0,'expired');
    return Math.min(ms,remaining());
  };
  async function execute(shellCommand,{timeout=10,background=false}={}){
    requireOK(typeof shellCommand==='string'&&shellCommand.length>0&&shellCommand.length<=65536&&
      Number.isInteger(timeout)&&timeout>0&&timeout<=45&&typeof background==='boolean','command');
    const timeoutMs=timeout*1000;
    const query=background?'':'?waitMs='+timeoutMs+'&logs=text';
    const p=await tool('process','/processes'+query,'POST',{kind:'exec',shellCommand,timeoutMs},
      toolTime(background?10000:timeoutMs+3000));
    if(background){
      requireOK(['provisioning','starting','running'].includes(p?.state),'editor launch');
      return '';
    }
    requireOK(p?.state==='terminal'&&p.exitCode===0&&!p.signal,'process exit');
    const logs=p.logs;
    requireOK(!p.truncatedHead&&Array.isArray(logs?.frames)&&!logs.truncatedHead&&logs.eof!==false,'process logs');
    const out=logs.frames.filter(f=>f.channel==='stdout');
    requireOK(out.every(f=>typeof f.data==='string'),'process output');
    return out.map(f=>f.data).join('');
  }
  async function desktop(endpoint,body){
    requireOK((body===undefined?allowedGets:allowedPosts).includes(endpoint),'desktop path');
    return tool('desktop','/computeruse/'+endpoint,body===undefined?'GET':'POST',body,toolTime(16000));
  }
  let timer;
  try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Hold('time budget')),toolTime(96000))});
    return await Promise.race([callback({execute,desktop}),timeout]);
  }catch(e){
    if(['Desktop held: window focus','Desktop held: file mismatch','Desktop held: form occupied'].includes(e?.message))throw new Hold(e.message.slice(14));
    throw safe(e,stage)
  }
  finally{live=false;clearTimeout(timer)}
}

// Exactly one start on the already-bound machine. The reserve function must
// atomically bind this step to the current job and reject every second claim.
// The provider stop timer remains effective even if the worker itself exits.
export async function resumeV2({apiKey,sandboxId:id,name,reserve,work}){
  requireOK(validId(id)&&typeof reserve==='function'&&typeof work==='function','configuration');
  const request=requestFor(api,apiKey);
  const job=await preflight(request,id,name);
  requireOK(await Promise.resolve().then(()=>reserve()).catch(()=>false)===true,'reservation');
  const started=Date.now(),path='/sandboxes/'+id;
  async function wait(status,ms){
    const row=await request('wait '+status,path+'?wait_exact='+status+'&timeout_ms='+ms,'GET',undefined,ms+4000);
    requireOK(row?.id===id&&row.status===status,'wait '+status);
    return row;
  }
  let result;
  try{
    await request('start',path+'/start','POST',{queue_timeout_seconds:30});
    const row=await wait('running',47000);
    validate(row,id,job,name);
    result=await withTools(request,row,work,'desktop task',started+99000);
  }finally{
    // Reconcile even when the control-plane request returned ambiguously.
    try{
      await request('stop',path+'/stop','POST').catch(()=>{});
      const stopped=await wait('stopped',30000);
      requireOK(!stopped.start_pending,'stop pending');
    }catch{throw new Hold('stop unconfirmed')}
  }
  return {...result,elapsedSeconds:Math.ceil((Date.now()-started)/1000),
    networkBlockReported:true,stopped:true,persistent:true};
}
