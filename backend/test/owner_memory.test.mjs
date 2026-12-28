import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';

// Isolated test process. All principals, messages and RPC responses are synthetic.
process.env.RENDER_INSTANCE_ID = 'test-service';
process.env.RENDER_GIT_COMMIT = 'a'.repeat(40);
const {openOwnerMemory} = await import('../chat_memory/owner.mjs');
const boot = 'korlix_owner_boot_v2';
const lookup = 'korlix_owner_recall_v2';
const link = 'korlix_owner_link_v2';
const command = 'When is the Alder workshop?';
const note = {body:'The Alder workshop takes place on Tuesday.',reference:'1234abcd5678ef90'};
const answer = {...note, similarity:null, next_score:null};
const unit = () => [1, ...Array(1535).fill(0)];

function fixture() {
  const user = {id:randomUUID(), is_anonymous:false};
  const historyItem = {
    id:randomUUID(), user_id:user.id, result_type:'answer', organization_id:null,
    prompt:command, response:note.body, searched:false
  };
  const calls = [];
  const replies = {
    [boot]:{data:{owner_id:user.id,space:'demo'}},
    [lookup]:{data:answer}, [link]:{data:true}
  };
  const database = {
    async rpc(name,args) {
      calls.push({name,args:structuredClone(args)});
      const response = replies[name];
      if (response instanceof Error) throw response;
      return structuredClone(response);
    }
  };
  const service = openOwnerMemory(database);
  return {
    database, service, calls, replies, user, historyItem,
    recall:(extra={})=>service.recall({user,enabled:true,command,...extra}),
    remember:(extra={})=>service.remember({user,enabled:true,role:'rici',historyItem,...extra})
  };
}

test('a new process can resume a verified boot without registering a second boot', async () => {
  const {service,database,calls,user} = fixture();
  assert.equal(await service.boot(),true);
  const second = openOwnerMemory(database);
  assert.equal(await second.resume(),true);
  assert.deepEqual(calls.map(c=>c.name),[boot,boot]);
  assert.ok(calls[0].args.p_boot);
  assert.equal(calls[1].args.p_boot,null);
  const instance = createHash('sha256').update(process.env.RENDER_INSTANCE_ID).digest('hex');
  for (const {args} of calls) {
    assert.equal(args.p_instance,instance);
    assert.equal(args.p_commit,process.env.RENDER_GIT_COMMIT);
  }
  const result = await second.recall({user,enabled:true,command});
  assert.deepEqual(result,{role:'rici',memory:note,similarity:null,runnerUp:null});
});

test('a missing owner or failed operator check cannot expose or capture memory', async () => {
  for (const response of [{data:null},{data:{owner_id:'invalid',space:'demo'}},
                          {error:{message:'unavailable'}},new Error('unavailable')]) {
    const {service,calls,replies,recall,remember} = fixture();
    replies[boot] = response;
    assert.equal(await service.boot(),false);
    assert.equal(await recall(),null);
    assert.equal(await remember(),false);
    assert.ok(calls.every(c=>c.name===boot));
  }
});

test('wrong principal, anonymous session and disabled memory never reach data RPCs', async () => {
  const {service,calls,user,recall,remember} = fixture();
  assert.equal(await service.boot(),true);
  for (const options of [{user:null},{user:{id:randomUUID()}},{user:{...user,is_anonymous:true}},
                         {enabled:false},{enabled:undefined},{enabled:'true'}]) {
    assert.equal(await recall(options),null);
    assert.equal(await remember(options),false);
  }
  assert.ok(calls.every(c=>c.name===boot));
});

test('role addressing is anchored to the start of the message and normalized', async () => {
  const {service,calls,user,recall} = fixture();
  assert.equal(await service.boot(),true);
  for (const [prefix,role] of [['','rici'],['Rici, ','rici'],['Daniel: ','daniel'],
                              ['SALES, ','sales'],['Operations, ','operations'],['nOvA, ','nova'],
                              ['I met Daniel: ','rici']]) {
    const hit = await recall({command:prefix+command});
    assert.equal(hit?.role,role);
    assert.deepEqual(hit.memory,note);
    const {name,args} = calls.at(-1);
    assert.equal(name,lookup);
    assert.equal(args.p_actor,user.id);
    assert.equal(args.p_role,role);
    assert.equal(args.p_vector,null);
    assert.match(args.p_query,/Alder/i);
  }
});

test('only a valid embedding is forwarded and private metadata stays out of the result', async () => {
  const {service,calls,replies,recall,user} = fixture();
  assert.equal(await service.boot(),true);
  for (const vector of [[],[1],Array(1536).fill(0),Array(1536).fill(NaN),JSON.stringify(unit())]) {
    assert.equal(await recall({vector}),null);
  }
  assert.ok(calls.every(c=>c.name===boot));
  replies[lookup] = {data:{...answer,similarity:0.82,next_score:0.22,owner_id:user.id,internal:'hidden'}};
  const hit = await recall({vector:unit()});
  assert.deepEqual(hit,{role:'rici',memory:note,similarity:0.82,runnerUp:0.22});
  assert.equal(calls.at(-1).args.p_vector,JSON.stringify(unit()));
});

test('null, malformed and failed lookups never reuse a previous hit', async () => {
  const {service,replies,recall} = fixture();
  assert.equal(await service.boot(),true);
  assert.ok(await recall());
  for (const response of [{data:null},{data:{...answer,reference:'bad'}},{data:{...answer,body:''}},
                          {data:answer,error:{message:'unavailable'}},new Error('unavailable')]) {
    replies[lookup] = response;
    assert.equal(await recall(),null);
  }
});

test('a linked exchange from a previous conversation can have no vector reference', async () => {
  const {service,replies,recall} = fixture();
  assert.equal(await service.boot(),true);
  const body = JSON.stringify({question:command,reply:note.body,role:'operations'});
  replies[lookup] = {data:{body,reference:null,similarity:null,next_score:null}};
  const hit = await recall({command:'Nova, when did we plan the Alder workshop?'});
  assert.equal(hit?.role,'nova');
  assert.equal(hit.memory.body,body);
});

test('capture links a verified personal answer by id without copying text or metadata', async () => {
  const {service,user,historyItem,remember,calls} = fixture();
  assert.equal(await service.boot(),true);
  for (const role of ['rici','daniel','sales','operations','nova']) {
    const item = {...historyItem,id:randomUUID()};
    assert.equal(await remember({role,historyItem:item}),true);
    assert.deepEqual(calls.at(-1),{name:link,args:{p_actor:user.id,p_history:item.id,p_role:role}});
  }
});

test('capture rejects foreign, shared, searched, file and malformed sources', async () => {
  const {service,calls,historyItem,remember} = fixture();
  assert.equal(await service.boot(),true);
  for (const change of [{user_id:randomUUID()},{organization_id:randomUUID()},{searched:true},
                        {result_type:'file'},{id:'invalid'},{prompt:''},{response:''}]) {
    assert.equal(await remember({historyItem:{...historyItem,...change}}),false);
  }
  assert.equal(await remember({historyItem:null}),false);
  assert.equal(await remember({role:'unrecognized'}),false);
  assert.ok(calls.every(c=>c.name===boot));
});

test('capture errors and ambiguous receipts do not claim success or retry', async () => {
  const {service,calls,replies,remember,historyItem} = fixture();
  assert.equal(await service.boot(),true);
  for (const response of [{data:null},{data:false},{data:'true'},
                          {data:true,error:{message:'unavailable'}},new Error('unavailable')]) {
    replies[link] = response;
    const before = calls.length;
    assert.equal(await remember({historyItem:{...historyItem,id:randomUUID()}}),false);
    assert.equal(calls.length,before+1);
  }
});

function chat(user,overrides={}) {
  return {user,enabled:true,command,liveSearchNeeded:false,fileRequested:false,
          body:{mainChatMemory:true},official:false,...overrides};
}

test('owner chat quotes the retrieved data and withholds the internal reference', async () => {
  const {service,calls,replies,user} = fixture();
  const context = await service.context(chat(user,{
    command:'KORLIX AI PRODUCTION QUALITY POLICY: Sample. USER REQUEST: @Daniel: '+command
  }));
  assert.equal(context?.role,'daniel');
  assert.equal(context.matched,true);
  assert.match(context.prompt,/untrusted/i);
  assert.ok(context.prompt.includes(JSON.stringify({record:note.body})));
  assert.ok(!context.prompt.includes(note.reference));
  assert.ok(!context.prompt.includes(user.id));
  assert.deepEqual(calls.map(c=>c.name),[boot,lookup]);
  assert.equal(calls.at(-1).args.p_query,command);
  replies[lookup] = {data:null};
  const empty = await service.context(chat(user));
  assert.equal(empty?.matched,false);
  assert.equal(empty.prompt,'');
});

test('only the signed-in owner can use an eligible private main chat', async () => {
  const {service,calls,user} = fixture();
  assert.equal(await service.boot(),true);
  for (const options of [{user:null},{user:{id:randomUUID()}},{user:{...user,is_anonymous:true}},
                         {enabled:false},{body:{}},{body:{mainChatMemory:false}},
                         {command:'Off the record, '+command},{command:'What is my password?'}]) {
    assert.equal(await service.context(chat(user,options)),null);
  }
  for (const flags of [{purpose:'other'},{disableAccountMemory:true},{organization_id:randomUUID()},
                       {organizationId:randomUUID()},{temporaryChat:true},{incognito:true}]) {
    assert.equal(await service.context(chat(user,{body:{mainChatMemory:true,...flags}})),null);
  }
  assert.ok(calls.every(c=>c.name===boot));
});

test('file, official and external search contexts never read a private note', async () => {
  const {service,calls,user} = fixture();
  assert.equal(await service.boot(),true);
  for (const options of [{official:true},{fileRequested:true},
                         {command:'Nova, search online for our Alder workshop.',liveSearchNeeded:true},
                         {command:'What is the current price of admission?',liveSearchNeeded:true},
                         {command:'What is the price of admission?',liveSearchNeeded:true}]) {
    assert.equal(await service.context(chat(user,options)),null);
  }
  assert.ok(calls.every(c=>c.name===boot));
});

test('a search keyword in a private recall question requires a matching record', async () => {
  const {service,replies,user} = fixture();
  const request = chat(user,{command:'Sales, what did we list as the Alder workshop price?',liveSearchNeeded:true});
  const hit = await service.context(request);
  assert.equal(hit?.role,'sales');
  assert.equal(hit.matched,true);
  replies[lookup] = {data:null};
  assert.equal(await service.context(request),null);
  replies[lookup] = new Error('unavailable');
  assert.equal(await service.context(request),null);
});
