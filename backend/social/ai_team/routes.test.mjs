import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installTeam} from './routes.mjs';
import {randomUUID} from 'node:crypto';
const user={id:randomUUID()};
function build({ready=true,auth=true,error=null,anon='sb_publishable_aaaaaaaaaaaaaaaaa'}={}) {
 const handlers={},calls=[],wake=[];
 const app={post:(p,f)=>handlers[p]=f,get:(p,f)=>handlers[p]=f};
 const authenticate=async(req,res)=>{if(auth)return user;res.status(401).json({error:'auth'})};
 const database={async rpc(name,args){calls.push([name,args]);return {data:{can_message:true,profiles:[{agent_id:'tech01',is_ai:true}]},error}}};
 const env={SUPABASE_URL:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',SUPABASE_ANON_KEY:anon,RENDER_EXTERNAL_URL:'https://example.com'};
 installTeam(app,{authenticate,database,pump:{ready,wake(){wake.push(1)}},env,logger:{}});
 const act=async(body,path='/api/social/ai_team')=>{
   const res={code:200,set(){},status(n){this.code=n;return this},json(v){this.body=v},sendStatus(n){this.code=n},sendFile(v){this.file=v}};
   await handlers[path]({body,params:body},res);return res;
 };
 return {act,calls,wake};
}
const msg={action:'send',agent_id:'tech01',content:'hi',request_id:randomUUID(),consent:true};
test('Only authenticated Social sessions can submit data.',async()=>{
 const {act,calls}=build({auth:false});assert.equal((await act(msg)).code,401);assert.equal(calls.length,0);
});
test('Require consent, bounded content, exact actions and a server-derived actor.',async()=>{
 const {act,calls,wake}=build();
 for(const input of [null,{action:'claim'},{...msg,consent:false},{...msg,consent:'true'},{...msg,actor:'someone'},{...msg,agent_id:'tech11'},{...msg,content:' '.repeat(2001)}])assert.equal((await act(input)).code,400);
 assert.equal(calls.length,0);
 await act(msg);assert.equal(wake.length,1);assert.equal(calls[0][1].p_actor,user.id);assert.equal(calls[0][1].p_data.consent,undefined);
});
test('Only valid public agent assets are returned.',async()=>{
 const {act}=build({ready:false});
 const p=await act({action:'profiles'});assert.equal(p.body.can_message,false);assert.equal(p.body.profiles[0].avatar_url,'https://example.com/social/ai-team/avatars/tech01.webp');
 assert.equal((await act(msg)).code,503);
 assert.equal((await act({filename:'invalid.webp'},'/social/ai-team/avatars/:filename')).code,404);
});
test('The web client receives only a public configuration.',async()=>{
 for(const anon of ['sb_secret_fake','invalid','eyJtest.'+Buffer.from('{"role":"service_role"}').toString('base64url')+'.fake']) {
 const {act}=build({anon});assert.equal((await act({},'/social/ai-team/config.json')).code,503)}
 const {act}=build();assert.equal((await act({},'/social/ai-team/config.json')).code,200);
});
test('Denials, limits and database errors stay private.',async()=>{
 for(const [code,expected] of [['42501',403],['P0001',429],['other',503]]){
 const {act,wake}=build({error:{code,message:'limit internal-details'}});const r=await act(msg);
 assert.equal(r.code,expected);assert.equal(JSON.stringify(r.body).includes('internal-details'),false);assert.equal(wake.length,0)}
});
test('Readiness uses one reserved, fixed prompt and no human messages.',async()=>{
 const {preflight}=await import('./preflight.mjs');
 const ops=[];
 const database={rpc:async(name,{p_action})=>{assert.equal(name,'korlix_ai_preflight_v1');ops.push(p_action);return {data:p_action!=='reserve'||ops.length===1}}};
 let requests=0;
 const fetchImpl=async(_,opts)=>{requests++;assert.equal(JSON.parse(opts.body).input.length,1);return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Check the screen orientation.'}]}]})};
 for(let i=0;i<2;i++) await preflight({database,env:{},logger:{},fetchImpl});
 assert.equal(requests,1);assert.deepEqual(ops,['reserve','ok','reserve']);
});
test('Only Nova joins Operations. No additional IDs or privileges.', async()=>{
 const {act,calls,wake}=build();
 const input={...msg,agent_id:'ops01'};
 assert.equal((await act({...input,agent_id:'ops02'})).code,400);
 assert.equal((await act({...input,action:'grant'})).code,400);
 assert.equal((await act({...input,consent:false})).code,400);
 assert.equal((await act(input)).code,200);
 assert.equal(calls.length,1);assert.equal(calls[0][1].p_data.agent_id,'ops01');
 assert.equal(wake.length,1);
 const avatar=await act({filename:'ops01.webp'},'/social/ai-team/avatars/:filename');
 assert.ok(avatar.file.endsWith('/avatars/ops01.webp'));
 assert.equal((await act({filename:'ops02.webp'},'/social/ai-team/avatars/:filename')).code,404);
});
