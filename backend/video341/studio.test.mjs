// No real network calls or accounts. The mock ledger has the same operation
// boundaries as the server RPCs. Database policies are tested separately.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {serve,price,gate,installStudio341} from './studio.mjs';

const origin='https://www.korlixdeveloper.com';
const bearer='Bearer '+'t'.repeat(32), device='a'.repeat(64);
const actor=randomUUID(), session=randomUUID(), owner={actor,session,device,enabled:true};
const project=randomUUID(), id=randomUUID(), task=randomUUID();
const ai='https://api.openai.com/v1/', video='https://api.dev.runwayml.com/v1/';
const json=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
const enc=x=>x.toString('base64');
// Synthetic 480x270 blue frame with the middle zero run compressed.
const jpeg='/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMQD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABwEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgBDgHgAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AjgDf0s'+'A'.repeat(1017)+'B/9k=';
function wav(seconds=1) {
  const b=Buffer.alloc(44+seconds*32000);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);
  b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;
}
const base={project,id,context:{v:1,from:1,to:2}};
const audio={...base,kind:'transcribe',media:enc(wav())};
const photos={...base,kind:'analyze',frames:[jpeg,jpeg],prompt:'Compare these frames.'};
const shot={...base,kind:'turbo',ratio:'16:9',media:jpeg,prompt:'Slow zoom.'};
function mock(t,handler=()=>{throw Error('Unexpected network call')}) {
  const env={SUPABASE_URL:'https://db.invalid',SUPABASE_ANON_KEY:'anon-stub',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_stub',
    KORLIX_VIDEO341_RUNWAY_KEY:'video-stub',RUNWAYML_API_SECRET:'',RUNWAY_API_KEY:'',OPENAI_API_KEY:'ai-stub'};
  for(const [k,v] of Object.entries(env)){
    const saved=process.env[k]; process.env[k]=v;
    t.after(()=>{if(saved===undefined)delete process.env[k];else process.env[k]=saved});
  }
  return t.mock.method(globalThis,'fetch',handler);
}
function ledger(overrides={}) {
  const calls=[];
  const call=async(name,args)=>{
    assert.equal(name,'ledger');
    const {o,sid341,device341,op,packet}=args;
    assert.deepEqual([o,sid341,device341],[actor,session,device]);
    calls.push({op,packet});
    if(Object.hasOwn(overrides,op))return overrides[op](packet,args);
    if(op==='list')return {held:0,ceiling:2000,jobs:[]};
    if(op==='reserve'||op==='finish')return {ok:true};
    throw Error('Unexpected database operation '+op);
  };
  return {calls,run:(data,auth=owner)=>serve(data,auth,call)};
}
async function approved(run,data) {
  const {hash,cents}=await run({...data,op:'quote'});
  return {...data,hash,cents,approved:true,op:'submit'};
}

test('gate refuses foreign origins and incomplete identity before any RPC',async t=>{
  const fetch=mock(t);
  for(const args of [['https://example.invalid',bearer,device],[origin+'.invalid',bearer,device],
      [origin,'Bearer short',device],[origin,bearer,'short'],[origin,undefined,device]]){
    await assert.rejects(gate(...args),/access/);
  }
  assert.equal(fetch.mock.callCount(),0);
});
test('gate sends user token only to the gate RPC and fails closed on missing owner or session',async t=>{
  let answer;
  const fetch=mock(t,()=>json(answer));
  for(const value of [null,{actor},{session},{actor,session:'invalid'},{session,actor:'invalid'}]){
    answer=value;await assert.rejects(gate(origin,bearer,device),/access/);
  }
  answer={actor,session,enabled:'true'};
  assert.deepEqual(await gate(origin,bearer,device),{...owner,enabled:false});
  answer={actor,session,enabled:true};
  assert.deepEqual(await gate(origin,bearer,device),owner);
  const [url,req]=fetch.mock.calls.at(-1).arguments;
  assert.equal(url,'https://db.invalid/rest/v1/rpc/korlix_video341_gate');
  assert.equal(req.headers.apikey,'anon-stub');
  assert.equal(req.headers.authorization,bearer);
  assert.deepEqual(JSON.parse(req.body),{device341:device});
  assert.equal(req.redirect,'error');
});
test('route authenticates before body parsing and keeps responses private',async t=>{
  let steps,parses=0,allowed=false;
  const fetch=mock(t,url=>url.endsWith('_gate')?json(allowed?owner:null):json({held:0,ceiling:2000,jobs:[]}));
  installStudio341({post:(path,...handlers)=>{assert.equal(path,'/api/studio341');steps=handlers}},
    {json:opts=>{assert.equal(opts.inflate,false);return (req,res,next)=>{parses++;next()}}});
  const invoke=async()=>{
    const res={locals:{},code:200,set(k,v){this[k]=v},status(n){this.code=n;return this},json(x){this.output=x}};
    const req={body:{op:'list',project},get:k=>({origin,authorization:bearer,'x-korlix-device':device})[k]};
    for(const step of steps){let next=false;await step(req,res,()=>{next=true});if(!next)break}
    assert.equal(res['Cache-Control'],'private, no-store');
    return res;
  };
  const denied=await invoke();
  assert.equal(denied.code,403);assert.deepEqual(denied.output,{error:'access'});assert.equal(parses,0);
  allowed=true;
  const accepted=await invoke();
  assert.equal(accepted.code,200);assert.equal(parses,1);
  assert.deepEqual(accepted.output,{enabled:true,ai:true,video:true,held:0,ceiling:2000,jobs:[]});
  const [url,init]=fetch.mock.calls.at(-1).arguments;
  assert.equal(url,'https://db.invalid/rest/v1/rpc/korlix_video341_ledger');
  assert.equal(init.headers.apikey,'sb_secret_stub');
  assert.equal(init.headers.authorization,undefined);
  const payload=JSON.parse(init.body);
  assert.deepEqual(payload,{o:actor,sid341:session,device341:device,project341:project,op:'list',packet:{}});
});
test('price derives speech length, channels, frame count and media type from actual bytes',()=>{
  for(const n of [.25,1,60]){
    const r=price({...audio,media:enc(wav(n)),seconds:99,cents:0});
    assert.deepEqual([r.model,r.cents,r.seconds],['gpt-transcribe',1,n]);
  }
  for(const n of [2,8]){
    const r=price({...photos,frames:Array(n).fill(jpeg)});
    assert.deepEqual([r.model,r.cents,r.frames.length],['gpt-5.4-mini',3,n]);
  }
  assert.equal(price(shot).cents,25);
  assert.equal(price({...shot,kind:'cinema'}).cents,60);
  const stereo=wav();stereo.writeUInt16LE(2,22);
  const wrongRate=wav();wrongRate.writeUInt32LE(22050,24);
  const wrongLength=wav();wrongLength.writeUInt32LE(0,40);
  for(const media of [enc(wav(.1)),enc(wav(61)),enc(stereo),enc(wrongRate),enc(wrongLength),jpeg,audio.media+' ']){
    assert.throws(()=>price({...audio,media}));
  }
  const huge=Buffer.from(jpeg,'base64');huge.writeUInt16BE(513,huge.indexOf(Buffer.from([255,192]))+7);
  for(const frames of [[jpeg],Array(9).fill(jpeg),[jpeg,audio.media],[enc(huge),jpeg],[jpeg,enc(Buffer.alloc(125000))]]){
    assert.throws(()=>price({...photos,frames}));
  }
  assert.throws(()=>price({...shot,kind:'unpriced'}));
});
test('missing keys, suspended permission, invalid context and ledger denial prevent admission',async t=>{
  const fetch=mock(t),{run,calls}=ledger();
  await assert.rejects(run({...audio,op:'quote'},{...owner,enabled:false}),/paused/);
  await assert.rejects(run({...audio,op:'quote',context:{long:'x'.repeat(501)}}),/input/);
  process.env.OPENAI_API_KEY='';process.env.KORLIX_VIDEO341_RUNWAY_KEY='';
  await assert.rejects(run({...audio,op:'quote'}),/aiKey/);
  await assert.rejects(run({...shot,op:'quote'}),/videoKey/);
  assert.equal(calls.length,0);
  await assert.rejects(ledger({list:()=>null}).run({project,op:'list'}),/access/);
  assert.equal(fetch.mock.callCount(),0);
});
test('quote binds identity, operation, edit context, frames, prompt, ratio and media to approval',async t=>{
  const fetch=mock(t),{run,calls}=ledger();
  const signed=await approved(run,shot);
  for(const patch of [{approved:false},{approved:1},{id:randomUUID()},{project:randomUUID()},{cents:0},
    {hash:'0'.repeat(64)},{context:{v:2}},{ratio:'9:16'},{prompt:'New request'},{kind:'cinema',cents:60}]){
    await assert.rejects(run({...signed,...patch}),/changed/);
  }
  const speech=await approved(run,audio);
  await assert.rejects(run({...speech,media:enc(wav(2))}),/changed/);
  const analysis=await approved(run,photos);
  await assert.rejects(run({...analysis,frames:[jpeg,jpeg,jpeg]}),/changed/);
  assert.ok(calls.every(c=>c.op==='list'));assert.equal(fetch.mock.callCount(),0);
});
test('quote cap and reserve cap, rate, pause and duplicate errors stop all provider traffic',async t=>{
  const fetch=mock(t);
  await assert.rejects(ledger({list:()=>({held:1976,ceiling:2000})}).run({...shot,op:'quote'}),/budget/);
  for(const error of ['budget','limit','paused','duplicate']){
    const {run,calls}=ledger({list:()=>({held:1975,ceiling:2000}),reserve:()=>({error})});
    await assert.rejects(run(await approved(run,shot)),new RegExp(error));
    assert.deepEqual(calls.map(x=>x.op),['list','reserve']);
  }
  assert.equal(fetch.mock.callCount(),0);
});
test('same-ID race makes one paid submission and never stores media in reservation',async t=>{
  const fetch=mock(t,()=>json({text:'   two words   '}));
  let reserved=false;
  const {run,calls}=ledger({reserve:()=>{if(reserved)return {error:'duplicate'};reserved=true;return {ok:true}}});
  const request=await approved(run,audio);
  const pair=await Promise.allSettled([run(request),run(request)]);
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1);
  assert.match(pair.find(x=>x.status==='rejected').reason.message,/duplicate/);
  assert.equal(fetch.mock.callCount(),1);
  const [url,init]=fetch.mock.calls[0].arguments;
  assert.equal(url,ai+'audio/transcriptions');assert.equal(init.headers.Authorization,'Bearer ai-stub');
  assert.equal(init.body.get('model'),'gpt-transcribe');
  assert.deepEqual(Buffer.from(await init.body.get('file').arrayBuffer()),wav());
  assert.deepEqual(calls.find(x=>x.op==='reserve').packet,{id,kind:'transcribe',model:'gpt-transcribe',cents:1,context:base.context});
  assert.deepEqual(calls.at(-1).packet,{id,status:'done',result:{text:'two words'}});
});
test('analysis requests use low detail samples, bounded output, storage disabled and extract only text',async t=>{
  const fetch=mock(t,()=>json({status:'completed',output:[{type:'reasoning'},{content:[{type:'output_text',text:'Compare shots 1 and 2.'}]}]}));
  const {run,calls}=ledger();
  assert.deepEqual(await run(await approved(run,photos)),{status:'done',id});
  const [url,init]=fetch.mock.calls[0].arguments;
  const payload=JSON.parse(init.body);
  assert.equal(url,ai+'responses');assert.equal(payload.store,false);
  assert.ok(payload.max_output_tokens<=800);
  assert.equal(payload.input[0].content.length,3);
  assert.ok(payload.input[0].content.slice(1).every(x=>x.detail==='low'&&x.image_url==='data:image/jpeg;base64,'+jpeg));
  assert.deepEqual(calls.at(-1).packet.result,{text:'Compare shots 1 and 2.'});
});
test('error, timeout and incomplete outputs never auto-retry or leak response text',async t=>{
  let answer;
  const fetch=mock(t,()=>answer());
  for(const [response,status] of [[()=>new Response('service details',{status:429}),'failed'],
    [()=>json({text:'partial',status:'incomplete'}),'failed'],[()=>json({text:'  '}),'failed'],
    [()=>{throw Error('transport disconnected')},'unknown']]){
    answer=response;
    const before=fetch.mock.callCount(),{run,calls}=ledger();
    assert.deepEqual(await run(await approved(run,audio)),{status,id});
    assert.equal(fetch.mock.callCount(),before+1);
    assert.equal(calls.at(-1).op,status==='failed'?'finish':'reserve');
  }
});
test('receipt loss retries the ledger write only and retains an unknown hold on repeated failure',async t=>{
  const fetch=mock(t,()=>json({id:task}));
  for(const persistent of [false,true]){
    let writes=0;
    const {run,calls}=ledger({finish:()=>{if(++writes===1||persistent)throw Error('db');return {ok:true}}});
    const before=fetch.mock.callCount();
    assert.deepEqual(await run(await approved(run,shot)),{id,status:persistent?'unknown':'pending'});
    assert.equal(fetch.mock.callCount(),before+1);
    assert.deepEqual(calls.map(x=>x.op),['list','reserve','finish','finish']);
    assert.deepEqual(calls.at(-1).packet,{id,status:'pending',task});
  }
});
test('reconnect uses only the saved provider task, updates receipt and refreshes private download',async t=>{
  let state='pending',status='RUNNING';
  const url='https://test.cloudfront.net/signed-output.mp4';
  const bytes=Buffer.from('000000146674797069736f6d0000000069736f6d','hex');
  const fetch=mock(t,target=>target===url?new Response(bytes):json({id:task,status,output:[url],cost:{credits:25}}));
  const {run,calls}=ledger({job:()=>({task,kind:'turbo',status:state}),finish:packet=>{state=packet.status;return {ok:true}}});
  const input={project,id,op:'poll',task:randomUUID(),url:'https://unused.invalid/'};
  assert.deepEqual(await run(input),{status:'pending'});
  status='SUCCEEDED';
  assert.deepEqual(await run(input),{status:'done'});
  assert.deepEqual(calls.at(-1).packet,{id,status:'done',task,billed:25});
  assert.deepEqual(await run({...input,op:'download'}),{media:enc(bytes)});
  assert.equal(fetch.mock.callCount(),4);
  for(const call of fetch.mock.calls.slice(0,3)){
    const [target,init]=call.arguments;
    assert.equal(target,video+'tasks/'+task);assert.equal(init.method,'GET');
  }
  const [target,init]=fetch.mock.calls[3].arguments;
  assert.equal(target,url);assert.equal(init.headers,undefined);assert.equal(init.redirect,'error');
  assert.equal(calls.filter(c=>c.op==='finish').length,1);
});
test('foreign, unknown and ineligible receipts cannot fetch provider assets',async t=>{
  const fetch=mock(t);
  for(const job of [null,{status:'unknown',kind:'turbo',task},{status:'pending',kind:'transcribe',task},
     {status:'pending',kind:'turbo',task:null},{status:'failed',kind:'turbo',task}]){
    await assert.rejects(ledger({job:()=>job}).run({project,id,op:'download'}),/receipt|access/);
  }
  assert.equal(fetch.mock.callCount(),0);
});
test('oversized or malformed result never leaves download route',async t=>{
  const url='https://test.cloudfront.net/signed-output.mp4';
  let response;
  mock(t,target=>target===url?response:json({id:task,status:'SUCCEEDED',output:[url]}));
  const {run}=ledger({job:()=>({task,kind:'turbo',status:'done'})});
  for(response of [new Response('invalid media'),new Response('short',{headers:{'Content-Length':String(49*1048576)}})]){
    await assert.rejects(run({project,id,op:'download'}),/download/);
  }
});
test('review operations carry opaque bounded payloads and isolate project reads and removal',async t=>{
  const fetch=mock(t), payload=enc(Buffer.alloc(90,2));
  let saved;
  const {run,calls}=ledger({
    'review-save':packet=>{if(saved)return {ok:false};saved=packet.payload;return {ok:true}},
    'review-list':()=>({items:[{id}]}),
    'review-read':(_,args)=>args.project341===project&&saved?{payload:saved}:null,
    'review-remove':()=>{saved=null;return {ok:true}},
    clearText:()=>({ok:true})
  });
  const data={project,id,op:'review-save',payload,extra:'ignored'};
  for(const bad of ['bad data',enc(Buffer.alloc(28)),enc(Buffer.alloc(4*1048576+29))]){
    await assert.rejects(run({...data,payload:bad}),/input/);
  }
  assert.equal(calls.length,0);
  assert.deepEqual(await run(data),{ok:true});assert.deepEqual(calls[0].packet,{id,payload});
  await assert.rejects(run(data),/duplicate/);
  assert.deepEqual(await run({project,op:'review-list'}),{items:[{id}]});
  assert.deepEqual(await run({...data,op:'review-read'}),{payload});
  await assert.rejects(run({...data,project:randomUUID(),op:'review-read'}),/access/);
  await run({...data,op:'review-remove'});
  await assert.rejects(run({...data,op:'review-read'}),/access/);
  await run({...data,op:'clearText'});
  assert.deepEqual(calls.at(-1).packet,{id});
  await assert.rejects(ledger({'review-save':()=>({error:'storage'})}).run(data),/storage/);
  assert.equal(fetch.mock.callCount(),0);
});
