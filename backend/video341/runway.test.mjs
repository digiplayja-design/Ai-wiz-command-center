import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {quoteVideo,submitVideo,pollVideo} from './runway.mjs';

const id='17f20503-6c24-4c16-946b-35dbbce2af2f', key='local-test-stub',prompt='Sweep from left to right.';
const dir=mkdtempSync(join(tmpdir(),'studio341-runway-'));
function synthetic(name,size,duration,audio=false) {
  const video=name.endsWith('.mp4');
  const path=join(dir,name);
  execFileSync('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i','color=blue:s='+size+':r=24:d='+duration,...(audio?['-f','lavfi','-i','anullsrc=d='+duration,'-c:a','aac']:[]),...(video?['-c:v','libx264','-threads','2','-preset',audio?'veryfast':'ultrafast']:['-frames:v','1','-threads','1']),path]);
  return readFileSync(path);
}
let jpeg,mp4,uhd,padded,tooLong;
try{
  jpeg=synthetic('frame.jpg','1280x720',1);
  mp4=synthetic('clip.mp4','640x360',2.5,true);
  uhd=synthetic('uhd.mp4','3840x2160',2);
  tooLong=synthetic('long.mp4','640x360',11);
  const free=Buffer.alloc(3400000);free.writeUInt32BE(free.length);free.write('free',4);
  padded=Buffer.concat([uhd,free]);
}finally{rmSync(dir,{recursive:true,force:true});}
const item=(kind,media=mp4)=>({kind,media,prompt,ratio:'16:9',duration:1,model:'ignored'});
const reply=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
const stub=(t,f)=>t.mock.method(globalThis,'fetch',f);
test('fixed quotes and authoritative media-derived ceil quotes',()=>{
  for (const [kind,src,model,seconds,cents] of [
    ['turbo',jpeg,'gen4_turbo',5,25],['cinema',jpeg,'gen4.5',5,60],
    ['hdr',mp4,'ruby',3,60],['repair',mp4,'aleph2',3,84],
    ['hdr',uhd,'ruby',2,80],['repair4k',uhd,'happywan_prime',2,180]
  ])assert.deepEqual(quoteVideo(item(kind,src)),{model,seconds,cents});
});
test('malformed, mistyped, oversized and unsupported inputs stop before transport',async t=>{
  const spy=stub(t,()=>{throw Error('unexpected request')});
  const changed=Buffer.from(mp4);changed.writeUInt32BE(1,changed.indexOf('mvhd')+16);
  const fake=Buffer.from(uhd);fake.writeUInt16BE(1072,fake.lastIndexOf('avc1')+28);
  const delayed=Buffer.from(mp4);assert.ok(delayed.indexOf('ctts')>0);delayed.writeUInt32BE(9000000,delayed.indexOf('ctts')+16);
  for(const data of [item('hdr',delayed),item('hdr',fake),item('repair',changed),item('cinema',mp4),item('hdr',jpeg),item('repair',uhd),item('hdr',tooLong),
    item('repair',mp4.subarray(0,500)),item('hdr',Buffer.alloc(12582913)),item('turbo',Buffer.alloc(2097153)),
    item('unknown'),{...item('repair'),prompt:''},{...item('turbo',jpeg),ratio:'4:5'}]){
    await assert.rejects(submitVideo(data,key));
  }
  assert.equal(spy.mock.callCount(),0);
});
test('exact API shapes and no request passthrough',async t=>{
  const requests=[];
  stub(t,(url,init)=>{
    assert.equal(init.headers.Authorization,'Bearer '+key);
    assert.equal(init.headers['X-Runway-Version'],'2024-11-06');
    assert.equal(init.method,'POST');
    assert.equal(init.redirect,'error');
    requests.push([url.split('/').at(-1),JSON.parse(init.body)]);
    return reply({id});
  });
  for(const kind of ['turbo','cinema','repair','repair4k','hdr']){
    assert.equal(await submitVideo(item(kind,kind==='turbo'||kind==='cinema'?jpeg:mp4),key),id);
  }
  const frame='data:image/jpeg;base64,'+jpeg.toString('base64'),video='data:video/mp4;base64,'+mp4.toString('base64');
  assert.deepEqual(requests,[
    ['image_to_video',{model:'gen4_turbo',promptImage:frame,promptText:prompt,ratio:'1280:720',duration:5}],
    ['image_to_video',{model:'gen4.5',promptImage:frame,promptText:prompt,ratio:'1280:720',duration:5}],
    ['video_to_video',{model:'aleph2',videoUri:video,promptText:prompt}],
    ['video_to_video',{model:'happywan_prime',promptVideo:video,promptText:prompt,mode:'edit',ratio:'auto_4k',dynamicRange:'hdr',audio:false}],
    ['video_to_hdr',{model:'ruby',videoUri:video,outputFormat:'hdr10'}]
  ]);
});
test('large file sent only by temporary upload, bearer never forwarded',async t=>{
  const upload='https://assets.s3.us-east-1.amazonaws.com/upload';
  const spy=stub(t,(url,init)=>{
    if(url.endsWith('/uploads'))return reply({uploadUrl:upload,fields:{policy:'example'},runwayUri:'runway://temporary'});
    if(url===upload){
      assert.equal(init.headers,undefined);
      assert.equal(init.body.get('file').size,padded.length);
      assert.equal(init.body.get('policy'),'example');
      return new Response(null,{status:204});
    }
    assert.equal(JSON.parse(init.body).videoUri,'runway://temporary');
    return reply({id});
  });
  assert.equal(await submitVideo(item('hdr',padded),key),id);
  assert.equal(spy.mock.callCount(),3);
});
test('one provider request, no retries even when outcome uncertain',async t=>{
  const spy=stub(t,()=>new Response('untrusted detail',{status:503}));
  await assert.rejects(submitVideo(item('repair'),key),/503/);
  assert.equal(spy.mock.callCount(),1);
});
test('GET-only polling yields terminal receipt, validates task and media origin',async t=>{
  let task;
  stub(t,(url,init)=>{
    assert.equal(url,'https://api.dev.runwayml.com/v1/tasks/'+id);
    assert.equal(init.method,'GET');
    return reply({id,...task});
  });
  for(const status of ['THROTTLED','PENDING','RUNNING']){
    task={status};assert.deepEqual(await pollVideo(id,key),{status:'pending'});
  }
  const url='https://example.cloudfront.net/out.mp4';
  task={status:'SUCCEEDED',output:[url],cost:{credits:73}};
  assert.deepEqual(await pollVideo(id,key),{status:'done',url,chargedCents:73});
  task={status:'FAILED',cost:{credits:0}};
  assert.deepEqual(await pollVideo(id,key),{status:'failed',chargedCents:0});
  task={status:'SUCCEEDED',output:['https://invalid.example/']};
  await assert.rejects(pollVideo(id,key));
  task={id:'nonmatching',status:'CANCELLED'};
  await assert.rejects(pollVideo(id,key));
});
