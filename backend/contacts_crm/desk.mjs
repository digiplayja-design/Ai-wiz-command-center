import {fail, validId} from './core.mjs';
const SOURCES=['social','passport','referral','receptionist','booking','funnel'];
const clean=(v,n=200)=>String(v??'').replace(/\0/g,'').trim().slice(0,n);
const email=v=>clean(v,254).toLowerCase();
const stamp=()=>new Date().toISOString();
const address=/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const invalid=()=>fail('Check the details and try again.',400);
const stale=()=>fail('Refresh to get the latest version.',409,'CONTACT_STALE');
const read=async q=>{
 const result=await q;
 if(result.error)fail('Could not verify the connected source. Refresh and try again.',503);
 return result.data;
};
const select=(db,name,user,fields='*',owner='user_id')=>db.from('korlix_'+name).select(fields).eq(owner,user);
const values=(db,u)=>select(db,'rici_leads',u);
async function settings(db,u){
 return await read(select(db,'rici_desks',u,'sources,version,paused,social_slug,mapping').maybeSingle())||
  {sources:[],version:0,paused:false,social_slug:null,mapping:{}};
}
export function cardFields(input){
 if(!input||input.shared!==true||!['quote','callback','card'].includes(input.kind)||
  !/^[A-Za-z0-9_-]{16,100}$/.test(input.request??'')||
  ['name','phone','email','message'].some(k=>input[k]!=null&&typeof input[k]!=='string'))invalid();
 const fields={name:clean(input.name,160),email:email(input.email)||null,phone:clean(input.phone,45)||null,
   message:clean(input.message,1500),kind:input.kind,shared:true};
 if(!fields.name||(!fields.phone&&!fields.email)||(fields.email&&!address.test(fields.email))||
   (fields.phone&&!/^\+?[\d(). -]{6,45}$/.test(fields.phone))||(!fields.phone&&fields.kind==='callback'))invalid();
 return fields;
}
export async function intake(db,user,source,method,body){
 if(!user?.id||user.is_anonymous||!user.email_confirmed_at)fail('Confirm your account first.',403);
 if(!['social','passport','referral'].includes(source)||!['GET','POST'].includes(method))invalid();
 const write=method==='POST';
 const fields=write?cardFields(body):null;
 const row=await read(db.rpc('korlix_rici_intake',{
   p_actor:user.id,p_peer:source==='social'?validId(body.peer):null,p_slug:clean(body.slug,120)||null,
   p_source:source,p_key:write?body.request:null,p_fields:fields,
 }));
 if(!row&&write)fail('This business is not accepting requests. Refresh and try again.',409);
 return row??{available:false};
}
export async function salesHold(db,user,recipient){
 const to=email(recipient);
 if(!address.test(to))return 'invalid_recipient';
 const opts=await settings(db,user);
 if(opts.paused)return 'paused';
 const [crm,agent,contacts]=await Promise.all([
   read(select(db,'crm_email_suppressions',user,'reason').eq('email',to).limit(1)),
   read(select(db,'agent_email_recipients',user,'suppressed_at,unsubscribed_at').eq('email',to)),
   read(select(db,'contacts',user,'do_not_contact').eq('email',to).is('archived_at',null)),
 ]);
 if(crm.length||agent.some(x=>x.suppressed_at||x.unsubscribed_at)||contacts.some(x=>x.do_not_contact))return 'suppressed';
 if(!opts.sources.includes('stops'))return null;
 const [held,booked,closed]=await Promise.all([
   read(select(db,'rici_replies',user,'email').eq('email',to).limit(1)),
   read(select(db,'schedule_bookings',user,'id','owner_id').eq('guest_email',to).eq('state','confirmed').limit(1)),
   read(select(db,'rici_leads',user,'id').eq('email',to).in('state',['linked','review']).in('stage',['won','lost']).limit(1))
 ]);
 return held.length?'reply':booked.length?'booking':closed.length?'closed':null;
}
// Only consume a signature-verified inbound provider event. An exact match
// with a sent message and the owner's delivery address is required. Never send.
export async function observeReply(db,event){
 if(event?.type!=='email.received')return 0;
 const part=s=>email(String(s??'').match(/<([^<>]+)>$/)?.[1]??s);
 const from=part(event.data?.from),to=event.data?.to;
 if(!address.test(from)||!Array.isArray(to)||to.length!==1||!address.test(part(to[0])))return 0;
 const recipient=part(to[0]),ts=Date.parse(event.created_at);
 if(!Number.isFinite(ts))return 0;
 const rows=await read(db.from('korlix_crm_email_jobs').select('user_id,dispatched_at')
  .eq('recipient',from).eq('status','sent').eq('email_payload->>replyTo',recipient)
  .lte('dispatched_at',new Date(ts).toISOString()).order('dispatched_at',{ascending:false}).limit(2));
 if(!rows.length||new Set(rows.map(j=>j.user_id)).size!==1)return 0;
 const u=rows[0].user_id;
 if(!(await settings(db,u)).sources.includes('stops'))return 0;
 await read(db.from('korlix_rici_replies').upsert({user_id:u,email:from,observed_at:new Date(ts).toISOString()},{onConflict:'user_id,email',ignoreDuplicates:true}));
 return 1;
}
export function deskSummary(items,replies){
 const stats={};
 for(const s of SOURCES){
  const rows=items.filter(r=>r.source===s),won=rows.filter(r=>r.stage==='won'&&r.state==='linked');
  stats[s]={created:0,won:won.length,cents:won.reduce((n,r)=>n+(r.amount_cents??0),0),last:rows[0]?.updated_at};
  for(const state of ['linked','review','skipped','undone'])stats[s][state]=rows.filter(r=>r.state===state).length;
 }
 const priorities=items.filter(x=>x.contact_id&&x.state==='linked'&&!x.done&&!['won','lost'].includes(x.stage))
   .sort((a,b)=>(a.due_at||'z').localeCompare(b.due_at||'z')).slice(0,5)
   .map(x=>({id:x.contact_id,name:x.person,reason:x.hold?'Review hold · '+x.hold:'Review '+x.source,next:x.next_step}));
 return {items,stats,priorities,totals:{replies:replies.length,
   booked:items.filter(x=>x.source==='booking'&&x.detail==='confirmed').length,
   won:Object.values(stats).reduce((n,s)=>n+s.won,0),cents:Object.values(stats).reduce((n,s)=>n+s.cents,0)}};
}
export function createDesk(db,contacts,env={}){
 const owner=(u,name,fields)=>select(db,name,u,fields,'owner_id');
 const businesses=u=>read(owner(u,'directory_businesses','slug').eq('state','published').limit(100));
 const funnels=u=>read(select(db,'funnels',u,'id').limit(100));
 async function links(u){
   const root=new URL(env.KORLIX_SCHEDULING_PUBLIC_URL||'https://chee-chai-chee-backend.onrender.com');
   if(root.protocol!=='https:'||root.username||root.password)fail('Check the public booking address.',503);
   const events=await read(owner(u,'schedule_events','id,title,slug,duration_minutes').eq('state','published').order('title').limit(100));
   return {options:events.map(e=>({...e,url:root.origin+'/book/'+encodeURIComponent(e.slug)}))};
 }
 async function preview(u,b){
   const c=await contacts.get(u,validId(b.id)),to=email(c.email);
   const reasons=[],subject=clean(b.subject,200),body=clean(b.body,6000);
   if(!subject||!body||/[\n\r]/.test(subject)||body!==String(b.body).trim()||subject!==String(b.subject).trim())invalid();
   if(!to)reasons.push('No recipient address');
   if(!['transactional','marketing'].includes(c.email_permission)||c.do_not_contact)reasons.push('Contact permission missing');
   const blocked=await salesHold(db,u,to);if(blocked)reasons.push('Delivery held · '+blocked);
   const quotes=(await read(values(db,u).eq('contact_id',c.id).eq('state','linked').not('amount_cents','is',null).limit(20)))
     .map(r=>({id:r.id,revision:r.revision,detail:r.detail,price:'USD '+(Number(r.amount_cents)/100).toFixed(2)}));
   return {recipient:to,subject,body,reasons,eligible:reasons.length===0,quotes};
 }
 async function calendar(u){
   const [crm,agents,fs,holds]=await Promise.all([
    read(select(db,'crm_email_jobs',u,'id,subject,recipient,status,contact_id,created_at,follow_up_on,dispatched_at,code').order('created_at',{ascending:false}).limit(100)),
    read(select(db,'agent_email_messages',u,'id,subject,to_email,status,created_at,scheduled_at,sent_at').order('created_at',{ascending:false}).limit(100)),
    funnels(u),read(select(db,'rici_replies',u,'email').limit(300))]);
   const tasks=fs.length?await read(db.from('korlix_funnel_followup_tasks').select('id,message_id,subject,to_email,state,created_at,due_at,scheduled_for').in('funnel_id',fs.map(f=>f.id)).eq('channel','email').order('created_at',{ascending:false}).limit(100)):[];
   const rows=[
    ...crm.map(j=>({...j,source:'CRM',contact:j.contact_id,at:j.dispatched_at??j.follow_up_on??j.created_at})),
    ...agents.filter(j=>!tasks.some(t=>t.message_id===j.id)).map(j=>({source:'Agent',id:j.id,recipient:j.to_email,subject:j.subject,status:j.status,at:j.sent_at??j.scheduled_at??j.created_at})),
    ...tasks.map(j=>({source:'Funnel',id:j.id,recipient:j.to_email,subject:j.subject,status:j.state,at:j.scheduled_for??j.due_at??j.created_at}))];
   for(const item of rows)if(holds.some(h=>h.email===email(item.recipient)))item.hold='reply';
   return {rows:rows.sort((a,b)=>b.at.localeCompare(a.at)),holds:holds.map(h=>({recipient:h.email,reason:'reply'})),
    used:crm.filter(j=>j.status==='sent'&&j.dispatched_at?.slice(0,10)===stamp().slice(0,10)).length};
 }
 async function pull(u,cfg){
  const pending=[];
  const add=(source,key,person,mail,phone,kind,detail,at=null)=>{
    pending.push({user_id:u,source,source_key:String(key),person:clean(person,160)||'New inquiry',kind,
      email:email(mail)||null,phone:clean(phone,45)||null,detail:clean(detail,1500),event_at:at});
  };
  if(cfg.sources.includes('booking')){
   const rows=await read(owner(u,'schedule_bookings','id,guest_name,guest_email,state,starts_at,revision').in('state',['confirmed','completed','canceled','no_show']).order('updated_at',{ascending:false}).limit(100));
   for(const x of rows)add('booking',x.id+':'+x.revision,x.guest_name,x.guest_email,null,'booking',x.state,x.starts_at);
  }
  if(cfg.sources.includes('receptionist')){
   const rows=await read(owner(u,'receptionist_calls','id,note,started_at').is('handled_at',null).order('started_at',{ascending:false}).limit(100));
   for(const x of rows)if(x.note&&(x.note.phone||x.note.email))add('receptionist',x.id,x.note.name,x.note.email,x.note.phone,'callback',x.note.message);
  }
  if(cfg.sources.includes('funnel')){
   const fs=await funnels(u);
   if(fs.length){
    const rows=await read(db.from('korlix_funnel_leads').select('id,name,email,phone,message').in('funnel_id',fs.map(f=>f.id)).order('created_at',{ascending:false}).limit(100));
    for(const x of rows)add('funnel',x.id,x.name,x.email,x.phone,'lead',x.message);
   }
  }
  if(!pending.length)return 0;
  // The unique key preserves earlier decisions when a source is refreshed.
  const inserted=await read(db.from('korlix_rici_leads').upsert(pending,{onConflict:'user_id,source,source_key',ignoreDuplicates:true}).select('id'));
  return inserted.length;
 }
 async function action(u,b){
  const cfg=await settings(db,u),mode=b?.action;
  if(mode==='pull')return {processed:await pull(u,cfg)};
  if(['pause','source','map'].includes(mode)){
   if(cfg.version!==b.version)stale();
   if(mode!=='map'&&typeof b.enabled!=='boolean')invalid();
   if(mode==='pause')cfg.paused=b.enabled;
   if(mode==='source'){
    if(![...SOURCES,'stops'].includes(b.source))invalid();
    if(b.source==='social'){
     if(b.enabled&&!(await businesses(u)).some(x=>x.slug===b.slug))fail('Select a published Business Passport first.',409);
     cfg.social_slug=b.enabled?b.slug:null;
    }
    cfg.sources=cfg.sources.filter(s=>s!==b.source);
    if(b.enabled)cfg.sources.push(b.source);
   }
   if(mode==='map'){
    if(!b.mapping||typeof b.mapping!=='object'||Array.isArray(b.mapping)||!Object.keys(b.mapping).length||
       Object.entries(b.mapping).some(([k,v])=>!/^[a-z][a-z_]{0,39}$/.test(k)||!Number.isSafeInteger(v)||v<0||v>16383))invalid();
    cfg.mapping=b.mapping;
   }
   cfg.updated_at=stamp();cfg.version++;
   const q=db.from('korlix_rici_desks');
   const r=await (b.version===0?q.insert({...cfg,user_id:u}):q.update(cfg).eq('user_id',u).eq('version',b.version)).select('version').maybeSingle();
   if(r.error?.code==='23505'||(!r.error&&!r.data))stale();
   if(r.error)fail('Unable to update CRM settings.',503);
   return r.data;
  }
  if(['reply','replied','resume'].includes(mode)){
   const c=await contacts.get(u,validId(b.id)),addr=email(c.email);
   if(c.version!==b.version)stale();
   if(!address.test(addr)||b.confirmed!==true)invalid();
   const table=db.from('korlix_rici_replies');
   if(mode==='resume')await read(table.delete().eq('user_id',u).eq('email',addr));
   else await read(table.upsert({user_id:u,email:addr,observed_at:stamp()},{onConflict:'user_id,email'}));
   return {recorded:true};
  }
  const id=validId(b.id);
  if(!Number.isSafeInteger(b.version)||b.version<1)invalid();
  const update={revision:b.version+1,updated_at:stamp()};
  if(mode==='decline')update.state='skipped';
  else if(mode==='undo'&&b.confirmed===true)Object.assign(update,{state:'undone',contact_id:null});
  else if(mode==='link'){
    const c=await contacts.get(u,validId(b.contact));
    Object.assign(update,{state:'linked',contact_id:c.id});
  }else if(mode==='edit'){
    if(!['new','in_review','qualified','won','lost'].includes(b.stage)||
       b.cents!=null&&(!Number.isSafeInteger(b.cents)||b.cents<0||b.cents>999999999999)||
       b.due&&!Number.isFinite(Date.parse(b.due)))invalid();
    Object.assign(update,{stage:b.stage,amount_cents:b.cents??null,done:b.done===true,
     reason:clean(b.reason,600),assignee:clean(b.assignee,100),next_step:clean(b.next,600),due_at:b.due?new Date(b.due).toISOString():null});
  }else invalid();
  const row=await read(db.from('korlix_rici_leads').update(update).eq('user_id',u).eq('id',id)
   .eq('revision',b.version).eq('state',['link','decline'].includes(mode)?'review':'linked').select('revision').maybeSingle());
  if(!row)stale();
  return row;
 }
 async function state(u){
  const cfg=await settings(db,u);
  const processed=await pull(u,cfg);
  const [items,slugs,held]=await Promise.all([
    read(values(db,u).order('updated_at',{ascending:false}).limit(300)),
    businesses(u),read(select(db,'rici_replies',u,'email').limit(300))]);
  for(const x of items){
    delete x.user_id;delete x.source_key;
    if(cfg.sources.includes('stops')&&held.some(h=>h.email===x.email))x.hold='reply';
  }
  return {settings:cfg,listings:slugs.map(x=>x.slug),processed,limited:true,...deskSummary(items,held)};
 }
 return {state,action,preview,links,calendar};
}
