import {EventEmitter} from 'node:events';
import {batchAttachments,batchCards,check,createIndex,rpc,uuid} from './feed.mjs';
import {createQueue} from './queue.mjs';
import {playback} from './media.mjs';

// Installed only from a verified source snapshot, before the generic :action handler.
// No event transports message content. Each wake-up triggers a newly authorized read.
export function installSocial35(app,{database:db,authenticate,authorize,avatars,env,logger,autoStart=true}){
 const off={changed(){},stop(){}};
 if(env?.KORLIX_OWNER_SOCIAL35_ENABLED!=='1'||!db)return off;
 const queue=createQueue(db,{logger,kick:autoStart}),index=createIndex();
 const notices=new EventEmitter(), running=new Map();
 const channel=(actor,data)=>uuid(data.group)?'g:'+data.group:uuid(data.peer)?'d:'+[actor,data.peer].sort().join(':'):null;
 function changed(actor,action,data){
   if(!['send','delete_message','read','react','group_send','group_read','group_delete_message','group_remove','group_leave'].includes(action))return;
   if(!data||typeof data!=='object')return;
   const key=channel(actor,data);
   if(key)notices.emit(key);
   // Actions identify the sender by account and the recipient by profile.
   // Never assume that a profile UUID is also its account UUID.
   if(!data.group&&uuid(data.peer))notices.emit('receive:'+data.peer);
 }
 function fail(res,e){
   if(res.headersSent){if(!res.writableEnded)res.end();return}
   const status=e?.social35||503;
   return res.status(status).json({error:e?.social35?e.message:'Social could not finish the request. Reconnect and check the current status.'});
 }
 async function access(req,res,q){
   const user=await authenticate(req,res);
   if(!user)return null;
   let a;
   try{a=await authorize(req.get('origin'),req.get('authorization'),req.get('x-korlix-device')||(req.method==='POST'?q.device:undefined))}
   catch{check(false,403,'Verify this browser in Security Center.')}
   check(a?.enabled===true&&a.actor===user.id&&uuid(a.session),403,'This preview requires owner access.');
   return a;
 }
 const decorate=async data=>avatars(db,await batchAttachments(db,data));
 async function stream(req,res,q,a){
   const key=channel(a.actor,q);
   check(key&&!q.before&&!!q.peer!==!!q.group);
   const incoming=q.peer?(await rpc(db,'korlix_social_v1',a.actor,'bootstrap')).profile?.id:null;
   if(q.peer)check(uuid(incoming),403,'Confirm the Social profile to view this conversation.');
   if(res.destroyed||res.writableEnded)return;
   const controller=new AbortController(),{signal}=controller;
   const ref=a.session+':'+key;
   check(running.has(ref)||running.size<8,429,'Close another chat before continuing.');
   running.get(ref)?.abort();running.set(ref,controller);
   const close=()=>controller.abort();
   res.once('close',close);
   let dirty=true,wake;
   function notify(){dirty=true;wake?.()}
   notices.on(key,notify);
   if(incoming)notices.on('receive:'+incoming,notify);
   const wait=page=>new Promise(done=>{
     // Recheck at the server's next automatic message expiry, bounded to keep
     // a delayed or invalid timestamp from causing a tight polling loop.
     const origin=Date.parse(page.server_time);
     let delay=16000;
     if(Number.isFinite(origin))for(const iso of Object.values(page.dump_schedules??{})){
        const ms=Date.parse(iso)-origin;
        if(Number.isFinite(ms)&&ms>0)delay=Math.min(delay,Math.max(250,ms+10));
     }
     const t=setTimeout(finish,delay);
     function finish(){clearTimeout(t);signal.removeEventListener('abort',finish);wake=null;done()}
     wake=finish;signal.addEventListener('abort',finish,{once:true});
     if(dirty||signal.aborted)finish();
   });
   try{
     const end=Date.now()+52000;
     let since={...q,after:q.after||req.get('last-event-id')||0},first=true;
     do{
       dirty=false;
       if(!first){
         const again=await authorize(req.get('origin'),req.get('authorization'),req.get('x-korlix-device'));
         if(again?.enabled!==true||again.actor!==a.actor||again.session!==a.session)return;
       }
       const page=await index.messages(db,a.actor,since);
       if(signal.aborted||res.writableEnded)return;
       const out=page.unchanged?null:await decorate(page);
       if(signal.aborted||res.writableEnded)return;
       if(first){
         res.set('Content-Type','text/event-stream; charset=utf-8');
         res.set('X-Accel-Buffering','no');first=false
       }
       const ok=res.write(out?'id: '+page.after+'\nevent: messages\ndata: '+JSON.stringify(out)+'\n\n':': current\n\n');
       if(!ok)return; // Backpressure: reconnect by cursor without retaining buffered media.
       since={...since,after:page.after,revision:page.revision};
       await wait(page)
     }while(Date.now()<end&&!signal.aborted)
   }finally{
     notices.removeListener(key,notify);
     if(incoming)notices.removeListener('receive:'+incoming,notify);
     res.removeListener('close',close);
     if(running.get(ref)===controller)running.delete(ref);
     if(res.headersSent&&!res.writableEnded)res.end();
   }
 }
 function route(op){return async(req,res)=>{
   res.set('Cache-Control','private, no-store');
   try{
     const q=req.method==='GET'?req.query:req.body;
     check(q&&typeof q==='object'&&!Array.isArray(q)&&Buffer.byteLength(JSON.stringify(q))<=(op==='upload35'?705000:3500));
     const a=await access(req,res,q);if(!a)return;
     if(op==='capabilities35')return res.json({version:35,wall:true,messages:true,discover:true,uploads:true,events:true,chunkSize:524288});
     if(op==='wall35')return res.json(await decorate(await index.wall(db,a.actor,q)));
     if(op==='messages35')return res.json(await decorate(await index.messages(db,a.actor,q)));
     if(op==='events35')return await stream(req,res,q,a);
     if(op==='discover35')return res.json(await avatars(db,await batchCards(db,a.actor,q)));
     if(op==='playback35'){
       if(q.draft!==undefined){
         check(q.draft==='true');
         return res.json(await queue.preview(a,q));
       }
       return res.json(await playback(db,a.actor,q));
     }
     if(op==='upload35')return res.json(await queue.upload(a,q));
   }catch(e){return fail(res,e)}
 }}
 for(const name of ['capabilities35','wall35','messages35','events35','discover35','playback35'])app.get('/api/social/'+name,route(name));
 app.post('/api/social/upload35',route('upload35'));
 if(autoStart)queue.start();
 return {changed,stop(){queue.stop();for(const c of running.values())c.abort();running.clear();notices.removeAllListeners()}}
}
