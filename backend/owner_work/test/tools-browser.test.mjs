// Offline only. Reuse the pinned packages in phase14/backend/node_modules.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {acquireBrowser,verifyTools} from '../private/tools.mjs';
const local=new URL('../../phase14/backend/',import.meta.url);
const base=existsSync(local)?local:new URL('../../owner_browser/',import.meta.url);
const {default:Browserbase}=await import(new URL('node_modules/@browserbasehq/sdk/index.mjs',base));
const {Stagehand}=await import(new URL('node_modules/@browserbasehq/stagehand/dist/esm/index.js',base));

const runBrowser=({reserve,...browser})=>acquireBrowser({browser,reserve});

const {Projects,Sessions}=Browserbase;
const sample={menuItems:7,fulfillment:'delivery',checkout:'counter',booking:'none',delivery:true};
const key='offline-test-token';
function mock(t,o={}){
  const id=randomUUID(),project=randomUUID();
  const session={id,projectId:project,keepAlive:false,connectUrl:'wss://connect.browserbase.com/?sessionId='+id,
    startedAt:'2026-12-28T00:00:00.000Z',endedAt:'2026-12-28T00:00:01.100Z',status:'COMPLETED',proxyBytes:0};
  const log=[],creates=[],pages=[],options=[];
  let counter=0,expanded=false,locked=false;
  t.mock.method(Projects.prototype,'list',async()=>{
    log.push('list');
    return [{id:project,concurrency:3,...o.project}];
  });
  t.mock.method(Projects.prototype,'usage',async p=>{
    assert.equal(p,project);
    log.push('usage');
    return {browserMinutes:57,proxyBytes:0,...o.usage};
  });
  t.mock.method(Sessions.prototype,'create',async function(payload){
    log.push('create');
    creates.push(payload);
    assert.equal(this._client.maxRetries,0);
    if(o.createFailure)throw Error(key);
    return {...session,...o.connection};
  });
  t.mock.method(Sessions.prototype,'retrieve',async i=>{
    assert.equal(i,id);
    log.push('retrieve');
    if(o.running&&counter++===0)return {...session,status:'RUNNING'};
    return {...session,...o.receipt};
  });
  t.mock.method(Sessions.prototype,'update',async(i,body)=>{
    assert.equal(i,id);
    assert.deepEqual(body,{projectId:project,status:'REQUEST_RELEASE'});
    log.push('release');
  });
  t.mock.method(Stagehand.prototype,'init',async function(){
    options.push(this.opts);
    log.push('init');
    if(o.initFailure)throw Error(key);
  });
  const page={
    async goto(url){pages.push(decodeURIComponent(url))},
    locator(selector){
      assert.equal(selector,'main > details > summary');
      return {async click(){expanded=true;log.push('click')}};
    },
    async evaluate(){return expanded?{...sample,...o.found}:true}
  };
  t.mock.getter(Stagehand.prototype,'context',()=>({pages:()=>[page]}));
  t.mock.method(Stagehand.prototype,'close',async()=>{
    log.push('close');
    if(o.closeFailure)throw Error(key);
  });
  const input={apiKey:key,project,sample,reserve:async()=>{
    log.push('reserve');
    if(locked)return false;
    locked=true;
    return Object.hasOwn(o,'allow')?o.allow:true;
  }};
  return {input,log,creates,pages,options};
}

test('one reserved ephemeral session observes only the synthetic service options',async t=>{
  const h=mock(t);
  assert.deepEqual(await runBrowser(h.input),{...sample,closed:true,browserSeconds:2});
  assert.deepEqual(h.log,['list','usage','reserve','create','init','click','close','retrieve']);
  assert.deepEqual(h.creates,[{projectId:h.input.project,api_timeout:90,keepAlive:false,proxies:false,
    browserSettings:{recordSession:false,logSession:false,solveCaptchas:false,ignoreCertificateErrors:false}}]);
  assert.equal(h.options[0].env,'LOCAL');
  assert.equal(h.options[0].disableAPI,true);
  assert.equal(h.options[0].verbose,0);
  assert.equal(h.pages.length,1);
  assert.match(h.pages[0],/^data:text\/html/);
  assert.equal(h.pages[0].match(/<li>/g).length,7);
  assert.doesNotMatch(h.pages[0],/offline-test|https?:|<form|<a |<script/i);
});
test('rejects extra data, malformed keys and missing reservation before any call',async t=>{
  const h=mock(t);
  for(const patch of [{sample:{...sample,customer:'private'}},{sample:{...sample,menuItems:61}},
    {project:null},{apiKey:'x'},{reserve:undefined}]){
    await assert.rejects(runBrowser({...h.input,...patch}),/configuration/);
  }
  assert.deepEqual(h.log,[]);
});
for(const config of [{project:{id:randomUUID()}},{project:{concurrency:5}},
  {usage:{browserMinutes:58}},{usage:{proxyBytes:1}}]){
  test('project or Free usage check fails before reservation '+Object.keys(config.project||config.usage)[0],async t=>{
    const h=mock(t,config);
    await assert.rejects(runBrowser(h.input),/configuration/);
    assert.ok(!h.log.includes('reserve'));
    assert.equal(h.creates.length,0);
  });
}
test('truthy non-boolean reservation cannot start a session',async t=>{
  const h=mock(t,{allow:'true'});
  await assert.rejects(runBrowser(h.input),/reservation/);
  assert.equal(h.creates.length,0);
});
test('concurrent copies are fenced by the shared one-use reservation',async t=>{
  const h=mock(t);
  const result=await Promise.allSettled([runBrowser(h.input),runBrowser(h.input)]);
  assert.deepEqual(result.map(x=>x.status).sort(),['fulfilled','rejected']);
  assert.equal(h.creates.length,1);
});
test('a failed create never replays and secrets stay out of errors',async t=>{
  const h=mock(t,{createFailure:true});
  await assert.rejects(runBrowser(h.input),{message:'Private browser stopped at launch'});
  assert.equal(h.creates.length,1);
});
for(const [name,o,step] of [
  ['unexpected CDP destination',{connection:{connectUrl:'wss://example.invalid/?key='+key}},'connection'],
  ['connection failure',{initFailure:true},'connection'],
  ['changed menu',{found:{menuItems:19}},'observation'],
  ['browser read exception',{found:{delivery:false}},'observation'],
  ['disconnect failure',{closeFailure:true},'closure'],
  ['unconfirmed closure',{receipt:{status:'ERROR'}},'closure'],
  ['proxy activity',{receipt:{proxyBytes:1}},'closure'],
  ['duration overrun',{receipt:{endedAt:'2026-12-28T00:01:45Z'}},'closure'],
  ['wrong release identity',{receipt:{id:randomUUID()}},'closure']
]){
  test(name+' blocks the result and checks closure',async t=>{
    const h=mock(t,o);
    await assert.rejects(runBrowser(h.input),{message:'Private browser stopped at '+step});
    assert.equal(h.log.at(-1),'retrieve');
    assert.equal(h.creates.length,1);
  });
}
test('a running session is explicitly released and checked again',async t=>{
  const h=mock(t,{running:true});
  assert.equal((await runBrowser(h.input)).closed,true);
  assert.deepEqual(h.log.slice(-3),['retrieve','release','retrieve']);
});

test('preflight inspects both providers without booking or waking any resources',async t=>{
  const h=mock(t);
  const {reserve,...browser}=h.input;
  const computer={name:'sample-desktop',apiKey:key,id:'sbx_fixture',sample:{...sample}};
  const history=[];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(opts.method,'GET');
    const path=new URL(url).pathname;
    history.push(path);
    if(path==='/api-keys/current')return Response.json({project_permissions:['read:sandboxes','write:sandboxes']});
    if(path==='/sandboxes/sbx_fixture/network-policy')return Response.json({desired:{block_all:true}});
    assert.equal(path,'/sandboxes/sbx_fixture');
    return Response.json({id:computer.id,name:'sample-desktop',labels:{job:randomUUID()},persistent:true,
      cpu:0.5,memory_mib:1024,disk_mib:512,cores_max:1,memory_max_mib:2048,disk_max_mib:3072,
      lifecycle_policy:{timeout_seconds:120,on_timeout:'stop',idle_expiry_seconds:60,on_idle_timeout:'stop',wake_on_request:false},
      port_map:[],status:'stopped',toolbox_proxy_url:'https://proxy.us-test.daytona.com/toolbox'});
  });
  await assert.rejects(verifyTools({browser,computer:{...computer,sample:{...sample,menuItems:2}}}));
  assert.deepEqual([h.log,history],[[],[]]);
  assert.deepEqual(await verifyTools({browser,computer}),{ready:true});
  assert.deepEqual(h.log,['list','usage']);
  assert.deepEqual(history,['/api-keys/current','/sandboxes/sbx_fixture','/sandboxes/sbx_fixture/network-policy']);
});
