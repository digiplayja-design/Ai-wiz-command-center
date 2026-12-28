// Owner-only review and practice. The manual integration check reads metadata only.
import {checkComposio} from './composio.mjs';
import {createHash} from 'node:crypto';
import {move,settle,RuleError} from './core.mjs';
import {simulate} from './practice.mjs';

const endpoint='/api/command-center';
const uiDigest='5eb9da2e77905e6a20eb6e857033e5df6b9a4a116d182dbe8bf30535ef1e4381';
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const conflict='Refresh to review the latest queue before changing it.';
const unavailable='The private workspace is unavailable.';

export function registerCommandCenter(app,{requireUser,database}={}){
  if(!database||typeof requireUser!=='function')return;
  const verified=async id=>{
    const r=await database.from('korlix_command_operator_v4').select('owner_id')
      .eq('enabled',true).eq('owner_id',id).maybeSingle();
    if(r.error)throw Error(unavailable);
    return r.data?.owner_id===id;
  };
  const ownerRoute=fn=>async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});
    let user;
    try{
      user=await requireUser(req);
    }catch(e){
      return res.status([401,403].includes(e?.statusCode)?e.statusCode:503)
        .json({error:'Unable to verify sign-in.'});
    }
    if(!uuid.test(user?.id))return res.status(401).json({error:'Sign in required.'});
    try{
      if(!await verified(user.id))return res.status(403).json({error:'Access unavailable.'});
      return await fn(req,res,user.id);
    }catch(e){
      if(e instanceof RuleError)return res.status(400).json({error:e.message});
      return res.status(503).json({error:unavailable});
    }
  };
  const queue='korlix_command_center_v3';
  const read=async id=>{
    const {data,error}=await database.from(queue).select('revision,payload').eq('owner_id',id).single();
    if(error||!data?.payload||data.revision!==data.payload.rev)throw Error(unavailable);
    return data.payload;
  };
  const show=(res,state)=>res.json({state,cap:0,now:Date.now()});
  app.get(endpoint+'/access',ownerRoute((_req,res)=>res.json({enabled:true})));
  app.get(endpoint+'/integrations/composio',ownerRoute(async(req,res)=>{
    // The request cannot supply a destination, tool, credentials or mailbox.
    if(Object.keys(req.query||{}).length || req.headers['transfer-encoding'] ||
       Number(req.headers['content-length']||0)!==0)
      return res.status(400).json({error:'No inputs accepted.'});
    return res.json(await checkComposio());
  }));
  app.get(endpoint+'/ui',ownerRoute(async(_req,res,id)=>{
    const {data,error}=await database.from('korlix_command_install_v4').select('ui_html')
      .eq('owner_id',id).eq('enabled',true).single();
    const html=data?.ui_html;
    if(error||!html||createHash('sha256').update(html).digest('hex')!==uiDigest)
      throw Error(unavailable);
    res.type('html').send(html);
  }));
  app.get(endpoint,ownerRoute(async(_req,res,id)=>show(res,await read(id))));
  app.post(endpoint,ownerRoute(async(req,res,id)=>{
    if(!req.is('application/json')||Buffer.byteLength(JSON.stringify(req.body??{}))>16384)
      return res.status(400).json({error:'Invalid command.'});
    const {action,revision}=req.body||{};
    const current=await read(id);
    if(!Number.isSafeInteger(revision)||revision!==current.rev)
      return res.status(409).json({error:conflict});
    // Preserve flagged pilot evidence. It can be closed or archived, never accepted or rerun.
    if(current.tasks.some(t=>t.mode==='live'&&t.id===action?.id)&&
       !['cancel','archive','pause'].includes(action?.type))
      return res.status(400).json({error:'Paid runs are closed. Use a practice task.'});
    const {state,job}=move(current,action,0);
    if(job&&job.mode!=='practice')throw Error(unavailable);
    // A practice run is entirely local and commits as one compare-and-swap.
    const next=job?settle(state,job.attemptId,simulate(job)):state;
    if(!await verified(id))return res.status(403).json({error:'Access unavailable.'});
    const r=await database.from(queue).update({revision:next.rev,payload:next})
      .eq('owner_id',id).eq('revision',revision).select('revision').maybeSingle();
    if(r.error)throw Error(unavailable);
    if(r.data?.revision!==next.rev)return res.status(409).json({error:conflict});
    return show(res,next);
  }));
}
