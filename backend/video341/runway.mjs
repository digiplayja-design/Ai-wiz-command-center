// Runway Developer API 2024-11-06, rates checked 2026-12-29.
// https://docs.dev.runwayml.com/openapi.json & /guides/pricing/
// Owner authorization, immutable input hash and an atomic budget reservation
// MUST precede submitVideo. A failed POST can still have reached the provider.
const rwMiB = 1048576;
function rwCheck(ok, message = 'Choose a standard, nonfragmented SDR H.264 MP4 with one video track.') {
  if (!ok) throw new Error(message);
}
function rwJpeg(b) {
  const check = ok => rwCheck(ok, 'Use a 16:9 or 9:16 JPEG frame up to 2 MiB.');
  check(b.length >= 128 && b.length <= 2*rwMiB && b[0]===255 && b[1]===216 && b.at(-2)===255 && b.at(-1)===217);
  let frame = false;
  for (let n=0, i=2; i+4<b.length && n<256; n++) {
    check(b[i++]===255);
    const type=b[i++], len=b[i]*256+b[i+1];
    check(len>=2 && i+len<b.length-2);
    if (type===192 || type===194) {
      const h=b[i+3]*256+b[i+4], w=b[i+5]*256+b[i+6];
      check(!frame && len>=11 && b[i+2]===8 && Math.min(w,h)>=256 && Math.max(w,h)<=4096 && Math.max(w,h)/Math.min(w,h)<=2);
      frame=true;
    }
    if (type===218) { check(frame && len>=6); return; }
    i+=len;
  }
  check(false);
}

// Read the actual coded picture size from the AVC sequence header, so a
// cropped 4K picture cannot be quoted from a 1080p display matrix alone.
function rwAvc(bytes,w,h) {
  rwCheck(bytes[0]===1 && (bytes[4]&3)===3 && (bytes[5]&31)===1);
  const len=bytes[6]*256+bytes[7];
  rwCheck(len>=6 && len<=4096 && len+9<bytes.length && (bytes[8]&31)===7);
  const raw=[];
  for(let i=9;i<8+len;i++){
    if(bytes[i]===3 && bytes[i-1]===0 && bytes[i-2]===0) continue;
    raw.push(bytes[i]);
  }
  let bit=0;
  function take(n) {
    rwCheck(bit+n<=raw.length*8);
    let v=0;
    while(n--) { v=2*v+((raw[bit>>3]>>(7-bit%8))&1);bit++; }
    return v;
  }
  function ue() {
    let n=0;while(!take(1)) rwCheck(++n<=24);
    return 2**n-1+take(n);
  }
  const profile=take(8);take(16);ue();
  rwCheck([66,77,88,100].includes(profile),'Use 8-bit AVC video.');
  if (profile===100) {
    rwCheck(ue()===1 && ue()===0 && ue()===0);
    take(1);rwCheck(!take(1));
  }
  ue();
  const order=ue();rwCheck(order===0||order===2);
  if(!order)ue();
  ue();take(1);
  const width=(ue()+1)*16, height=(ue()+1)*16;
  rwCheck(take(1)===1,'Use progressive video.');
  take(1);
  let x=0,y=0;
  if(take(1)){x=2*(ue()+ue());y=2*(ue()+ue());}
  rwCheck(width-x===w && height-y===h && x<16 && y<16,'Use a standard, uncropped AVC frame size.');
}

function rwVideo(b,hd) {
  rwCheck(b.length>=512 && b.length<=12*rwMiB,'Video input must be under 12 MiB.');
  const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const u=i=>dv.getUint32(i), short=i=>dv.getUint16(i), tag=i=>String.fromCharCode(...b.subarray(i,i+4));
  // Only self-contained, flat, small MP4 files. All loops are bounded.
  function boxes(a,z) {
    const list=[];
    for(let i=a;i<z;){
      rwCheck(i+8<=z && list.length<128);
      const n=u(i);rwCheck(n>=8 && i+n<=z);
      list.push({type:tag(i+4),a:i+8,z:i+n});i+=n;
    }
    return list;
  }
  function one(list,t,size=0) {
    const hits=list.filter(x=>x.type===t);
    rwCheck(hits.length===1 && hits[0].z-hits[0].a>=size);
    return hits[0];
  }
  const children=node=>boxes(node.a,node.z);
  const top=boxes(0,b.length);
  rwCheck(top[0]?.type==='ftyp' && !top.some(x=>['moof','mfra','sidx'].includes(x.type)));
  const mdat=one(top,'mdat',128), moov=children(one(top,'moov'));
  rwCheck(!moov.some(x=>x.type==='mvex'));
  const {a:m}=one(moov,'mvhd',20);
  const clock=u(m+12), movie=u(m+16)/clock;
  const durationMessage='Select a 2–10 second clip at 24–30 frames per second.';
  rwCheck(!b[m] && clock>0 && movie>=2 && movie<=10,durationMessage);
  let video=0, audio=0, pixels=0, max=movie;
  for(const track of moov.filter(x=>x.type==='trak')){
    const t=children(track), mdia=children(one(t,'mdia'));
    const {a:k}=one(t,'tkhd',84), {a:d}=one(mdia,'mdhd',20), kind=tag(one(mdia,'hdlr',12).a+8);
    rwCheck(!b[k] && !b[d] && (kind==='vide'||kind==='soun'));
    const isV=kind==='vide', scale=u(d+12), trackTime=u(k+20)/clock, mediaTime=u(d+16)/scale;
    rwCheck(scale>0 && trackTime>0 && trackTime<=10 && Math.abs(trackTime-movie)<0.1 && Math.abs(mediaTime-trackTime)<0.1);
    max=Math.max(max,trackTime);
    const ed=t.filter(x=>x.type==='edts');
    rwCheck(ed.length<=1);
    if(ed.length){
      const e=one(children(ed[0]),'elst',20).a;
      rwCheck(!b[e] && u(e+4)===1 && u(e+8)===u(k+20) && u(e+12)/scale<0.2 && u(e+16)===65536);
    }
    const minf=children(one(mdia,'minf'));
    const refs=one(children(one(minf,'dinf')),'dref',20);
    rwCheck(u(refs.a+4)===1 && tag(refs.a+12)==='url ' && u(refs.a+16)===1);
    const table=children(one(minf,'stbl'));
    rwCheck(!table.some(x=>['co64','stz2','cslg'].includes(x.type)));
    const stsd=one(table,'stsd',8), entries=boxes(stsd.a+8,stsd.z);
    rwCheck(u(stsd.a+4)===1 && entries.length===1);
    const sample=one(entries,isV?'avc1':'mp4a',isV?78:28);
    rwCheck(short(sample.a+6)===1);
    const stts=one(table,'stts',16), n=u(stts.a+4);
    rwCheck(n>0 && n<=1024 && stts.z===stts.a+8+8*n);
    const spans=[];
    let count=0, ticks=0;
    for(let i=stts.a+8;i<stts.z;i+=8){
      const num=u(i),delta=u(i+4);
      rwCheck(num && delta && count+num<=(isV?300:1024));
      if(isV) rwCheck(scale/delta>=23.8 && scale/delta<=30.1,durationMessage);
      if(isV)for(let j=0;j<num;j++)spans.push(delta);
      ticks+=num*delta;count+=num;
    }
    rwCheck(ticks===u(d+16) && count<=(isV?300:1024),durationMessage);
    // B-frames can put presentation timestamps out of decode order. Check
    // the span of the presented samples as well as the decode duration.
    const ctts=table.filter(x=>x.type==='ctts');
    rwCheck(ctts.length<=(isV?1:0));
    if(ctts.length){
      const {a,z}=ctts[0];
      rwCheck(z>=a+16 && b[a]<=1 && u(a+4)<=count && z===a+8+8*u(a+4));
      let idx=0, dts=0, first=Infinity, last=-Infinity;
      for(let i=a+8;i<z;i+=8){
        const num=u(i),delay=b[a]===0?u(i+4):dv.getInt32(i+4);
        rwCheck(num && idx+num<=count && Math.abs(delay)<=scale/2);
        for(let j=0;j<num;j++){
          first=Math.min(first,dts+delay);
          dts+=spans[idx++];
          last=Math.max(last,dts+delay);
        }
      }
      rwCheck(idx===count && last-first===ticks,durationMessage);
    }
    const sz=one(table,'stsz',12);
    rwCheck(u(sz.a+8)===count);
    const fixed=u(sz.a+4);
    rwCheck(sz.z===sz.a+12+(fixed?0:4*count));
    const sc=one(table,'stsc',20), offsets=one(table,'stco',12), changes=u(sc.a+4), chunks=u(offsets.a+4);
    rwCheck(changes>=1 && changes<=chunks && chunks<=count && sc.z===sc.a+8+12*changes &&
      offsets.z===offsets.a+8+4*chunks && u(sc.a+8)===1);
    let si=0, end=mdat.a, entry=sc.a+8;
    for(let chunk=1;chunk<=chunks;chunk++){
      if(entry+12<sc.z && u(entry+12)===chunk)entry+=12;
      const samples=u(entry+4), start=u(offsets.a+4+4*chunk);
      rwCheck(start>=end && samples>0 && si+samples<=count && u(entry+8)===1);
      end=start;
      for(let j=0;j<samples;j++){
        const size=fixed||u(sz.a+12+4*si);
        si++;
        rwCheck(size>0 && end+size<=mdat.z);
        if(isV){
          let frame=false, units=0;
          for(let p=end;p<end+size;){
            rwCheck(++units<=128 && p+5<=end+size);
            const length=u(p), type=b[p+4]&31;
            rwCheck(length>0 && p+4+length<=end+size && [1,5,6,9,12].includes(type));
            if(type===1||type===5)frame=true;
            p+=4+length;
          }
          rwCheck(frame);
        }
        end+=size;
      }
    }
    rwCheck(si===count && entry+12===sc.z);
    if(!isV){rwCheck(++audio===1);continue;}
    rwCheck(++video===1 && mediaTime>=2 && mediaTime<=10 && count/mediaTime<=30.001,durationMessage);
    max=Math.max(max,mediaTime);
    const w=short(sample.a+24), h=short(sample.a+26);
    rwCheck(Math.max(w,h)<=(hd?1920:3840) && Math.min(w,h)<=(hd?1080:2160) && Math.min(w,h)>=240,
      hd?'Choose HD footage up to 1920×1080.':'Choose footage up to 3840×2160.');
    pixels=w*h;
    const configs=boxes(sample.a+78,sample.z), avc=one(configs,'avcC',12);
    rwAvc(b.subarray(avc.a,avc.z),w,h);
    for(const c of configs.filter(x=>x.type==='colr')) {
      rwCheck(c.z>=c.a+10 && [1,2,4,5,6,7,13,14,15].includes(short(c.a+6)),'Use an SDR input.');
    }
  }
  rwCheck(video===1);
  return {seconds:Math.ceil(max),pixels};
}

export function quoteVideo({kind,media,ratio,prompt}) {
  rwCheck(media instanceof Uint8Array,'Choose a source frame or clip.');
  rwCheck(kind==='hdr' || (typeof prompt==='string' && prompt.trim() && prompt.length<=1000),'Enter 1–1,000 characters.');
  if(kind==='turbo'||kind==='cinema'){
    rwCheck(ratio==='16:9'||ratio==='9:16','Choose 16:9 or 9:16.');
    rwJpeg(media);
    return {cents:kind==='turbo'?25:60, seconds:5, model:kind==='turbo'?'gen4_turbo':'gen4.5'};
  }
  rwCheck(['repair','repair4k','hdr'].includes(kind),'Unsupported video operation.');
  const {seconds,pixels}=rwVideo(media,kind==='repair');
  if(kind==='repair')return {cents:28*seconds, seconds, model:'aleph2'};
  if(kind==='repair4k')return {cents:90*seconds, seconds, model:'happywan_prime'};
  return {cents:(pixels>4000000?40:20)*seconds, seconds, model:'ruby'};
}

const rwUUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function rwURL(v) {
  const u=new URL(v);
  rwCheck(u.protocol==='https:' && !u.username && !u.password && !u.port &&
    /\.(runwayml\.com|runway\.com|amazonaws\.com|cloudfront\.net|r2\.cloudflarestorage\.com)$/.test(u.hostname),
    'Runway media location could not be verified.');
  return u.href;
}
async function rwApi(path,key,body) {
  rwCheck(typeof key==='string' && key.trim(),'Runway Developer access is not configured.');
  const headers={Authorization:'Bearer '+key,'X-Runway-Version':'2024-11-06'};
  if(body) headers['Content-Type']='application/json';
  if(body && path!=='uploads') headers['X-Runway-Tags']='korlix-video341';
  const r=await fetch('https://api.dev.runwayml.com/v1/'+path,{
    method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(30000),redirect:'error'
  });
  rwCheck(r.ok,'Runway request did not complete ('+r.status+').');
  return r.json();
}
async function rwInput(b,image,key) {
  if(b.length<=3300000) {
    let s='';
    for(let i=0;i<b.length;i+=16384)s+=String.fromCharCode(...b.subarray(i,i+16384));
    return (image?'data:image/jpeg;base64,':'data:video/mp4;base64,')+btoa(s);
  }
  const filename='studio.mp4';
  const {uploadUrl,fields,runwayUri}=await rwApi('uploads',key,{filename,type:'ephemeral'});
  rwCheck(/^runway:\/\/.{4,4991}$/.test(runwayUri) && fields && typeof fields==='object','No temporary storage available.');
  const form=new FormData();
  for(const [k,v] of Object.entries(fields)) form.append(k,v);
  form.append('file',new Blob([b],{type:'video/mp4'}),filename);
  // Never forward bearer credentials to the upload host.
  const r=await fetch(rwURL(uploadUrl),{method:'POST',body:form,signal:AbortSignal.timeout(30000),redirect:'error'});
  rwCheck(r.ok,'Temporary upload did not complete.');
  return runwayUri;
}
export async function submitVideo(input,key) {
  const {model}=quoteVideo(input);
  const {kind,media,ratio,prompt}=input, image=kind==='turbo'||kind==='cinema';
  const uri=await rwInput(media,image,key);
  let path='video_to_video', body;
  if(image) {
    path='image_to_video';
    body={model,promptImage:uri,promptText:prompt,ratio:ratio==='9:16'?'720:1280':'1280:720',duration:5};
  } else if(kind==='hdr') {
    path='video_to_hdr'; body={model,videoUri:uri,outputFormat:'hdr10'};
  } else if(kind==='repair4k'){
    body={model,promptVideo:uri,promptText:prompt,mode:'edit',ratio:'auto_4k',dynamicRange:'hdr',audio:false};
  } else {
    body={model,videoUri:uri,promptText:prompt};
  }
  const {id}=await rwApi(path,key,body);
  rwCheck(rwUUID.test(id),'Runway did not confirm a task ID. Check the receipt before another submission.');
  return id;
}
export async function pollVideo(taskId,key) {
  rwCheck(rwUUID.test(taskId),'Invalid Runway receipt.');
  const task=await rwApi('tasks/'+taskId,key);
  rwCheck(task.id===taskId,'Runway receipt mismatch.');
  const billed=task.cost?.credits;
  const receipt=Number.isSafeInteger(billed)&&billed>=0?{chargedCents:billed}:{};
  if(task.status==='SUCCEEDED')return {status:'done',url:rwURL(task.output?.[0]),...receipt};
  if(task.status==='FAILED'||task.status==='CANCELLED')return {status:'failed',...receipt};
  rwCheck(['PENDING','RUNNING','THROTTLED'].includes(task.status),'Unrecognized Runway status.');
  return {status:'pending'};
}
