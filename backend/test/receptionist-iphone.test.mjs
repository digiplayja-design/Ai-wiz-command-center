import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, randomBytes, verify } from 'node:crypto';
import { createKNovaIphone } from '../receptionist/iphone-alerts.mjs';
import { registerReceptionist } from '../receptionist/routes.mjs';

// In-memory fixtures only. No live account, APNs endpoint or database.
const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const pem = privateKey.export({format: 'pem', type: 'pkcs8'});
const appId = 'com.korlixdeveloper.korlixai';
const endpoint = '/api/directory/owner/:business/receptionist/alerts';
const rejected = (statusCode, providerCode) => Object.assign(Error('private provider response'), {statusCode, providerCode});

function fixture(overrides = {}) {
  const owner = randomUUID(), business = randomUUID(), device = randomUUID(), binding = randomUUID();
  const token = randomBytes(32).toString('hex'), calls = [], pushes = [], warnings = [];
  const enable = {action: 'enable', device, binding, token, app_id: appId, environment: 'production'};
  const items = [], responses = [], clock = {ms: Date.now()};
  const environment = {
    KORLIX_TRIAL_BUSINESS_ID: business, KORLIX_KNOVA_APNS_ENABLED: 'true',
    KORLIX_KNOVA_APNS_KEY_ID: 'TESTKEY123', KORLIX_KNOVA_APNS_TEAM_ID: 'TESTTEAM12',
    KORLIX_KNOVA_APNS_PRIVATE_KEY: pem, ...overrides,
  };
  const apnsRequest = async request => {
    pushes.push(request);
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response || {statusCode: 200};
  };
  let registration = {enabled: false};
  const database = {async rpc(name, params) {
    calls.push({name, ...params});
    const {p_actor: actor, p_action: action, p_data: data} = params;
    if (action === 'claim') return {data: {items: items.splice(0, 8)}};
    if (action === 'finish') return {data: {finished: true}};
    if (actor !== owner) return {error: {message: 'Notification account unavailable'}};
    if (action === 'enable') registration = {...data, enabled: true};
    if (data.device !== registration.device || data.binding !== registration.binding) return {data: {enabled: false}};
    if (action === 'disable' && (!data.rejected_token || data.rejected_token === registration.token)) registration = {enabled: false};
    return {data: {...registration, internal: 'never return this'}};
  }};
  const options = {database, environment, now: () => clock.ms, autoStart: false, apnsRequest, warn: msg => warnings.push(msg)};
  const worker = createKNovaIphone(options);
  return {owner,business,device,binding,token,enable,calls,pushes,warnings,items,responses,clock,options,worker,
    configure: (action, extra = {}) => worker.configure(owner,business,{action,device,binding,...extra}),
    job: kind => ({kind, id: randomUUID(), lease: randomUUID(), binding, token, note: 'not for delivery'})};
}

function route(f) {
  const handlers = {};
  const api = registerReceptionist({get(){},post(path, handler){handlers[path] = handler;}},
    {...f.options, requireUser: async req => req.user});
  return {stop: api.stop, async post(body, extra = {}) {
    const r = {code: 200, set(k,v){this[k] = v;}, status(code){this.code = code;return this;}, json(data){this.body = data;}};
    await handlers[endpoint]({body,params:{business:f.business},user:{id:f.owner},...extra},r);
    assert.equal(r['Cache-Control'], 'no-store');
    return r;
  }};
}

test('owner route rejects anonymous, non-owner, wrong business, other apps and private worker actions', async () => {
  const f = fixture(), api = route(f);
  for (const user of [null,{id:f.owner, is_anonymous:true}]) assert.equal((await api.post(f.enable, {user})).code, 401);
  assert.equal((await api.post(f.enable, {korlixReceiptAppSession:{client_app:'korlix_messenger'}})).code, 403);
  assert.equal((await api.post(f.enable, {params:{business:randomUUID()}})).code, 403);
  for (const action of ['claim','finish','other']) assert.equal((await api.post({action})).code, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await api.post(f.enable, {user:{id:randomUUID()}})).code, 403);
  assert.equal(f.pushes.length, 0);
  api.stop();
});

test('enable sends one generic production test using dedicated credentials and no client-selected payload', async () => {
  const f = fixture(), api = route(f);
  const result = await api.post({...f.enable,token:f.token.toUpperCase(),actor:randomUUID(),body:'private',url:'https://bad.invalid'});
  assert.deepEqual(result.body, {available:true,enabled:true,testSent:true});
  assert.deepEqual(f.calls, [{name:'korlix_knova_iphone',p_actor:f.owner,p_business:f.business,p_action:'enable',
    p_data:{device:f.device,binding:f.binding,token:f.token}}]);
  assert.equal(f.pushes.length,1);
  const {origin, headers, body} = f.pushes[0];
  assert.equal(origin,'https://api.push.apple.com');
  assert.equal(headers[':path'],'/3/device/'+f.token);
  assert.equal(headers['apns-topic'],appId);
  assert.equal(headers['apns-push-type'],'alert');
  assert.equal(headers['apns-priority'],'10');
  assert.equal(headers['apns-expiration'],String(Math.floor(f.clock.ms/1000)+300));
  assert.deepEqual(JSON.parse(body), {aps:{category:'KNOVA_SALES',sound:'default',alert:{title:'K-Nova',body:'Your K-Nova test alert arrived.'}},
    knova:{binding:f.binding,kind:'test'}});
  const [head, claims, signature] = headers.authorization.replace(/^bearer /,'').split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head,'base64url')), {alg:'ES256',kid:'TESTKEY123'});
  assert.deepEqual(JSON.parse(Buffer.from(claims,'base64url')), {iss:'TESTTEAM12',iat:Math.floor(f.clock.ms/1000)});
  assert.ok(verify('sha256',Buffer.from(head+'.'+claims),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
  api.stop();
});

test('only valid production app registrations are accepted', async () => {
  const f = fixture({SOCIAL_NATIVE_APNS_ALLOW_SANDBOX:'true'});
  for (const invalid of [{app_id:'com.korlixdeveloper.messenger'}, {environment:'sandbox'}, {environment:null},
    {device:1},{binding:'invalid'},{token:f.token+'1'}, {token:'abc'}, {token:f.token+'ZZ'}, {token:f.token.repeat(4)}]) {
    await assert.rejects(f.configure('enable',{...f.enable,...invalid}), {status:400});
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.pushes.length,0);
});

test('state, test and opt-out use only the stored binding, never a supplied destination', async () => {
  const f = fixture();
  await f.configure('enable',f.enable);
  assert.deepEqual(await f.configure('state'), {available:true,enabled:true,testSent:false});
  assert.equal((await f.configure('test',{device:randomUUID()})).testSent,false);
  assert.equal((await f.configure('test',{binding:randomUUID()})).testSent,false);
  assert.equal((await f.configure('test',{token:'spoofed'})).testSent,true);
  assert.equal(f.pushes[1].headers[':path'],'/3/device/'+f.token);
  assert.equal((await f.configure('disable',{rejected_token:'spoofed'})).enabled,false);
  assert.equal((await f.configure('test')).testSent,false);
  assert.equal(f.pushes.length,2);
  for (const call of f.calls.slice(1)) assert.deepEqual(Object.keys(call.p_data),['device','binding']);
});

test('test push rate is limited per owner', async () => {
  const f = fixture(), api = route(f);
  for (let i=0;i<4;i++) assert.equal((await api.post(f.enable)).code,200);
  assert.equal((await api.post({...f.enable,action:'test'})).code,429);
  assert.equal(f.pushes.length,4);
  assert.equal((await api.post({...f.enable,action:'disable'})).code,200);
  api.stop();
});

test('missing flag, malformed credentials or absent business fail closed despite unrelated social settings', async () => {
  for (const overrides of [{KORLIX_KNOVA_APNS_ENABLED:'false'}, {KORLIX_KNOVA_APNS_PRIVATE_KEY:'malformed'},
    {KORLIX_KNOVA_APNS_KEY_ID:''}, {KORLIX_TRIAL_BUSINESS_ID:undefined}]) {
    const f = fixture({SOCIAL_NATIVE_APNS_ENABLED:'true',SOCIAL_NATIVE_PUSH_ENABLED:'true',...overrides});
    await f.worker.poll();
    assert.equal((await f.configure('state')).available,false);
    await assert.rejects(f.configure('enable',f.enable));
    if (f.options.environment.KORLIX_TRIAL_BUSINESS_ID) assert.equal((await f.configure('disable')).enabled,false);
    assert.ok(f.calls.every(call=>['state','disable'].includes(call.p_action)));
    assert.equal(f.pushes.length,0);
  }
});

test('provider authorization is reused then renewed, with escaped and base64 PEM settings', async () => {
  for (const key of [pem.replaceAll('\n','\\n'), Buffer.from(pem).toString('base64')]) {
    const f = fixture({KORLIX_KNOVA_APNS_PRIVATE_KEY:key});
    await f.configure('enable',f.enable);
    await f.configure('test');
    f.clock.ms += 46*60*1000;
    await f.configure('test');
    const [first,again,renewed] = f.pushes.map(item=>item.headers.authorization);
    assert.equal(first,again);
    assert.notEqual(first,renewed);
  }
});

test('immediate invalidation disables exactly the rejected token, while transient failure keeps registration', async () => {
  const f = fixture();
  f.responses.push(rejected(503,'Shutdown'),rejected(410,'Unregistered'));
  assert.deepEqual(await f.configure('enable',f.enable), {available:true,enabled:true,testSent:false});
  assert.deepEqual(await f.configure('test'), {available:true,enabled:false,testSent:false});
  assert.equal(f.calls.at(-1).p_action,'disable');
  assert.deepEqual(f.calls.at(-1).p_data,{device:f.device,binding:f.binding,rejected_token:f.token});
  assert.equal((await f.configure('state')).enabled,false);
});

test('late rejection cannot revoke a refreshed token on the same device and binding', async () => {
  const f = fixture();
  let rejectOld;
  f.responses.push(new Promise((_,reject)=>{rejectOld=reject;}));
  const old = f.configure('enable',f.enable);
  await new Promise(resolve=>setImmediate(resolve));
  const token = randomBytes(32).toString('hex');
  assert.equal((await f.configure('enable',{...f.enable,token})).testSent,true);
  rejectOld(rejected(400,'BadDeviceToken'));
  assert.deepEqual(await old,{available:true,enabled:true,testSent:false});
  assert.equal((await f.configure('test')).testSent,true);
  assert.equal(f.pushes.at(-1).headers[':path'],'/3/device/'+token);
});

test('worker leases and finishes only the scoped business with generic lead and callback payloads', async () => {
  const f = fixture(), jobs = [f.job('lead'),f.job('callback')];
  f.items.push(...jobs);
  await f.worker.poll();
  assert.equal(f.pushes.length,2);
  assert.equal(f.calls[0].p_action,'claim');
  assert.deepEqual(f.calls[0].p_data,{});
  for (const call of f.calls) {
    assert.equal(call.p_actor,null);
    assert.equal(call.p_business,f.business);
    assert.equal(call.name,'korlix_knova_iphone');
  }
  for (const [index,{kind,id,lease}] of jobs.entries()) {
    const {body,headers} = f.pushes[index], data = JSON.parse(body);
    assert.equal(headers['apns-collapse-id'],id);
    assert.deepEqual(data.knova,{binding:f.binding,kind});
    assert.equal(data.aps.category,'KNOVA_SALES');
    assert.ok(data.aps.alert.body.includes(kind));
    for (const value of [f.owner,f.device,f.token,id,lease,'not for delivery']) assert.ok(!body.includes(value));
    assert.deepEqual(f.calls.find(call=>call.p_data.id===id).p_data,{id,lease,status:'sent'});
  }
});

test('worker handles APNs status, network errors and unsupported jobs independently, with sanitized warnings', async () => {
  const f = fixture();
  f.responses.push(rejected(410,'Unregistered'), rejected(400,'DeviceTokenNotForTopic'),
    rejected(429,'TooManyRequests'), rejected(500,'InternalServerError'), Error(f.token), rejected(400,'BadPayload'));
  const statuses = ['expired','expired','retry','retry','retry','failed','sent','failed'];
  const jobs = statuses.map((_,i)=>f.job(i===7?'unsupported':'lead'));
  f.items.push(...jobs);
  await f.worker.poll();
  assert.equal(f.pushes.length,7);
  assert.deepEqual(jobs.map(job=>f.calls.find(c=>c.p_data.id===job.id).p_data.status),statuses);
  assert.equal(f.warnings.length,1);
  assert.ok(!f.warnings.join().includes(f.token));
  assert.ok(!f.warnings.join().includes('private provider response'));
});

test('no overlapping claims or delivery after shutdown while a claim is pending', async () => {
  const f = fixture();
  let resume, claims=0, closed=false;
  f.options.apnsRequest.close = ()=>{closed=true;};
  f.options.database.rpc = ()=>{claims++;return new Promise(resolve=>{resume=resolve;});};
  const first = f.worker.poll();
  await f.worker.poll();
  f.worker.stop();
  resume({data:{items:[f.job('lead')]}});
  await first;
  await f.worker.poll();
  assert.ok(closed);
  assert.equal(claims,1);
  assert.equal(f.pushes.length,0);
});

test('database faults never expose error text, actor or device details in API responses or logs', async () => {
  const f = fixture(), api = route(f);
  f.options.database.rpc = async ()=>{throw Object.assign(Error(f.token),{code:f.owner});};
  const result = await api.post(f.enable);
  assert.equal(result.code,503);
  await f.worker.poll();
  const output = JSON.stringify([result.body,...f.warnings]);
  for (const value of [f.token,f.owner,f.binding,f.device]) assert.ok(!output.includes(value));
  api.stop();
});

test('Rici lead and callback pushes use the existing app category without caller data', async()=>{
  const f=fixture({KORLIX_RICI_PHONE_ID:randomUUID()});
  f.items.push(f.job('lead'),f.job('callback'));
  await f.worker.poll();
  assert.deepEqual(f.pushes.map(p=>JSON.parse(p.body).aps.alert),[
    {title:'Rici',body:'You have a new sales lead.'},
    {title:'Rici',body:'You have a new callback request.'}
  ]);
  assert.ok(f.pushes.every(p=>JSON.parse(p.body).aps.category==='KNOVA_SALES'));
});
