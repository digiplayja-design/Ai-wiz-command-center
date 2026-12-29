import {hash,check,uuid} from './feed.mjs';
import {render,maxBytes,bucketName} from './media.mjs';
export const partSize=512*1024;
export async function storage(db,op,{actor=null,session=null},packet={}){
  const r=await db.rpc('korlix_social35_queue',{p_actor:actor,p_session:session,op,packet});
  check(!r.error&&r.data,503,'Upload queue is unavailable.');
  const messages={400:'Check the chunk size or original clip.',403:'Unlock the owner preview.',404:'This upload expired. Choose a new draft.',409:'Check upload status before continuing.',429:'The private draft limit was reached. Finish a pending draft or try again later.'};
  check(!r.data.code,r.data.code,messages[r.data.code]);
  return r.data
}
export function packetFor(q){
 const {id,op}=q;
 if(op==='list')return {};
 check(uuid(id)&&['start','part','finish','cancel','retry','status'].includes(op));
 if(op==='start'){
   check(Number.isInteger(q.size)&&q.size>12&&q.size<=maxBytes&&typeof q.checksum==='string'&&/^[a-f0-9]{64}$/.test(q.checksum));
   return {id,size:q.size,checksum:q.checksum}
 }
 if(op==='part'){
   check(Number.isInteger(q.index)&&q.index>=0&&q.index<100&&typeof q.data==='string'&&q.data.length<=4*Math.ceil(partSize/3));
   const data=Buffer.from(q.data,'base64');
   check(data.length>0&&data.length<=partSize&&data.toString('base64')===q.data);
   return {id,index:q.index,data:q.data}
 }
 return {id}
}
// The reserved namespace has no matching Discover rows. Its paths can never
// resolve via ordinary videos, even if the owner reuses a public upload ID.
const pathSet=({actor,id,checksum})=>{
  check(uuid(actor)&&uuid(id)&&typeof checksum==='string'&&/^[a-f0-9]{64}$/.test(checksum),503,'Invalid draft receipt.');
  const root='owner35/'+hash([actor,id,checksum].join(':').toLowerCase())+'/';
  return {hd:root+'hd.mp4',low:root+'low.mp4',poster:root+'poster.jpg'}
};
const publicFields=data=>Object.fromEntries(['id','state','size','received','created','attempts'].filter(key=>data[key]!==undefined).map(key=>[key,data[key]]));
export function createQueue(db,{encode=render,ledger=storage,kick=true,logger=console}={}){
 let busy=false,timer,stopped=false,cleaning=false;
 async function upload(a,q){
   const packet=packetFor(q);
   const receipt=await ledger(db,q.op,a,packet);
   if(q.op==='list'){
     check(Array.isArray(receipt.items),503);
     return {items:receipt.items.map(publicFields)}
   }
   const result=publicFields(receipt);
   if(result.state==='queued'&&kick)setImmediate(()=>void tick());
   if(result.state==='cancelled'&&kick)setImmediate(()=>void sweep());
   if(result.state==='failed')result.error='Preparation stopped. Recheck your source and retry the same draft or cancel.';
   return result
 }
 async function preview(a,{id,quality='hd'}){
   check(uuid(id)&&['hd','low','poster'].includes(quality));
   const record=await ledger(db,'status',a,{id});
   check(record.id===id&&record.state==='ready',404,'This private clip is not ready or has expired.');
   const path=pathSet({actor:a.actor,id,checksum:record.checksum})[quality];
   const link=await db.storage.from(bucketName).createSignedUrl(path,60);
   check(!link.error&&link.data?.signedUrl,503,'Preview is temporarily unavailable.');
   return {quality,url:link.data.signedUrl,expiresIn:60}
 }
 async function sweep(){
   if(stopped||cleaning)return;
   cleaning=true;
   try{
     for(let round=0;round<10&&!stopped;round++){
       const entry=await ledger(db,'expire',{},{});
       if(!entry?.id)break;
       const {id,actor,checksum}=entry;
       const paths=Object.values(pathSet({id,actor,checksum}));
       const removal=await db.storage.from(bucketName).remove(paths);
       check(!removal.error,503);
       await ledger(db,'purged',{},{id,actor,checksum});
     }
   }catch{logger.warn('Private clip cleanup will retry.')}finally{cleaning=false}
 }
 async function run(job){
   const {id,actor,lease,size,checksum}=job;
   const act=(op,data={})=>ledger(db,op,job,{id,lease,...data});
   check(uuid(lease)&&uuid(job.session)&&Number.isInteger(size)&&size>12&&size<=maxBytes);
   const paths=pathSet({id,actor,checksum});
   const bytes=Buffer.alloc(size);let at=0;
   for(let index=0;index<Math.ceil(size/partSize);index+=4){
      const {parts}=await act('chunk',{index});
      check(Array.isArray(parts)&&parts.length===Math.min(4,Math.ceil(size/partSize)-index));
      for(const p of parts){
        const part=Buffer.from(p,'base64');
        check(part.length===Math.min(partSize,size-at));
        part.copy(bytes,at);at+=part.length
      }
   }
   check(at===size&&hash(bytes)===checksum,400,'The uploaded clip changed.');
   await act('renew');
   const media=await encode(bytes);
   const bucket=db.storage.from(bucketName);
   const files=[[paths.hd,media.video,'video/mp4'],[paths.poster,media.thumbnail,'image/jpeg'],[paths.low,media.small,'video/mp4']];
   for(const [path,body,contentType] of files){
     await act('renew');
     // A lease retry may replace only the same owner's private rendition
     // for this exact draft and checksum. No public storage path is accepted.
     const r=await bucket.upload(path,body,{contentType,cacheControl:'0',upsert:true});
     check(!r.error,503,'Could not store the prepared clip.')
   }
   await act('complete');
 }
 async function tick(){
   if(stopped||busy)return;
   busy=true;
   let more=false;
   try{
     const job=await ledger(db,'claim',{},{});
     if(!job?.id)return;
     more=true;
     try{await run(job)}
     catch{
       await ledger(db,'failed',job,{id:job.id,lease:job.lease});
       logger.warn('One private Social upload needs review. No automatic retry.')
     }
   }catch{logger.warn('Private Social queue paused.')}finally{
      busy=false;
      if(kick&&more&&!stopped)setImmediate(()=>void tick());
   }
 }
 return {upload,preview,tick,sweep,start(){if(!timer&&!stopped){
   const maintenance=()=>{void tick();void sweep()};
   timer=setInterval(maintenance,120000);timer.unref?.();maintenance();
 }},stop(){clearInterval(timer);stopped=true}}
}
