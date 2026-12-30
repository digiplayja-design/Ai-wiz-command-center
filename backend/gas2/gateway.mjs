import {createHash,randomUUID} from 'node:crypto';
import {classify,completion,callback,unwrap} from './routes/index.mjs';
import {catalog,stop,ONE,tariff,okInt} from './core/catalog.mjs';
import {atomic,dbStore} from './core/store.mjs';
import {ledger} from './core/ledger.mjs';
import {consultInput} from './core/conference.mjs';
import {monitor} from './core/company.mjs';
import {overview,wallet} from './core/reports.mjs';

const origins=new Set(['https://www.korlixdeveloper.com','https://korlixdeveloper.com','https://korlixdeveloper-website.onrender.com']);
const id=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const keyHeader='x-korlix-gas-key', approvalHeader='x-korlix-gas-approval';
const safeParse=s=>s?JSON.parse(s):{};
const statusLabels={
  approval_required:'Review the AI GAS estimate and approve this request.',
  insufficient_gas:'There is not enough eligible AI GAS for this request.',
  duplicate:'This request is already recorded. Check your activity before trying again.',
  personal_limit:'Your AI GAS spending limit has been reached.',
  limit:'This request exceeds a usage limit.',
  margin:'This request is unavailable at the current price.',
  outage:'A required provider is temporarily unavailable.',
  suspended:'This agent is temporarily suspended.',
  agent_limit:'This request would exceed the agent spending guard.',
  paused:'This feature is paused.',
  quote_changed:'The estimate changed. Review a fresh estimate.',
  quote_expired:'This estimate expired. Ask for a new estimate.',
  settings_changed:'These settings changed. Refresh before editing.',
};
function fail(res,e) {
  if(res.headersSent||res.destroyed)return;
  const code=e?.statusCode;
  const key=Object.hasOwn(statusLabels,e?.code)?e.code:'unavailable';
  return res.status([400,401,402,403,404,409,423,428,429].includes(code)?code:503).json({
    error:statusLabels[key]||'AI GAS could not verify this request.',
    gas:key,...(code===402&&e.quote?{quote:e.quote}:{}),
  });
}
function fingerprint(req) {
  const hash=createHash('sha256');
  const visit=(v,level=0)=>{
    if(level>50)stop('invalid_request',400);
    if(Buffer.isBuffer(v)) {hash.update('buf:'+v.length+':').update(v);return;}
    if(v&&typeof v==='object') {
      hash.update(Array.isArray(v)?'[':'{');
      for(const k of Object.keys(v).sort()){hash.update(JSON.stringify(k)+':');visit(v[k],level+1);}
      hash.update(Array.isArray(v)?']':'}');
    }else hash.update(JSON.stringify(v)??'null');
    hash.update(',');
  };
  const files=req.files||(req.file?[req.file]:[]);
  if(!Array.isArray(files))stop('invalid_upload',400);
  visit([req.method,req.path,req.query||{},req.body||{},files.map(f=>{
    if(!Buffer.isBuffer(f.buffer))stop('invalid_upload',400);
    return [f.fieldname,f.originalname,f.mimetype,f.buffer];
  })]);
  return hash.digest('hex');
}
const device=req=>String(req?.headers?.['x-korlix-device-id']||'').slice(0,200);
const ignored=()=>{};
const authApi='/api/gas2/';
export function registerGas2(app,{database,requireUser,profile,developer,env=process.env,
  store:override,clock=Date.now,signingKey,modelVisible=()=>false,memberConference,beforeWallet,recordProviderRef,checkOwner,financeSummary}) {
  // This is a server-side deployment boundary. Request headers, browser
  // origins, user tiers and body fields cannot enable or disable it.
  const selection=env.KORLIX_GAS2_COMPAT_MODE||'';
  if(selection!==''&&selection!=='live_v2_only')throw Error('Invalid GAS compatibility mode');
  const liveV2Only=selection==='live_v2_only';
  const state=env.KORLIX_GAS2_MODE||'off';
  if(!['off','shadow','enforce'].includes(state))throw Error('Invalid GAS mode');
  const mode=()=>state;
  const mobile='http://127.0.0.1:46127';
  const ownerOrigin=value=>origins.has(value)||(env.KORLIX_GAS2_MOBILE_OWNER_ORIGIN===mobile&&value===mobile);
  const workspace=req=>req.get('Origin')===mobile||req.get('X-Korlix-Owner-Workspace')==='1';
  const authorizedWorkspace=async(req,user)=>ownerOrigin(req.get('Origin'))&&id.test(user.id)&&
    await checkOwner?.(user.id)===true;
  const live=state==='enforce';
  const store=override||dbStore(database,state==='shadow'?'shadow':'enforce');
  const config=safeParse(env.KORLIX_GAS2_CONFIG);
  const cards=config.cards||{};
  const marginPilot=liveV2Only&&live&&env.KORLIX_GAS2_MARGIN_PILOT==='true';
  const book=state==='off'?null:ledger({store,secret:env.KORLIX_GAS2_KEY||signingKey,
    now:clock,developer,cards,marginPilot,defaultUser:config.defaultUser});
  const grantFor=async (user,initialize=true)=>{
    const p=await profile(user);
    if(!p || p.id!==user.id || p.is_disabled)stop('access',403);
    const amount=config.plans?.[p.tier]??0;
    if(!okInt(amount,1000000))stop('unpriced',503);
    if(live&&initialize){
      const starter=['free','basic'].includes(p.tier)?(config.starterCredits??0):0;
      await book.activate(user,amount*ONE,starter);
    }
    return amount*ONE;
  };
  async function observe(user,spec) {
    // No wallet, hold, provider interception or customer cost during observation.
    try {
      const u=book.who(user);
      let ceiling=null;
      try {ceiling=tariff(spec,cards).total;}catch{}
      await atomic(store,['policy'],tx=>tx.event({type:'observation',feature:spec.feature,
        units:spec.units,user:u,agent:spec.agent||null,ceiling,id:randomUUID(),time:new Date(clock()).toISOString()}));
    }catch{} 
  }
  function endpoint(action,owner,fn) {
    app.post(authApi+action,async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{
        if(!book||!req.is('application/json'))stop('disabled',403);
        const user=await requireUser(req);
        if(!user?.id)stop('unauthorized',401);
        if(!owner&&workspace(req)&&!await authorizedWorkspace(req,user))stop('access',403);
        if(owner && (!id.test(user.id)||!ownerOrigin(req.get('Origin'))||
           (checkOwner?await checkOwner(user.id)!==true:
             !id.test(env.KORLIX_GAS2_OWNER_ID||'')||env.KORLIX_GAS2_OWNER_ID!==user.id)))stop('access',403);
        await grantFor(user,false);
        const data=await fn(user,req.body||{});
        return res.json(data);
      }catch(e){return fail(res,e);}
    });
  }
  const report=async()=>{
    const data=await overview(store,state,clock(),marginPilot);
    if(marginPilot&&financeSummary){
      try{data.company.finance=await financeSummary();}
      catch{data.company.finance={state:'unavailable'};}
    }
    return data;
  };
  endpoint('overview',true,report);
  endpoint('monitor',true,()=>monitor(store,state,clock()));
  endpoint('company',true,async(user,data)=>{
    if(marginPilot&&Object.hasOwn(data,'override')){
      if(!data.override||Object.keys(data).sort().join(',')!=='override,version')stop('invalid_company',400);
      await book.overrideMargin({...data.override,version:data.version},user);
    }else await book.configureCompany(data,user);
    return report();
  });
  endpoint('policy',true,async(user,data)=>{
    await book.configure(data,user);
    return report();
  });
  const summary=async user=>({mode:state,...await wallet(store,book.who(user),await grantFor(user),clock())});
  endpoint('wallet',false,async user=>{
    // No client fields are passed to the trusted financial import adapter.
    const linked=live&&beforeWallet?await beforeWallet(user):null;
    const data=await summary(user);
    if(okInt(linked?.linkedVoiceSeconds))data.linkedVoiceSeconds=linked.linkedVoiceSeconds;
    return data;
  });
  endpoint('limits',false,async(user,data)=>{if(!live)stop('disabled',403);await book.personal(user,data);return summary(user);});
  // This route is registered before general generation middleware. Its
  // own reservation is mandatory and it never enters chat, history or tools.
  app.post('/api/live-convo/v2/consult',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      if(!live||env.KORLIX_LIVE40_MEMBERS_ENABLED!=='true'||!memberConference)stop('disabled',403);
      if(!req.is('application/json')||Object.keys(req.query||{}).length)stop('invalid_request',400);
      const user=await requireUser(req);
      if(!id.test(user?.id||''))stop('unauthorized',401);
      if(memberConference.allowed(req,user,env)!==true)stop('access',403);
      if(workspace(req)&&!await authorizedWorkspace(req,user))stop('access',403);
      const {agent,request}=consultInput(req.body);
      const model=memberConference.model;
      if(!model||!modelVisible(model)||!memberConference.ready()||
          !cards.conference?.providers?.openai)stop('unavailable',503);
      const planGrant=await grantFor(user);
      if(req.aborted||res.destroyed)return;
      const hold=await book.reserve({feature:'conference',units:1,agent,user,planGrant,
        member:true,confirm:true,approval:req.headers?.[approvalHeader],key:randomUUID(),
        fingerprint:book.digest('live-member-consult',model,agent,request),device:device(req)});
      const settle=(outcome,details={})=>book.finish({id:hold.id,user,outcome,...details})
        .catch(()=>book.flag(book.who(user),'unknown',hold.id)).catch(ignored);
      if(req.aborted||res.destroyed){
        await settle('cancelled',{costs:{openai:0}});
        return;
      }
      res.set('X-Korlix-Gas-Reference',hold.id);
      let content;
      try{
        const result=await memberConference.reply({...request,model});
        if(result?.status!=='completed'||typeof result.output_text!=='string'||
           !result.output_text.trim()||result.output_text.length>1400)throw Error('No usable reply');
        content=result.output_text.trim();
        if(result.id&&recordProviderRef)await Promise.resolve()
          .then(()=>recordProviderRef(hold.id,'openai',result.id)).catch(ignored);
      }catch{
        // A lost response is not evidence of zero provider usage. Keep the
        // single hold for reconciliation and never dispatch a retry.
        await settle('unknown',{outageProvider:'openai'});
        stop('unavailable',503);
      }
      const settled=await settle('completed');
      if(!settled?.closed)stop('unavailable',503);
      const {usedCredits,includedUsed,purchasedUsed,remaining,creditVersion}=settled;
      if(!res.destroyed)return res.json({content,usage:{usedCredits,includedUsed,purchasedUsed,remaining,creditVersion}});
    }catch(e){return fail(res,e);}
  });
  const booked=new WeakMap();
  function model(req,selected,models) {
    const spec=booked.get(req);
    const option=config.economyProfile;
    if(liveV2Only||!live||!spec||spec.explicit||req.body?.chatProfile!==undefined||
       !['chat','conference','social'].includes(spec.feature)||!['luna','terra','sol'].includes(option)||
       !modelVisible(models[option]))return selected;
    return models[option];
  }
  function watch(req,res,user,spec,hold) {
    let captured=false;
    const done=result=>{
      if(captured)return;
      captured=true;
      // A failed settlement never causes a paid retry. The original held
      // record stays visible until verified by a provider receipt.
      void book.finish({...result,id:hold.id,user}).catch(()=>book.flag(book.who(user),'unknown',hold.id)).catch(ignored);
    };
    const json=res.json;
    res.json=function(body) {
      try {
        const report=completion(spec,req,body,res.statusCode);
        // Count a server-side upstream warning only for a single-provider route.
        // This never converts an uncertain outcome into a refund or a retry.
        if([502,503,504].includes(res.statusCode))report.outageProvider=true;
        done(report);
      }catch{done({outcome:'unknown'});}
      return json.call(this,body);
    };
    const pending=()=>done({outcome:'unknown'});
    res.once('close',pending);
    res.once('finish',pending);
  }
  const observed=new WeakSet();
  function jobStatus(req,res) {
    if(observed.has(req))return;
    observed.add(req);
    const json=res.json;
    res.json=function(body) {
      try{
        const settled=callback(req,body,res.statusCode);
        if(settled?.jobId)void Promise.resolve().then(()=>requireUser(req))
          .then(user=>book.completeJob(user,settled.jobId,settled)).catch(ignored);
      }catch{}
      return json.call(this,body);
    };
  }
  async function middleware(req,res,next) {
    if(liveV2Only||!book||booked.has(req)||!req.path.toLowerCase().startsWith('/api/'))return next();
    try {
      const inner=unwrap(req);
      const spec=classify(inner||req);
      if(!spec) {
        if(live&&(req.method==='GET'||/^\/api\/studio341\/?$/i.test(req.path)))jobStatus(req,res);
        return next();
      }
      const user=await requireUser(req);
      if(res.locals?.ownerStudio && res.locals.ownerStudio.actor!==user.id)stop('access',403);
      if(!live){if(!inner)await observe(user,spec);return next();}
      const headers=req.headers||{};
      const hold=await book.reserve({...spec,user,planGrant:await grantFor(user),
        preflight:!!inner,member:spec.feature==='conference',confirm:spec.feature!=='chat',
        fingerprint:fingerprint(inner||req),device:device(req),approval:headers[approvalHeader],
        key:headers[keyHeader]||randomUUID()});
      if(inner)return next();
      booked.set(req,spec);
      if(res.destroyed){
        await book.finish({id:hold.id,user,outcome:'cancelled',
          costs:Object.fromEntries(Object.keys(cards[spec.feature].providers).map(k=>[k,0]))});
        return;
      }
      res.set('X-Korlix-Gas-Reference',hold.id);
      watch(req,res,user,spec,hold);
    } catch(e){return live?fail(res,e):next();}
    return next();
  }
  async function openLive({user,req,feature,maxSeconds,includedSeconds,sessionId,approval,agent,member=false,
      reserveCredits=0,voiceMode='premium'}) {
    if(liveV2Only&&!member)return {maxSeconds,id:null,warnings:[]};
    if(liveV2Only&&includedSeconds!==0)stop('invalid_included',400);
    if(member&&!live)stop('disabled',403);
    if(member&&!cards[feature]?.providers?.openai)stop('unpriced',503);
    if(member&&voiceMode!==(feature==='voice'?'economy':'premium'))stop('invalid_mode',400);
    if(!live)return {maxSeconds,id:null,warnings:[]};
    if(!['voice','voice_pro','video_call','camera'].includes(feature))stop('invalid_item',400);
    return book.reserve({user,feature,units:maxSeconds,includedSeconds,duration:maxSeconds,member,reserveCredits,
      confirm:includedSeconds<maxSeconds,approval,agent,device:device(req),key:sessionId,
      // A new session UUID can be allocated between estimate and approval.
      fingerprint:book.digest(member?'live-member':'live',feature,agent||'',maxSeconds,includedSeconds,reserveCredits,voiceMode),
      planGrant:await grantFor(user)});
  }
  async function run({user,feature,units,agent,background,key,task}) {
    if(liveV2Only)return task();
    if(!live){if(book)await observe(user,{feature,units,agent});return task();}
    if(!background||!agent||!Object.hasOwn(catalog,feature)||typeof task!=='function')stop('invalid_worker',400);
    const hold=await book.reserve({user,feature,units,agent,background:true,worker:true,
      planGrant:id.test(user?.id)?await grantFor(user):0,
      key,fingerprint:book.digest('worker',feature,agent,key)});
    let result;
    try { result=await task(); }
    catch(e) {await book.finish({id:hold.id,user,outcome:'unknown'}).catch(ignored);throw e;}
    await book.finish({id:hold.id,user,outcome:'completed'}).catch(ignored);
    return result;
  }
  // Server integration only. There is deliberately no HTTP route for grants,
  // adjustments, or provider evidence. The calling adapter must validate the
  // purchase before it asks to post a receipt, including revocations.
  return Object.freeze({mode,liveV2Only,model,middleware,run,openLive,recordProviderRef,
    reviewMargins:()=>marginPilot?book.reviewMargins():Promise.resolve(),
    liveUsage:args=>live&&book&&args.id?book.liveUsage(args):Promise.resolve({closed:false,warnings:[]}),
    postVerifiedPurchase:record=>{if(!live)stop('disabled',403);return book.grant(record);},
    confirmProviderResult:record=>{if(!live)stop('disabled',403);return book.finish(record);},
    reconcileCost:(ref,costs,receipt)=>{if(!live)stop('disabled',403);return book.reconcile(ref,costs,receipt);},
  });
}
