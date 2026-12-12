import test from 'node:test';
import assert from 'node:assert/strict';
import {connectLive,closeLive,requestedDuplex,createHubLiveCalls,LIVE_MODEL,LIVE_PROTOCOL} from '../voice/gpt_live.mjs';
import quality from '../chat_quality.cjs';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {BRAIN_PROFILES, matchesBrainModel} from '../brain_voice/models.mjs';
const policy = createRequire(import.meta.url)('../korlix_astra.cjs');
const developer = '11111111-1111-4111-8111-111111111111';
const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 AB:CD\r\n';
const sdpAnswer = 'v=0\r\nm=audio 9\r\n';

test('GPT-Live is an explicit, separate conversation channel',()=>{
  const headers={'x-korlix-voice-engine':LIVE_MODEL};
  assert(!requestedDuplex({headers:{},body:{voiceEngine:LIVE_MODEL}}));
  assert(requestedDuplex({headers}));
  assert(requestedDuplex({headers:{...headers,'x-korlix-brain-voice':LIVE_PROTOCOL}}));
  for(const extra of [{'x-korlix-app':'korlix_brain'},{'x-korlix-rici-avatar':'1'},
    {'x-korlix-live-convo-agent':'crm'},{'x-korlix-brain-voice':'rici-live-v1'}])
    assert.throws(()=>requestedDuplex({headers:{...headers,...extra}}));
  assert.throws(()=>requestedDuplex({headers,query:{agent:'training'}}));
});

test('WebRTC uses a server-defined session, forwards only the SDP and hangs up by Live ID',async()=>{
  const calls=[];
  const fetchImpl=async(url,opts)=>{
    calls.push({url,opts});
    if(url.endsWith('/hangup'))return new Response(null,{status:204});
    return Response.json({session:{id:'live_123',extra:'private'},transport:{type:'webrtc',sdp:sdpAnswer}},{status:201});
  };
  const args={apiKey:'offline',safetyIdentifier:'safe-id',fetchImpl};
  await assert.rejects(connectLive({...args,sdp:'bad'}));
  assert.equal(calls.length,0);
  const result=await connectLive({...args,sdp:offer});
  assert.deepEqual(result,{id:'live_123',sdp:sdpAnswer});
  assert.equal(calls[0].url,'https://api.openai.com/v1/live/sessions');
  const {session,transport}=JSON.parse(calls[0].opts.body);
  assert.deepEqual(transport,{type:'webrtc',sdp:offer});
  assert.equal(session.model,'gpt-live-1.1');assert.equal(session.store,false);
  assert.equal(session.audio.output.voice,'marin');
  assert.equal(session.delegation.responses.model,'gpt-6.2-sol');
  assert.equal(session.delegation.responses.tools,undefined);
  assert.match(session.instructions,/Ree-see/);
  await assert.rejects(closeLive('../bad','offline',fetchImpl));
  await closeLive(result.id,'offline',fetchImpl);
  assert.equal(calls[1].url,'https://api.openai.com/v1/live/sessions/live_123/hangup');
});

test('bad Live answers are closed and errors do not expose provider details',async()=>{
  let stopped=false;
  const fetchImpl=async url=>{
    if (url.endsWith('/hangup')) {stopped=true;return new Response(null,{status:404});}
    return Response.json({session:{id:'live_bad'},transport:{type:'webrtc',sdp:'private'}});
  };
  await assert.rejects(connectLive({apiKey:'offline',fetchImpl,sdp:offer}),/temporarily unavailable/);
  assert(stopped);
});

test('Hub call binding respects ownership, retries failed hangups and enforces the time cap',async()=>{
  const rows=[],calls=[];let time=0,blocked=true;
  const database={from(name){
    assert.equal(name,'korlix_gpt_live_calls');
    let matching=rows.slice(),values,remove=false;
    return {
      insert(row){rows.push({...row,last_seen_at:new Date(time).toISOString()});return {};},
      update(payload){values=payload;return this;},
      delete(){remove=true;return this;},
      select(){return this;},
      eq(k,v){matching=matching.filter(row=>row[k]===v);return this;},
      gt(k,v){matching=matching.filter(row=>row[k]>v);return this;},
      maybeSingle(){if(values&&matching[0])Object.assign(matching[0],values);return {data:matching[0]};},
      or(filter){assert.match(filter,/expires_at\.lte\..+last_seen_at\.lte\./);
        matching=matching.filter(row=>Date.parse(row.expires_at)<=time || Date.parse(row.last_seen_at)<=time-45000);return this;},
      limit(){return {data:matching};},
      then(ok){if(remove)for(const row of matching)rows.splice(rows.indexOf(row),1);ok({});},
    };
  }};
  const lease=createHubLiveCalls({database,clock:()=>time,apiKey:()=> 'offline',autoStart:false,
    fetchImpl:async url=>{calls.push(url);return new Response(null,{status:blocked?503:204});}});
  const binding={sessionId:'hub-session',userId:developer,limits:{maxSessionSeconds:300},maxSeconds:30};
  await lease.start(binding,'live_test');
  await assert.rejects(lease.report('other',binding.sessionId,false));
  await lease.report('other',binding.sessionId,true);
  time=10000;await lease.report(developer,binding.sessionId,false);
  await lease.tick();assert.equal(calls.length,0);
  time=30000;await lease.tick();assert.equal(calls.length,1);assert.equal(rows.length,1);
  blocked=false;await lease.tick();assert.equal(calls.length,2);assert.equal(rows.length,0);
  await lease.start({...binding,maxSeconds:300},'live_abandoned');
  time+=46000;await lease.tick();assert.equal(rows.length,0);
  await lease.start(binding,'live_final');await lease.report(developer,binding.sessionId,true);
  assert.equal(rows.length,0);
});

test('model discovery filters the project list and never calls inference',async()=>{
  const models=[...Object.values(quality.CHAT_MODELS),quality.IMAGE_MODEL,'gpt-live-1.1','gpt-realtime-2.1'];
  const access=await quality.probeCatalogAccess({models,apiKey:'offline',fetchImpl:async(url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/models');assert(!opts.body);
    return Response.json({data:[...models.slice(1),'private-project-model'].map(id=>({id,object:'model'}))});
  }});
  assert.deepEqual(Object.keys(access),models);assert.equal(access[models[0]],'unverified');
  assert.equal(access[models[1]],'visible');
  for (const profile of BRAIN_PROFILES.filter(x=>!x.live).slice(0,4)){
    assert.equal(profile.model,quality.chatModelFor(profile.family));
    assert.equal(profile.effort,'max');
    assert(matchesBrainModel(profile.model+'-2026-12-10',profile.model));
    assert(!matchesBrainModel(profile.model+'-other',profile.model));
  }
});

test('a mismatched provider response cannot be reported as a selected model',async()=>{
  const client={responses:{create:async()=>({status:'completed',model:'gpt-6-luna',output_text:'wrong'})}};
  await assert.rejects(policy.createTextResponse(client,{model:quality.CHAT_MODEL,input:'hi'}),/not verified/);
});

test('Camera Ask and hub attachments use the chosen model without storing images at the provider',async()=>{
  const source=readFileSync(new URL('../server.js',import.meta.url),'utf8');
  const start=source.indexOf('app.post("/api/analyze-documents"');
  const sent=[],usage=[];let route;
  const scope={...quality,...policy, app:{post:(...args)=>{route=args.at(-1);}},
    process:{env:{OPENAI_API_KEY:'offline'}}, languageMap:{en:{name:'English',instruction:'Use English.'}},
    OpenAI:class {responses={create:async b=>{sent.push(b);return {status:'completed',model:b.model,output_text:'answer'};}};},
    assertKorlixSupportedUpload(){},getKorlixUploadedFiles:q=>q.files,requireDocumentUploadUser(){},documentUpload:{array(){}},
    requireUser:async()=>({id:'owner'}), getOrCreateProfile:async()=>({tier:'enterprise'}),getOrCreateUsageCounter:async()=>({}),
    getUploadMimeType:f=>f.mimetype, isImageUpload:()=>true, isPdfUpload:()=>false,
    checkUsageAllowed:()=>({allowed:true}),calculateCredits:()=>1, saveGenerationHistory:async()=>({id:'history'}),
    incrementUsage:async()=>{usage.push(1);return {};},extractKorlixResponseText:r=>r.output_text,
    sanitize:x=>x,getKorlixUserFacingError:e=>e.message,console:{error(){}}};
  vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),scope);
  const output={status(n){this.code=n;return this;},json(data){this.data=data;}};
  await route({body:{chatProfile:'terra'},files:[{originalname:'pic.png',mimetype:'image/png',buffer:Buffer.from('fixture')}]},output);
  assert.equal(output.data.model,'gpt-6.1-terra',JSON.stringify(output.data));
  assert.equal(sent[0].store,false);assert.equal(sent[0].reasoning.effort,'max');
  assert.equal(sent[0].input[0].content[1].type,'input_image');
  assert.equal(usage.length,1);
});
