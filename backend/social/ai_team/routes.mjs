import {installWorkdesk} from './workdesk.mjs';
import {preflight} from './preflight.mjs';
import {fileURLToPath} from 'node:url';
import {buildPump} from './worker/embedded.mjs';

const id = /^(?:(?:tech|mkt|rev)(?:0[1-9]|10)|ops01)$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const base = '/social/ai-team';
const fields = new Map(Object.entries({
  profiles:[], workdesk_notice:[], history:['agent_id'], follow:['agent_id'], unfollow:['agent_id'],
  send:['agent_id','content','request_id','consent'], approvals:[], resolve:['handle'],
  grant:['profile_id'], revoke:['profile_id'], report:['agent_id','reply_id','consent']
}));
function valid(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const allowed = fields.get(data.action);
  if (!allowed || Object.keys(data).length !== allowed.length+1) return false;
  return allowed.every(k => {
    const v=data[k];
    if (k==='consent') return v===true;
    if (typeof v!=='string') return false;
    if (k==='agent_id') return id.test(v);
    if (k==='content') return v.trim().length>0 && v.length<=2000 && !v.includes('\0');
    if (k==='handle') return /^@?[a-z0-9_]{3,24}$/i.test(v);
    return uuid.test(v);
  });
}
function clientConfig(env) {
  const url=(env.SUPABASE_URL||'').replace(/\/$/,'');
  const key=env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || '';
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) return null;
  if (/^sb_publishable_[a-zA-Z0-9_-]{12,}$/.test(key)) return {url,key};
  // Legacy projects can use their public anon token. Never expose a privileged token.
  try {
    if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return null;
    const claim=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString('utf8'));
    if (claim.role==='anon' && claim.ref===new URL(url).hostname.split('.')[0]) return {url,key};
  } catch {}
  return null;
}
export function installTeam(app,{authenticate,database,reportSocialAiReply,env=process.env,logger=console,autoStart=true,pump}={}) {
  const worker=pump??buildPump({database,env,logger,autoStart});
  const config=clientConfig(env);
  if (worker.ready && autoStart && !pump) void preflight({database,env,logger});
  const origin=env.RENDER_EXTERNAL_URL || env.KORLIX_AI_PUBLIC_URL || '';
  const assets=/^https:\/\/[a-z0-9.-]+$/i.test(origin) ? origin : '';
  const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' "+(config?.url||'')+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
  const files=new Map(['index.html','team.css','team.js'].map(name=>[name,fileURLToPath(new URL('web/'+name,import.meta.url))]));
  for(const name of files.keys()) {
    app.get(base+'/'+(name==='index.html'?'':name),(req,res)=>{
      if(name==='index.html' && !req.path.endsWith('/')) return res.redirect(302,base+'/');
      res.set({'Cache-Control':'no-store','Content-Security-Policy':csp,'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});
      return res.sendFile(files.get(name));
    });
  }
  app.get(base+'/config.json',(_req,res)=>{
    res.set('Cache-Control','no-store');
    return config ? res.json(config) : res.status(503).json({error:'Social sign-in unavailable.'});
  });
  app.get(base+'/avatars/:filename',(req,res)=>{
    const file=req.params.filename;
    if (!file.endsWith('.webp') || !id.test(file.slice(0,-5))) return res.sendStatus(404);
    res.set({'Cache-Control':'public, max-age=3600','X-Content-Type-Options':'nosniff'});
    return res.sendFile(fileURLToPath(new URL('avatars/'+file,import.meta.url)));
  });
  const privateNotice=installWorkdesk(app,{database,env});
  app.post('/api/social/ai_team',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const fail=(n,reason)=>res.status(n).json({error:reason});
    try {
      const user=await authenticate(req,res);
      if(!user) return;
      if(!valid(req.body)) return fail(400,'Check your request and confirm AI processing before sending.');
      const {action,consent,...params}=req.body;
      if(action==='workdesk_notice') {
        const notice=worker.ready ? await privateNotice(user.id) : null;
        return res.json(notice ? {workdesk:notice} : {});
      }
      if(action==='send'&&!worker.ready) return fail(503,'AI replies are temporarily unavailable.');
      // Resolve a report exclusively from this viewer's currently authorized
      // history. Never accept client-supplied content or a target member ID.
      const reporting=action==='report';
      const {data,error}=await database.rpc('korlix_ai_social_v1',{
        p_action:reporting?'history':action,p_actor:user.id,
        p_data:reporting?{agent_id:params.agent_id}:params
      });
      if(error?.code==='42501') return fail(403,'Access unavailable. Check your Social profile or messaging approval.');
      if(error?.code==='22023') return fail(action==='resolve'?404:400,'Member or request unavailable.');
      if(error?.code==='P0001') return /limit/i.test(error.message||'') ?
        fail(429,'Reply limit reached. Please try later.') : fail(409,'A reply may already be pending. Refresh the chat.');
      if(error || !data) return fail(503,'KORLIX AI team is temporarily unavailable.');
      if(reporting) {
        if(typeof reportSocialAiReply!=='function'||!Array.isArray(data.messages))
          return fail(503,'Reporting is temporarily unavailable.');
        const matches=data.messages.filter(m=>m?.id===params.reply_id);
        const reply=matches[0];
        if(matches.length!==1||reply.role!=='assistant'||reply.status!=='done'||
           typeof reply.content!=='string'||!reply.content.trim())
          return fail(404,'This reply is unavailable. Refresh the conversation.');
        try {
          const reportId=await reportSocialAiReply(user.id,params.agent_id,reply.content);
          if(typeof reportId!=='string'||!reportId.startsWith('korlix_report_')||!uuid.test(reportId.slice(14)))
            return fail(503,'Reporting is temporarily unavailable.');
          return res.json({ok:true,reportId});
        } catch (err) {
          if(err?.statusCode===429) {
            if(Number.isInteger(err.retryAfter)&&err.retryAfter>0) res.set('Retry-After',String(err.retryAfter));
            return fail(429,'Too many reports. Please try again later.');
          }
          if(err?.statusCode===413) return fail(413,'The reply is too large to report.');
          return fail(503,'Reporting is temporarily unavailable.');
        }
      }
      if(action==='profiles') {
        data.can_message=Boolean(data.can_message && worker.ready);
        data.profiles=data.profiles.map(p=>{
          if (!id.test(p.agent_id) || p.is_ai!==true) throw Error('invalid_profile');
          return {...p,avatar_url:assets+base+'/avatars/'+p.agent_id+'.webp'};
        });
      }
      // The notice is never appended to messages or a public profile.
      if(worker.ready && ((action==='profiles' && data.can_message && data.profiles.some(p=>p.agent_id==='ops01'))
          || (action==='history' && params.agent_id==='ops01'))) {
        const notice=await privateNotice(user.id);
        if(notice) data.workdesk=notice;
      }
      if(action==='send') void worker.wake();
      return res.json(data);
    } catch { return fail(503,'Refresh to check the status of this request.'); }
  });
  logger.info?.('KORLIX AI directory readiness',{webAuth:!!config,dispatcher:worker.ready,avatarOrigin:!!assets});
}
