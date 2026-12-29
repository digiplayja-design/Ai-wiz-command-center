// Reads through the currently deployed Social RPCs, including all visibility filters.
// Store short-lived fingerprints only. Never cache a readable chat, token or attachment.
import {createHash} from 'node:crypto';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const uuid=x=>typeof x==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
export function check(ok,status=400,message='Check this Social request.'){
 if(!ok) throw Object.assign(new Error(message),{social35:status});
}
const id=x=>{check(uuid(x));return x};
function seq(x){
 check(/^[0-9]{1,16}$/.test(String(x))&&Number.isSafeInteger(+x));
 return +x
}
export async function rpc(db,name,actor,action,data={}){
 const r=await db.rpc(name,{p_actor:actor,p_action:action,p_data:data});
 const status=({'42501':403,P0002:404,P0001:400,'22023':400,'23505':409,'54000':429})[r?.error?.code]||503;
 check(!r.error&&r.data!=null,status,status===403?'This Social view is no longer available.':'Social could not confirm this request.');
 return r.data;
}
const pick=(value,choices)=>{check(choices.includes(value));return value};
const digest=x=>hash(JSON.stringify(x)??'null').slice(0,32);
const rowKey=x=>x.id;
const pageMeta=x=>Object.fromEntries(Object.entries(x).filter(([k])=>k!=='items'));
const moreLink=(post,offset,scope)=>Buffer.from(JSON.stringify([scope,post.created_at,post.id,offset])).toString('base64url');
function unpack(key,scope){
 check(typeof key==='string'&&key.length<320);
 let a;try{a=JSON.parse(Buffer.from(key,'base64url'))}catch{check(false)}
 check(Array.isArray(a)&&a[0]===scope&&typeof a[1]==='string'&&a[1].length<=64&&uuid(a[2])&&Number.isInteger(a[3])&&a[3]>0&&a[3]<=1000000);
 return {time:a[1],id:a[2],offset:a[3]};
}
export function createIndex({clock=Date.now}={}){
 const versions=new Map();
 function compare(scope,oldRevision,rows,meta){
   // A scheduled removal can coincide with a new message, leaving a full
   // window. Reset the visible snapshot on removal even if the cursor advanced.
   const visibility=digest([meta.hidden_senders,meta.dumped_ids]);
   const now=clock();
   for(const [key,v] of versions)if(v.expires<=now)versions.delete(key);
   const old=versions.get(oldRevision);
   const current=new Map(rows.map(x=>[rowKey(x),digest(x)]));
   // The database includes a fresh server_time on every chat read.
   // Keep it on the returned page but do not turn a clock tick into an edit.
   const {server_time:ignored,...stable}=meta;
   const revision=digest([scope,[...current],stable]);
   // Do not renew an old fingerprint indefinitely: refresh attachment links
   // even if a chat has not changed since the last poll.
   if(!versions.has(revision))versions.set(revision,{scope,rows:current,visibility,expires:now+180000});
   while(versions.size>160)versions.delete(versions.keys().next().value);
   const prior=old?.scope===scope?old.rows:null;
   return {revision,prior,current,visibilityChanged:!!prior&&old.visibility!==visibility,unchanged:!!prior&&oldRevision===revision};
 }
 async function wall(db,actor,q){
   const query=q.q??'';
   check(typeof query==='string'&&query.length<=256);
   const args=q.member?{member:id(q.member)}:{feed:pick(q.feed??'following',['following','explore','mine']),q:query};
   const scope=digest([actor,'wall',args]);
   const read=offset=>rpc(db,'korlix_social_v1',actor,'wall',{...args,offset:String(offset)});
   let out,offset=0,reset=false;
   if(q.cursor){
     const mark=unpack(q.cursor,scope);
     // The prior RPC exposes 20 + 1 rows per window. Locate the stable (time, id)
     // key again to handle insertions and deletions without moving the viewer.
     // Offset is only a bounded starting hint, never the page boundary.
     for(const shift of [0,-20,20,40]){
       const start=Math.max(0,mark.offset-1+shift);
       const page=await read(start);
       const at=page.items.findIndex(x=>x.id===mark.id&&x.created_at===mark.time);
       if(at<0)continue;
       // Re-read with the key itself as the first row, then stitch the lookahead.
       const anchor=start+at;
       const stable=at===0?page:await read(anchor);
       if(stable.items[0]?.id!==mark.id||stable.items[0]?.created_at!==mark.time)continue;
       offset=anchor+1;
       out={...stable,items:stable.items.slice(1,21)};
       if(out.items.length===20) {
         const tail=await read(offset+19);
         if(tail.items[0]?.id!==out.items.at(-1).id){out=null;continue}
         if(tail.items[1])out.items.push(tail.items[1]);
       }
       break;
     }
     if(!out){offset=0;reset=true}
   }
   out??=await read(0);
   const rows=out.items.slice(0,20),meta=pageMeta(out);
   const cursor=out.items.length>20&&offset+20<=50000?moreLink(rows.at(-1),offset+20,scope):null;
   const {revision,prior,current,unchanged}=compare(scope+':'+(q.cursor||''),q.revision,rows,{meta,cursor});
   const delta=!reset&&!q.cursor&&q.delta==='true'&&!!prior;
   const result={...meta,revision,unchanged:!reset&&unchanged,cursor,reset,delta,
      items:!reset&&unchanged?[]:delta?rows.filter(x=>prior.get(x.id)!==current.get(x.id)):rows};
   if(delta)Object.assign(result,{order:[...current.keys()],removed:[...prior.keys()].filter(i=>!current.has(i)),added:[...current.keys()].filter(i=>!prior.has(i))});
   return result;
 }
 async function messages(db,actor,q){
   check(!!q.peer!==!!q.group && !(q.before&&q.after));
   const args=q.peer?{peer:id(q.peer)}:{group:id(q.group)};
   const scope=digest([actor,'messages',args]);
   const read=before=>rpc(db,'korlix_social_media_chat_v1',actor,q.group?'group_messages':'messages',
      {...args,...(before?{before:String(before)}:{})});
   const after=seq(q.after??0),before=seq(q.before??0);
   const head=await read(before);
   const normalize=data=>{
     const removed=new Set(data.dumped_ids??[]);
     return data.items.filter(row=>!removed.has(row.id)).sort((a,b)=>seq(a.seq)-seq(b.seq));
   };
   const rows=normalize(head).slice(-50),latest=Number(rows.at(-1)?.seq||0);
   const more=head.items.length>50,meta=pageMeta(head);
   if(before)return {...meta,items:rows,after:latest,more,reset:false,unchanged:false};
   const {revision,prior,current,unchanged,visibilityChanged}=compare(scope,q.revision,rows,meta);
   const result={...meta,after:latest,revision,more,reset:false,unchanged:false,items:rows};
   if(unchanged&&after===latest)return {...result,items:[],unchanged:true};
   if(visibilityChanged||(!prior&&q.revision))return {...result,reset:true};
   if(!after)return result;
   if(after>latest||!latest)return {...result,reset:true};
   // Sequence values can have gaps. Reconcile to an observed anchor rather
   // than assuming consecutive numbers. Preserve hidden_senders and tombstones.
   let history=rows,extra=more;
   for(let i=0;i<3 && history.length&&extra&&seq(history[0].seq)>after;i++){
      const older=await read(seq(history[0].seq));
      if(digest([older.hidden_senders,older.dumped_ids])!==digest([head.hidden_senders,head.dumped_ids])){
        // Never replay an earlier window after the authorized scope has changed.
        return {...result,items:[],after:0,reset:true,revision:''};
      }
      const items=normalize(older).slice(-50);
      if(!items.length||seq(items.at(-1).seq)>=seq(history[0].seq))break;
      history=[...items,...history];extra=older.items.length>50;
   }
   if(!history.some(x=>seq(x.seq)===after))return {...result,reset:true};
   // If any previously visible item disappears *inside* this window,
   // discard stale rows. Older rows shifted off the head remain accessible.
   if(prior&&rows.length&&[...prior.keys()].some(k=>!current.has(k)&&!history.some(x=>x.id===k))&&
       (after===latest||history.length<50))
     return {...result,reset:true};
   result.items=history.filter(x=>seq(x.seq)>after || !prior || prior.get(x.id)!==digest(x));
   return result;
 }
 return {wall,messages}
}
export async function batchCards(db,actor,q){
 const feed=pick(q.feed??'all',['following','all','mine','saved']);
 const cards=await rpc(db,'korlix_social_discover_v1',actor,'discover_videos',{feed,...(q.before?{before:String(seq(q.before))}:{})});
 const take=Math.min(20,Math.max(1,seq(q.limit??20)));
 const items=cards.items.slice(0,take),more=cards.items.length>take;
 const paths=[...new Set(items.map(x=>x.thumbnail_path).filter(Boolean))];
 // A failed poster should not take down the text or controls.
 let links=new Map();
 if(paths.length)try{
   const response=await db.storage.from('korlix-social-videos').createSignedUrls(paths,60);
   if(!response.error)links=new Map((response.data||[]).filter(x=>x.signedUrl).map(x=>[x.path,x.signedUrl]));
 }catch{}
 for(const card of items){
   card.thumbnail_url=links.get(card.thumbnail_path)||null;
   delete card.thumbnail_path;
 }
 // Preserve the legacy 21st lookahead when the legacy size is requested.
 if(take===20&&more){const peek={...cards.items[20]};delete peek.thumbnail_path;items.push(peek)}
 return {...cards,items,more,before:more?items[take-1]?.seq:null}
}
export async function batchAttachments(db,data){
 const targets=[];
 const walk=v=>{
   if(!v||typeof v!=='object')return;
   for(const [k,x] of Object.entries(v)){
      if(k!=='attachment'){walk(x);continue}
      if(!x||typeof x!=='object')continue;
      const path=x.object_path;delete x.object_path;
      if(x.kind!=='file'&&x.scope!=='wall'&&typeof path==='string'&&/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z0-9]{1,8}$/.test(path))targets.push({x,path});
   }
 };
 walk(data);
 if(targets.length)try{
   const r=await db.storage.from('korlix-social-attachments').createSignedUrls([...new Set(targets.map(x=>x.path))],300);
   const m=new Map((r.data||[]).map(x=>[x.path,x.signedUrl]));
   for(const {x,path} of targets)if(m.get(path))x.url=m.get(path);
 }catch{}
 return data
}
