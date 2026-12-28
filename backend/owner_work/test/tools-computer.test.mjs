// Offline mock of one owner-bound boot. No live API calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {acquireComputer} from '../private/tools.mjs';
import {fileName} from '../private/desktop.mjs';

const apiKey='local-test-project-token';
const id='sbx_localfixture123',sandbox='/sandboxes/'+id;
const proxy='proxy.us-test.daytona.com',toolbox='/toolbox/'+id;
const sample={menuItems:7,fulfillment:'delivery',checkout:'counter',booking:'none',delivery:true};
const expectedChecklist={steps:['Verify 7 menu items','Test delivery','Check counter payment','Verify no booking','Check delivery area'],status:'owner_review',outbound:false};
const base={id,name:'sample-desktop',labels:{job:randomUUID()},status:'stopped',class:'linux',
  cpu:.5,memory_mib:1024,disk_mib:512,cores_max:1,memory_max_mib:2048,disk_max_mib:3072,
  persistent:true,port_map:[],toolbox_proxy_url:'https://'+proxy+'/toolbox',
  lifecycle_policy:{timeout_seconds:120,on_timeout:'stop',idle_expiry_seconds:60,on_idle_timeout:'stop',wake_on_request:false}};
const blocked={desired_revision:1,applied_revision:1,desired:{block_all:true},applied:{block_all:true,allow_cidrs:[]}};
function simulate(t,opt={}){
  const row={...base,...opt.row},history=[],log=[],text=[];
  let locked=false;
  const jobId=randomUUID();
  const input={computer:{apiKey,id,sample,name:base.name},jobId,observation:{...sample},reserve:async()=>{
    log.push('reserve');
    if(locked)return false;
    locked=true;
    return 'grant' in opt?opt.grant:true;
  }};
  const json=x=>Response.json(x);
  const result=data=>json({state:'terminal',exitCode:0,logs:{eof:true,frames:[{channel:'stdout',data}]}});
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const u=new URL(url),p=u.pathname,b=opts.body?JSON.parse(opts.body):undefined,vm=p.startsWith(toolbox+'/');
    history.push({p,m:opts.method,b});
    assert.equal(u.protocol,'https:');
    assert.equal(opts.redirect,'error');
    assert.equal(u.hostname,vm?proxy:'api.daytona.com');
    assert.equal(opts.headers.authorization,'Bearer '+(vm?'local-machine-token':apiKey));
    if(p==='/api-keys/current')return json({project_permissions:['read:sandboxes','write:sandboxes',...opt.extra??[]]});
    if(p===sandbox)return json(row);
    if(p===sandbox+'/network-policy')return json({...blocked,...opt.net});
    if(p===sandbox+'/start'){
      assert.equal(row.status,'stopped');
      row.status='running';
      Object.assign(row,opt.live);
      if(opt.startLost)throw Error(apiKey);
      return new Response(null,{status:202});
    }
    if(p===sandbox+'/stop'){
      if(opt.noStop)return new Response(apiKey,{status:500});
      row.status='stopped';
      return new Response(null,{status:202});
    }
    if(p===sandbox+'/access-token'){
      return json({access_token:'local-machine-token',token_type:'Bearer',ports:[],operations:['desktop','toolbox:exec'],...opt.token});
    }
    if(p===toolbox+'/processes'){
      const c=b.shellCommand;
      assert.ok(!c.includes(jobId)&&!c.includes(apiKey));
      if(!u.search){
        log.push('editor');
        assert.ok(c.includes('os.O_EXCL')&&c.includes(fileName(jobId)));
        assert.ok(!c.includes('Storefront.json'));
        return json({state:'running'});
      }
      if(c.includes('lexists')){
        log.push('check');
        return result(opt.occupied?'0':'1');
      }
      assert.ok(c.includes('os.O_NOFOLLOW')&&c.includes('os.O_RDONLY'));
      if(c.includes('Checklist-')){
        assert.ok(c.includes(fileName(jobId).replace('Review-','Checklist-')));
        if(c.includes('os.O_EXCL')){
          log.push('checklist');
          assert.ok(c.includes(fileName(jobId)));
          return result(opt.creationFailed?'':'created');
        }
        log.push('checklist-read');
        return result(JSON.stringify(opt.checklist??expectedChecklist));
      }
      if(c.includes('Storefront.json')){
        log.push('prior');
        return result(JSON.stringify(opt.prior??sample));
      }
      log.push('saved');
      assert.ok(c.includes(fileName(jobId)));
      return result(JSON.stringify(opt.saved??sample));
    }
    if(p===toolbox+'/computeruse/start'||p===toolbox+'/computeruse/stop')return json({});
    if(p===toolbox+'/computeruse/display/windows')return json({windows:[{title:text.length?'Rici - sample saved':'Rici - ready for input',isActive:true}]});
    if(p===toolbox+'/computeruse/keyboard/key'){
      if(opt.keyError)return new Response(apiKey,{status:500});
      text.push(b.key==='space'?' ':b.key);
      return json({});
    }
    throw Error('unexpected path');
  });
  return {history,input,text,log,posts:()=>history.filter(h=>h.m==='POST').map(h=>h.p)};
}

test('one authorized boot validates persisted facts, enters fresh browser observations and stops',async t=>{
  const {history,input,text,log,posts}=simulate(t);
  const {elapsedSeconds,...rest}=await acquireComputer(input);
  assert.ok(elapsedSeconds>=0&&elapsedSeconds<30);
  assert.deepEqual(rest,{...sample,desktop:true,keyboard:true,fileVerified:true,persistenceVerified:true,networkBlockReported:true,stopped:true,persistent:true});
  assert.equal(text.join(''),'7 delivery counter none yes');
  assert.deepEqual(log,['reserve','prior','check','editor','saved']);
  assert.equal(posts().filter(p=>p===sandbox+'/start').length,1);
  assert.equal(posts().filter(p=>p===sandbox+'/stop').length,1);
  assert.equal(history.at(-1).m,'GET');
  assert.equal(history.at(-1).p,sandbox);
  assert.deepEqual(history.find(h=>h.p===sandbox+'/access-token').b,{operations:['toolbox:exec','desktop'],ports:[],ttl_seconds:120});
  assert.ok(!history.some(h=>h.p==='/sandboxes'||h.m==='DELETE'||JSON.stringify(h).includes(apiKey)));
  await assert.rejects(acquireComputer(input),/reservation/);
  assert.equal(posts().filter(p=>p===sandbox+'/start').length,1);
});
test('job-specific filenames are opaque, fixed-width and deterministic',()=>{
  const a=randomUUID();
  assert.match(fileName(a),/^Review-[0-9a-f]{32}\.json$/);
  assert.equal(fileName(a.toUpperCase()),fileName(a));
  assert.notEqual(fileName(a),fileName(randomUUID()));
});
test('authorized checklist is created from the saved form and read back on the same boot',async t=>{
  const {input,log,posts}=simulate(t);
  const {elapsedSeconds,...actual}=await acquireComputer({...input,phase18:true});
  assert.ok(elapsedSeconds>=0&&elapsedSeconds<30);
  assert.deepEqual(actual,{...sample,desktop:true,keyboard:true,fileVerified:true,persistenceVerified:true,networkBlockReported:true,stopped:true,persistent:true,checklistVerified:true});
  assert.deepEqual(log,['reserve','prior','check','editor','saved','checklist','checklist-read']);
  assert.equal(posts().filter(p=>p===sandbox+'/start').length,1);
  assert.equal(posts().filter(p=>p===sandbox+'/stop').length,1);
});
for(const [name,options] of Object.entries({
  'unknown write result':{creationFailed:true},
  'changed instruction':{checklist:{...expectedChecklist,steps:['Different task']}},
  'new action':{checklist:{...expectedChecklist,outbound:true}}
})){
  test('checklist stops without retry on '+name,async t=>{
    const {input,log,posts}=simulate(t,options);
    await assert.rejects(acquireComputer({...input,phase18:true}),/held: (desktop task|file mismatch|checklist write)/);
    assert.equal(log.filter(x=>x==='checklist').length,1);
    assert.equal(posts().filter(p=>p===sandbox+'/start').length,1);
    assert.equal(posts().at(-1),sandbox+'/stop');
  });
}
test('malformed job, missing authorization or changed evidence cannot wake the machine',async t=>{
  const {input,history}=simulate(t);
  for(const patch of [{jobId:'../bad'},{jobId:null},{observation:{...sample,url:'refused'}},{observation:{...sample,menuItems:9}},{computer:{apiKey,id}},{reserve:null}]){
    await assert.rejects(acquireComputer({...input,...patch}));
  }
  assert.deepEqual(history,[]);
});
for(const [name,opt] of Object.entries({
  'wrong ID':{row:{id:'other'}},'already running':{row:{status:'running'}},'pending':{row:{start_pending:true}},
  'name':{row:{name:'other'}},'wrong label':{row:{labels:{}}},'public port':{row:{port_map:[{port:8080}]}},
  'wrong proxy':{row:{toolbox_proxy_url:'https://proxy.daytona.com.other.invalid/toolbox'}},
  'auto wake':{row:{lifecycle_policy:{...base.lifecycle_policy,wake_on_request:true}}},
  'overprovision':{row:{disk_max_mib:9999}},'gpu':{row:{gpu_count:1}},'privileged key':{extra:['delete:sandboxes']},
  'outbound exceptions':{net:{desired:{block_all:true,allow_domains:['example.invalid']}}},
  'disallowed grant':{grant:'yes'},'duplicate':{grant:false}
})){
  test('no boot for '+name,async t=>{
    const {input,posts}=simulate(t,opt);
    await assert.rejects(acquireComputer(input));
    assert.deepEqual(posts(),[]);
  });
}
for(const [name,opt,expected] of [
  ['wrong boot identity',{live:{labels:{job:randomUUID()}}},/identity/],
  ['untrusted proxy',{live:{toolbox_proxy_url:'https://proxy.daytona.com.other.invalid/toolbox'}},/proxy/],
  ['token port',{token:{ports:[80]}},/token scope/],
  ['token scope',{token:{operations:['desktop','toolbox:exec','all']}},/token scope/],
  ['lost start response',{startLost:true},/held: start/],
  ['stale file',{prior:{...sample,delivery:false}},/file mismatch/],
  ['existing file',{occupied:true},/form occupied/],
  ['keyboard error',{keyError:true},/desktop HTTP 500/],
  ['incorrect readback',{saved:{...sample,delivery:false}},/file mismatch/],
  ['shutdown uncertain',{occupied:true,noStop:true},/stop unconfirmed/]
]){
  test('stop on '+name,async t=>{
    const {input,posts,text}=simulate(t,opt);
    await assert.rejects(acquireComputer(input),expected);
    if(!opt.saved)assert.equal(text.length,0);
    assert.equal(posts().filter(p=>p===sandbox+'/start').length,1);
    assert.equal(posts().filter(p=>p===sandbox+'/stop').length,1);
    assert.equal(posts().at(-1),sandbox+'/stop');
  });
}
