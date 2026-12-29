import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {check,rpc,uuid} from './feed.mjs';
const run=promisify(execFile);
export const maxBytes=50*1024*1024, bucketName='korlix-social-videos';
export const lowPath=path=>path+'.social35-low.mp4';
export const extraCleanup=paths=>[...new Set([...paths,...paths.filter(p=>/\.mp4$/i.test(p)&&!p.endsWith('.social35-low.mp4')).map(lowPath)])];
export async function playback(db,actor,{id,quality='hd'}){
 check(uuid(id)&&['low','hd'].includes(quality));
 const {path}=await rpc(db,'korlix_social_discover_v1',actor,'video_link',{id});
 check(typeof path==='string'&&path&&!path.startsWith('owner35/'),404,'Video unavailable.');
 const b=db.storage.from(bucketName);
 if(quality==='low'){
    const low=await b.createSignedUrl(lowPath(path),90);
    if(!low.error&&low.data?.signedUrl)return {url:low.data.signedUrl,quality:'low'};
    // A legacy video may have no small rendition. Do not switch up silently.
    return {quality:'unavailable',url:null,available:'hd'};
 }
 const normal=await b.createSignedUrl(path,90);
 check(!normal.error&&normal.data?.signedUrl,503,'Playback is temporarily unavailable.');
 return {url:normal.data.signedUrl,quality:'hd'};
}
export async function render(bytes){
 check(bytes?.length>12&&bytes.length<=maxBytes,400,'Choose a clip below 50 MiB.');
 check(bytes.toString('ascii',4,8)==='ftyp'||bytes.subarray(0,4).toString('hex')==='1a45dfa3',400,'Choose MP4, MOV, or WebM.');
 const dir=await mkdtemp(join(tmpdir(),'k35-'));
 const src=join(dir,'in'),hd=join(dir,'hd.mp4'),low=join(dir,'low.mp4'),cover=join(dir,'poster.jpg');
 const flags=['-v','error','-max_alloc','134217728','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm'];
 try {
   await writeFile(src,bytes,{mode:0o600});
   const probe=async file=>JSON.parse((await run('ffprobe',[...flags,'-show_format','-show_streams','-of','json',file],{timeout:15000,maxBuffer:1024*1024})).stdout);
   const info=await probe(src),v=info.streams.find(x=>x.codec_type==='video'),duration=Number(info.format.duration);
   check(v&&v.width&&v.height&&v.width*v.height<=9000000&&Number.isFinite(duration)&&duration>=.5&&duration<=60,400,'Choose a clip up to 60 seconds and 4K.');
   const encode=async(file,major,minor,peak,quality,fps,audio)=>{
     const fit="scale=w='min(iw,if(gte(iw,ih),"+major+","+minor+"))':h='min(ih,if(gte(iw,ih),"+minor+","+major+"))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
     await run('ffmpeg',[...flags,'-nostdin','-filter_threads','2','-threads','2','-i',src,'-map','0:v:0','-map','0:a:0?','-sn','-dn','-map_metadata','-1','-map_chapters','-1','-t','60',
        '-vf',fit,'-r',String(fps),'-c:v','libx264','-preset','veryfast','-crf',String(quality),'-maxrate',peak+'k','-bufsize',peak*2+'k','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-b:a',audio+'k','-ac','2','-movflags','+faststart',file],{timeout:130000,maxBuffer:1024*1024});
     const final=await probe(file);
     const video=final.streams.find(x=>x.codec_type==='video');
     check(video&&video.width<=major&&video.height<=major&&Math.min(video.width,video.height)<=minor&&Math.abs(Number(final.format.duration)-duration)<.4,400,'The prepared clip was incomplete.');
     return readFile(file);
   };
   const video=await encode(hd,1280,720,3500,23,30,96);
   const small=await encode(low,640,360,550,29,24,64);
   await run('ffmpeg',['-v','error','-nostdin','-threads','2','-filter_threads','2','-ss',String(Math.min(.25,duration/4)),'-i',hd,'-frames:v','1','-vf',"scale=w='min(iw,384)':h='min(ih,384)':force_original_aspect_ratio=decrease:force_divisible_by=2",'-q:v','5','-map_metadata','-1',cover],{timeout:15000,maxBuffer:1024*1024});
   const thumbnail=await readFile(cover);
   check(video.length>0&&small.length>0&&thumbnail.length>0&&thumbnail.length<=1048576&&video.length+small.length+thumbnail.length<maxBytes,400,'Choose a smaller clip.');
   return {video,small,thumbnail,duration_ms:Math.round(duration*1000)};
 }catch(e){
   if(e.social35)throw e;
   check(false,400,'The recording could not be processed. Try a shorter MP4, WebM or MOV.');
 }finally{await rm(dir,{recursive:true,force:true})}
}
