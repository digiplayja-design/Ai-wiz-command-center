// Public inbound sales only. No custom model, transfer, billing or outbound tools.
import {equalSecret, sessionSecret, uuid} from './core.mjs';
import {riciPrompt} from './rici-prompt.mjs';

const base='/api/receptionist/rici';
const events=base+'/events', sales=base+'/sales';
const match=(a,b)=>typeof a==='string'&&a.length<512&&equalSecret(a,b);
const e164=/^\+[1-9]\d{7,14}$/;
const reject=res=>res.status(403).json({error:'Unavailable.'});
const unavailable=res=>res.json({error:'Our phone assistant is unavailable right now. Please visit You Talk We Build dot com.'});
const field=description=>({type:'string',description});
const fields={
  name:field('Name as spoken and confirmed.'),
  business:field('Business if offered.'),
  phone:field('Confirmed number as digits with area code. Include + and country code outside the US.'),
  project:field('Short project summary without confidential or financial information.'),
  callback:{type:'boolean',description:'True only for an explicitly requested callback.'},
  window:field('Preferred callback time and zone, if provided.'),
  consent:field('Caller’s exact short affirmative reply to your final permission question.')
};
const instructions=`
Use save_sales_request for one confirmed inquiry only. Get their name, project and phone number spoken aloud. Never read, guess or use caller ID. A company is optional. Ask if they want a callback. A lead without callback permission is allowed. Ask about timing only if applicable. Read the number back digit by digit, confirm their name, project, callback choice and any preferred time. Apply any corrections and read it back again. Finally ask "May I save these details and alert the team? Please say yes or no." Wait for their answer. Only a clear affirmative to that final question authorizes the tool. Never save on silence, refusal, correction, hesitation or a request to skip this step. Do not include the permission wording in the project. Use the tool result to confirm the save. Never claim a push arrived. If the save fails, say it could not be confirmed. Do not offer more actions after success. Keep answers to one or two sentences.`;

function buildAssistant(cfg,id,duration){
  const header=kind=>({'x-rici-token':sessionSecret(cfg.secret,'rici-'+kind+':'+id)});
  return {
    name:'Rici - YouTalkWeBuild',
    firstMessage:"Hi, I'm Risi, the AI receptionist for You Talk We Build, powered by Korlix. With your permission, I can save a request for our team. What would you like to build?",
    firstMessageMode:'assistant-speaks-first',maxDurationSeconds:duration,
    model:{provider:'openai',model:'gpt-4o-mini',temperature:0.2,maxTokens:300,
      messages:[{role:'system',content:riciPrompt+instructions+' This call has a maximum of '+duration+' seconds.'}],
      tools:[{type:'function',async:false,function:{name:'save_sales_request',
        description:'Save a confirmed sales inquiry and alert the owner only after explicit consent following readback.',
        parameters:{type:'object',properties:fields,required:['name','phone','project','callback','consent']}},
        server:{url:cfg.origin+sales,headers:header('sales'),timeoutSeconds:10},
        messages:[{type:'request-start',content:''}]}]},
    voice:{provider:'vapi',voiceId:'Savannah',version:2},
    transcriber:{provider:'deepgram',model:'nova-3',language:'en'},
    server:{url:cfg.origin+events,headers:header('events')},
    serverMessages:['status-update','tool-calls'],
    artifactPlan:{recordingEnabled:false,videoRecordingEnabled:false,loggingEnabled:false,
      pcapEnabled:false,transcriptPlan:{enabled:false}},
    analysisPlan:{summaryPlan:{enabled:false},successEvaluationPlan:{enabled:false},structuredDataPlan:{enabled:false}}
  };
}

const approved=v=>typeof v==='string'&&v.length<=90&&
  /^(yes|yeah|yep|sure|absolutely|okay|ok|please do|go ahead|save it)( please| go ahead| please do| save it| you can| that's fine)?$/.test(
    v.toLowerCase().replace(/[.,!]/g,' ').trim().replace(/\s+/g,' '));
function readLead(input,m){
  const data=typeof input==='string'?JSON.parse(input):input;
  if (!data||typeof data!=='object'||Object.keys(data).some(k=>!Object.hasOwn(fields,k))||
      typeof data.callback!=='boolean'||!approved(data.consent)) throw Error();
  for(const turns of [m.artifact?.messages,m.artifact?.messagesOpenAIFormatted,m.messages]){
    if(!Array.isArray(turns))continue;
    const last=turns.findLast(t=>t?.role==='user');
    if(last&&!approved(last.message??last.content))throw Error();
  }
  function clean(k,max,min=0){
    const v=data[k]??'';
    if(typeof v!=='string'||v.trim().length<min||v.length>max||/[\x00-\x1f\x7f]/.test(v))throw Error();
    return v.trim().replace(/\s+/g,' ');
  }
  let phone=clean('phone',40,8).replace(/[() .-]/g,'');
  if(/^\d{10}$/.test(phone))phone='+1'+phone;
  else if(/^1\d{10}$/.test(phone))phone='+'+phone;
  if(!e164.test(phone))throw Error();
  const lead={name:clean('name',100,1),business:clean('business',120),phone,project:clean('project',500,2),
    callback:data.callback,window:data.callback?clean('window',140):''};
  if([lead.name,lead.business,lead.project,lead.window].some(v=>/(?:\d[ -]?){13,}|\b\d{3}-\d{2}-\d{4}\b/.test(v)))throw Error();
  return lead;
}

function config(env){
  const origin=new URL(env.KORLIX_RICI_ORIGIN);
  const secret=env.KORLIX_VAPI_SERVER_SECRET;
  if(origin.protocol!=='https:'||origin.origin!==env.KORLIX_RICI_ORIGIN||
     !e164.test(env.KORLIX_RICI_NUMBER)||typeof secret!=='string'||!/^[^\s]{20,240}$/.test(secret))throw Error();
  return {origin:origin.origin,secret,business:uuid(env.KORLIX_RICI_BUSINESS_ID),
    phone:uuid(env.KORLIX_RICI_PHONE_ID),number:env.KORLIX_RICI_NUMBER};
}

export function registerRiciSales(app,{environment,database,voiceAccess,command,rate,now=Date.now}){
  let cfg;
  try { cfg=config(environment); } catch {console.warn('[Rici] Invalid inbound configuration.');return;}
  if(!database||!voiceAccess||!command)return;
  const read=async(table,columns,key='business_id')=>{
    const {data,error}=await database.from(table).select(columns).eq(key,cfg.business).maybeSingle();
    if(error||!data)throw Error();
    return data;
  };
  async function eligible(){
    const [b,s]=await Promise.all([
      read('korlix_directory_businesses','id,owner_id,state,verification_state,published','id'),
      read('korlix_receptionist_settings','owner_id,settings,consent_at')
    ]);
    if(b.id!==cfg.business||!b.owner_id||b.owner_id!==s.owner_id||!b.published?.name||
       b.state!=='published'||b.verification_state!=='approved'||!s.consent_at||
       s.settings?.enabled!==true||s.settings.processing_consent!==true)throw Error();
    const access=await voiceAccess({id:b.owner_id});
    if(!access?.allowed||!access.limits?.tier||!(access.remainingSeconds>=60))throw Error();
    return {owner:b.owner_id,limits:access.limits,remaining:Math.min(300,Math.floor(access.remainingSeconds))};
  }
  const validLine=m=>[m.call?.phoneNumberId,m.phoneNumber?.id,m.call?.phoneNumber?.id].every(x=>!x||x===cfg.phone)&&
    [m.phoneNumber?.number,m.call?.phoneNumber?.number].every(x=>!x||x===cfg.number);
  const authorized=(req,m,id,kind)=>validLine(m)&&match(req.headers['x-rici-token'],sessionSecret(cfg.secret,'rici-'+kind+':'+id));
  const belongs=c=>c.business_id===cfg.business&&c.provider_phone_id===cfg.phone;
  async function close(c,reason){
    const seconds=Math.max(0,Math.min(c.max_seconds,Math.ceil((now()-Date.parse(c.started_at))/1000)));
    await command(null,'end',c.id,{seconds,reason});
  }
  app.post(events,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const m=req.body?.message;
    try{
      const id=uuid(m.call.id);
      if(m.type==='assistant-request'){
        if(!match(req.headers.authorization,'Bearer '+cfg.secret)||m.call.type!=='inboundPhoneCall'||
            !validLine(m)||(m.call.phoneNumberId??m.phoneNumber?.id)!==cfg.phone)return reject(res);
        const start=now();
        rate('rici:inbound',30);
        const info=await eligible();
        if(now()-start>4500)return unavailable(res);
        // The existing atomic start operation enforces line ownership, concurrency,
        // business pause, monthly and session limits. Do not persist caller ID.
        const call=await command(null,'start',id,{provider_id:cfg.phone,caller_number:'',
          limits:info.limits,remaining_seconds:info.remaining});
        if(!belongs(call)||call.id!==id||call.owner_id!==info.owner||call.state!=='active')return unavailable(res);
        const duration=Math.min(300,call.max_seconds,info.remaining);
        if(!Number.isInteger(duration)||duration<60||now()-start>5900||
            now()-Date.parse(call.started_at)>7000||call.snapshot?.settings?.processing_consent!==true){
          await close(call,'rici_unavailable');return unavailable(res);
        }
        return res.json({assistant:buildAssistant(cfg,id,duration)});
      }
      if(!authorized(req,m,id,'events'))return reject(res);
      if(m.type==='end-of-call-report'||(m.type==='status-update'&&m.status==='ended')){
        const call=await command(null,'call_get',id);
        if(!belongs(call))return reject(res);
        if(call.state==='active')await close(call,'rici_completed');
      }
      return res.json({received:true});
    }catch{
      if(m?.type==='assistant-request'&&match(req.headers.authorization,'Bearer '+cfg.secret))return unavailable(res);
      return reject(res);
    }
  });
  app.post(sales,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const m=req.body?.message;
    try{
      const id=uuid(m.call.id);
      if(m.type!=='tool-calls'||!authorized(req,m,id,'sales'))return reject(res);
      rate('rici:save:'+id,12);
      const calls=m.toolCallList??m.toolCalls??m.toolWithToolCallList?.map(t=>t?.toolCall);
      if(!Array.isArray(calls)||calls.length!==1||typeof calls[0]?.id!=='string'||!calls[0].id||
          calls[0].id.length>200||calls[0].function?.name!=='save_sales_request')return reject(res);
      const reply=body=>res.json({results:[{toolCallId:calls[0].id,...body}]});
      let lead;
      try { lead=readLead(calls[0].function.arguments,m); }
      catch { return reply({error:'Confirm the details and obtain explicit permission before saving. Respect any refusal.'}); }
      try{
        const result=await database.rpc('korlix_save_rici_sale',{p_business:cfg.business,p_line:cfg.phone,p_call:id,p_request:lead});
        if(!result.error&&result.data?.saved===true)return reply({result:lead.callback?
          'Your callback request was saved for the team. No time has been guaranteed.':'Inquiry saved for the team. No callback requested.'});
      }catch{}
      return reply({error:'Could not confirm the save. Do not promise a callback.'});
    }catch{return reject(res);}
  });
  if(environment.KORLIX_RICI_BOOT_CHECK==='true'){
    Promise.all([eligible(),command(null,'line_lookup',null,{provider_id:cfg.phone})])
      .then(([,line])=>{
        if(line.business_id!==cfg.business||line.number!==cfg.number)throw Error();
        console.info('[Rici] Managed inbound route ready. Line and eligibility verified. Maximum 300 seconds.');
      }).catch(()=>console.warn('[Rici] Line or eligibility check unavailable.'));
  }
}
