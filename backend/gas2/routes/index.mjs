// Exact owner Hub routes. Ingress data never supplies a unit price, an owner
// identity, a quota, a provider model ID, or a successful job receipt.
import {createHash} from 'node:crypto';

const server = Symbol.for('korlix.gas2.routes');
const studio = Symbol.for('korlix.gas2.studio');
const workflow = Symbol.for('korlix.gas2.workflow');
const parsed = Symbol.for('korlix.gas2.multipart');
const pages = Symbol.for('korlix.gas2.pages');
const models = Object.freeze({
  astra:'gpt-6.3-astra', sol:'gpt-6.2-sol', terra:'gpt-6.1-terra', luna:'gpt-6-luna',
});
const image = 'gpt-image-2.6-sunburst';
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const fields = t => object(t) ? t : {};
const paths = new Set(['/api/generate','/api/video/generate','/api/image/create']);
const fileRoutes = /^\/api\/(?:image\/improve|video\/image-to-video|analyze-documents?|credit-dispute-letters|live-docs\/jobs|live-convo\/agents\/[^/]+\/(?:training|memory)-files\/analyze|app-studio\/projects\/[^/]+\/build)$/i;
const segment = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
const receiptId = /^[A-Za-z0-9_.:-]{1,256}$/;
const bad = () => {throw Object.assign(new Error('Invalid AI request.'), {
  code:'invalid_request', status:400, statusCode:400,
});};
const pathOf = req => typeof req?.path === 'string' ?
  req.path.split('?')[0].replace(/\/$/,'') : '';
const kindOf = req => String(req?.method || '').toUpperCase();
const decoded = raw => {try{return decodeURIComponent(raw);}catch{return bad();}};
const hash = value => createHash('sha256').update(value).digest('hex');
const agentKey = value => {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,95}$/i.test(value)) bad();
  return segment.test(value) ? value : 'agent.'+hash(value);
};
const spec = (feature, units=1, extra={}) => {
  if (!Number.isSafeInteger(units) || units < 1 || units > 86400) bad();
  return {feature,units,...extra};
};
const job = (feature, family, units=1, extra={}) =>
  spec(feature, units, {async:true,family,...extra});

// Only these three destinations occur in korlixResumableJsonJobs. The outer
// request preflights exactly the same normalized payload as the inner POST.
// The inner request alone holds, spends, and releases the reservation.
export function unwrap(req) {
  if (kindOf(req) !== 'POST' || pathOf(req).toLowerCase() !== '/api/korlix/jobs') return null;
  const {endpoint,payload}=fields(req.body);
  if (typeof endpoint !== 'string' || !paths.has(endpoint.trim()) || !object(payload)) bad();
  return {method:'POST',path:endpoint.trim(),query:{},headers:req.headers||{},
    body:payload,[server]:req[server]};
}

function chat(req,b) {
  const raw=b.command || b.prompt;
  if (typeof raw !== 'string' || !raw.trim()) bad();
  const command=raw.trim(), source=b.source;
  const copy=source==='korlix_copybox' && b.purpose==='copy_box_rewrite';
  const esha=source==='esha_by_korlix' && b.purpose==='esha_consultation';
  const selected=b.mainChatMemory===true && !copy && !esha && b.chatProfile!==undefined;
  if (selected && (typeof b.chatProfile!=='string'|| !Object.hasOwn(models,b.chatProfile))) bad();
  const model=selected ? models[b.chatProfile] : models.astra;
  const opts={model,explicit:b.chatProfile!==undefined};
  if (source==='live40_roundtable') {
    let inquiry;
    try {inquiry=JSON.parse(command);} catch {bad();}
    if (!object(inquiry) || !/^(?:ops01|(?:tech|mkt|rev)(?:0[1-9]|10))$/.test(inquiry.id) ||
        !Array.isArray(inquiry.history) || inquiry.history.length>4 || command.length>12000 ||
        typeof inquiry.topic!=='string' || !inquiry.topic.trim() || inquiry.topic.length>1000 ||
        b.mainChatMemory===true || b.chatProfile!==undefined) bad();
    return spec('conference',1,{...opts,agent:agentKey(inquiry.id)});
  }
  const decision=req[server]?.chat?.(command,b);
  const bounded=decision ? decision.bounded===true : copy || esha || b.purpose==='resume_studio';
  // The installed backend passes its own exact search/file predicates. The
  // fallback is for source-only fixtures and includes deliberate research.
  const policy=decision || (bounded ? {} : {
    search:/current|today|now|latest|recent|2026|this year|news|score|standing|stats|ranking|best team|nba|basketball|football|soccer|baseball|stock|price|weather|president|ceo|trending/i.test(command),
    file:/pdf|word|docx|document|download|export|file|printable|save as|archivo|descargar|imprimible|fichier|télécharger|imprimable/i.test(command),
  });
  if (policy.search || (!bounded && /\b(deep research|web search|search the (web|internet)|internet research)\b/i.test(command)))
    return spec('research',1,opts);
  if (policy.file) return spec('document',1,opts);
  if (source==='app_studio') return spec('code',1,opts);
  if (selected && ['astra','sol'].includes(b.chatProfile)) return spec('reasoning',1,opts);
  // A server-side operation, not any client-selected feature/price, determines
  // whether the model has access to web tools, files and expensive workflows.
  if (!bounded && /\b(reason (carefully|deeply)|think (hard|deeply)|advanced reasoning|step.by.step (proof|derivation))\b/i.test(command))
    return spec('reasoning',1,opts);
  return spec('chat',1,{...opts,preserve:true});
}

function uploads(req,max) {
  const list=req.files || (req.file ? [req.file] : null);
  if (!list) return max;
  if (!Array.isArray(list) || !list.length || list.length>max) bad();
  const measured=req[pages]??list.length;
  if (!Number.isSafeInteger(measured)||measured<list.length||measured>max*100) bad();
  return measured;
}
function rateStudio(req,b) {
  if (b.op!=='submit') return null;
  const {kind}=b, measured=req[studio];
  if (b.approved!==true || !measured || measured.kind!==kind ||
      !Number.isSafeInteger(measured.cents) || measured.cents<1 || measured.cents!==b.cents) bad();
  // price() already decoded the uploaded recording/video, checked the file,
  // and chose the model. No price or duration is taken from user metadata.
  const {model,seconds}=measured;
  const options={model,preserve:true};
  if (kind==='analyze') return spec('business',1,options);
  if (kind==='transcribe') return spec('narration',Math.ceil(seconds),options);
  if (!['turbo','cinema','repair','repair4k','hdr'].includes(kind)) bad();
  return job(studioFeature(kind),'studio',Math.ceil(seconds),options);
}
function studioFeature(kind) {
  if (kind==='cinema'||kind==='repair4k') return 'cinematic';
  if (['repair','hdr','turbo'].includes(kind)) return 'video';
  return null;
}

export function classify(req) {
  const path=pathOf(req);
  if (kindOf(req)!=='POST') return null;
  const b=fields(req.body), p=path.toLowerCase();
  if (p==='/api/korlix/jobs') return classify(unwrap(req));
  const mime=req.headers?.['content-type'] ?? req.headers?.['Content-Type'];
  // These precise routes run again after their own original upload parser.
  if (fileRoutes.test(path) && !req[parsed] && !req.file && !req.files &&
      /^\s*multipart\/form-data(?:[;\s]|$)/i.test(mime || '')) return null;
  switch (p) {
    case '/api/generate': return chat(req,b);
    case '/api/image/create':
      return spec(Object.hasOwn(b,'logoBrief') ? 'logo' : 'image',1,{model:image});
    case '/api/image/improve': return spec('photo',1,{model:image});
    case '/api/logo/jobs': return job('logo','logo',1,{model:image});
    case '/api/video/generate': {
      const seconds=Number(b.seconds || 8);
      if (![8,12,16,20].includes(seconds)) bad();
      return job('video','clip',seconds,{preserve:true});
    }
    case '/api/video/image-to-video': {
      const provider=req[server]?.video?.(b);
      if (provider && !provider.supported) bad();
      // Provider durations are rounded differently. Reserve 15 s when the
      // installed adapter is absent. Never accept a caller-supplied model ID.
      return job(provider?.cinematic?'cinematic':'video','frame',provider?.seconds??15,{preserve:true});
    }
    case '/api/studio341': return rateStudio(req,b);
    case '/api/music/generate': return job('music','music',1,{preserve:true});
    case '/api/analyze-document':
    case '/api/analyze-documents':
    case '/api/credit-dispute-letters':
    case '/api/live-docs/jobs': {
      const n=uploads(req,p==='/api/analyze-document'?1:8);
      const instruction=[b.prompt,b.command,b.question,b.instructions].filter(x=>typeof x==='string').join(' ');
      const tax=/\b(?:tax (?:forms?|returns?|documents?|analysis|prep(?:aration)?)|IRS|1040|1099|W-?2)\b/i.test(instruction);
      const selected=p==='/api/analyze-documents' && b.chatProfile!==undefined;
      if (selected && (typeof b.chatProfile!=='string' || !Object.hasOwn(models,b.chatProfile))) bad();
      return spec(tax?'tax':'document',n,{model:selected?models[b.chatProfile]:models.astra,explicit:selected});
    }
    case '/api/ai-visibility/runs': return job('marketing','visibility',4);
    case '/api/seo-agent/runs': return job('marketing','seo');
    case '/api/contract-radar/jobs':
      if (!['discover','review'].includes(b.kind)) bad();
      return job(b.kind==='discover'?'research':'business','radar');
    case '/api/funnels/generate': return spec('marketing');
    case '/api/scheduling/ai/propose': return spec('business');
    case '/api/social/rici35': return spec('social',1,{agent:'tech01',model:models.luna});
  }
  let m;
  if (/^\/api\/live-docs\/jobs\/[^/]+\/revisions$/i.test(path)) return req[pages] ? spec('document',req[pages]) : null;
  if ((m=/^\/api\/live-convo\/agents\/([^/]+)\/(?:training|memory)-files\/analyze$/i.exec(path)))
    return spec('agent',uploads(req,5),{agent:agentKey(decoded(m[1]))});
  if (/^\/api\/directory\/owner\/[^/]+\/receptionist\/preview$/i.test(path)) return spec('support');
  if (/^\/api\/app-studio\/projects\/[^/]+\/build$/i.test(path)) {
    const mode=b.mode ?? 'quick';
    if (!['quick','professional','autonomous'].includes(mode)) bad();
    // A professional run can repair once. Autonomous runs can repair twice.
    return job('code','app',mode==='quick'?1:mode==='professional'?2:3,
      {background:mode==='autonomous',model:models.astra});
  }
  if (/^\/api\/agent-studio\/workflows\/[^/]+\/run$/i.test(path)) {
    const info=req[workflow];
    if (!info) return null; // Post-lookup guard re-enters with server-owned step.
    return job(info.multi?'multi_agent':'agent','workflow',1,{agent:agentKey(info.agent)});
  }
  if ((m=/^\/api\/pod\/episodes\/[^/]+\/(next|prepare|transcribe)$/i.exec(path))) {
    const turn=m[1].toLowerCase();
    if (turn==='transcribe') {
      const audio=b.audioBase64;
      if (typeof audio!=='string' || audio.length>2_000_000) bad();
      const wav=Buffer.from(audio,'base64');
      if (wav.length<=44 || wav.length>1440044 || wav.toString('base64')!==audio) bad();
      // The route accepts only mono, 24 kHz, 16-bit PCM after a 44-byte header.
      return spec('podcast',Math.ceil((wav.length-44)/48000),{turn});
    }
    return spec('podcast',40,{turn});
  }
  if (/^\/api\/live-studio\/shows\/[^/]+\/start$/i.test(path))
    return job('long_video','show',1800,{preserve:true,background:true});
  return null;
}

function key(family,id) {
  if (typeof id!=='string' || !receiptId.test(id)) return null;
  return family+':'+(id.length>65 ? hash(id) : id);
}
function resultState(state,family) {
  const s=String(state || '').toLowerCase();
  if (['failed','aborted','cancelled','canceled','rejected','expired','error','failure'].includes(s))
    return 'failed';
  if (['completed','done','succeeded','success','successful','finished'].includes(s) ||
      (family==='workflow' && ['review','awaiting_approval','needs_approval'].includes(s)) ||
      (family==='music' && s==='partial')) return 'completed';
  if (['queued','claimed','running','pending','pending_submission','submitting','processing',
       'in_progress','preparing','live','paused','scheduled','submitted','waiting'].includes(s)) return 'pending';
  return 'unknown';
}
function receipt(family,b) {
  switch(family) {
    case 'clip': return [b.videoId,b.status];
    case 'frame': return [b.jobId || b.id,b.status];
    case 'studio': return [b.id,b.status];
    case 'logo': return [b.jobId,b.status];
    case 'music': return [b.job?.id||b.jobId,b.job?.status||b.status];
    case 'app': case 'visibility': case 'seo': return [b.run?.id,b.run?.state];
    case 'workflow': return [b.workflow?.attempt_id,b.workflow?.state];
    case 'radar': return [b.job?.id,b.job?.state || b.job?.status];
    case 'show': return [b.show?.run_id,b.show?.state];
    default: return [];
  }
}

export function completion(spec,req,body,status) {
  const unknown={outcome:'unknown'}, failed={outcome:'failed'};
  if (!spec || !Number.isInteger(status)) return unknown;
  // A transport status alone cannot prove that an upstream dispatch failed.
  // These routes can time out or reject after receiving a provider receipt.
  if (status>=400 && status<500 && !spec.async && ![408,409,425,499].includes(status)
      && !body?.jobId && !body?.providerResponse && !body?.id && !body?.unknown && !body?.uncertain &&
      !body?.job && !body?.run && !body?.receipt && !body?.status && !body?.state) return failed;
  if (status<200 || status>=300 || !object(body)) return unknown;
  if (spec.async) {
    if (body.replayed===true || body.workflow?.replayed===true || body.gasReplayed===true)
      return failed;
    const [id,state]=receipt(spec.family,body), jobId=key(spec.family,id);
    if (!jobId) return unknown;
    const outcome=resultState(state,spec.family);
    const result={outcome,jobId};
    if (spec.family==='app' && outcome==='completed' && Number.isSafeInteger(body.run?.repairs) &&
        body.run.repairs>=0 && body.run.repairs<=2) result.units=1+body.run.repairs;
    if (spec.family==='show' && [900,1800].includes(body.show?.config?.durationSeconds))
      result.units=body.show.mode==='rehearsal'?60:body.show.config.durationSeconds;
    return result;
  }
  if (body.ok===false || body.success===false || body.error || body.status==='unknown' ||
      !Object.keys(body).length || status===202) return unknown;
  if (body.status==='failed') return failed;
  if (body.replayed===true || body.prepared===false || body.memorySaved!==undefined && body.creditsUsed===0)
    return failed; // No new provider work.
  if (spec.feature==='podcast') {
    if (body.turn===null && !body.audio) return failed;
    const duration=body.audio?.durationSeconds ?? body.durationSeconds;
    if (Number.isFinite(duration) && duration>0 && duration<=spec.units)
      return {outcome:'completed',units:Math.ceil(duration)};
    if (body.prepared!==true && typeof body.text!=='string') return unknown;
  }
  return {outcome:'completed'};
}

const callbacks=[
  [/^\/api\/video\/status\/([^/]+)$/i,'clip','video'],
  [/^\/api\/video\/image-to-video\/status\/([^/]+)$/i,'frame','video'],
  [/^\/api\/logo\/jobs\/([^/]+)$/i,'logo','logo'],
  [/^\/api\/music\/status\/([^/]+)$/i,'music','music'],
  [/^\/api\/seo-agent\/runs\/([^/]+)$/i,'seo','marketing'],
  [/^\/api\/ai-visibility\/runs\/([^/]+)$/i,'visibility','marketing'],
  [/^\/api\/app-studio\/runs\/([^/]+)$/i,'app','code'],
  [/^\/api\/contract-radar\/jobs\/([^/]+)$/i,'radar','research'],
  [/^\/api\/agent-studio\/workflows\/([^/]+)$/i,'workflow','agent'],
  [/^\/api\/live-studio\/shows\/([^/]+)$/i,'show','long_video'],
];

// Only a response from an existing authenticated owner lookup can complete
// a job. Route parameters, webhook input and client status fields never settle it.
export function callback(req,body,status) {
  if (status!==200 || !object(body)) return null;
  const p=pathOf(req);
  if (kindOf(req)==='POST' && p.toLowerCase()==='/api/studio341' && req.body?.op==='poll') {
    const feature=studioFeature(body.kind);
    if (!feature || body.id!==req.body.id) return null;
    const result=completion({async:true,family:'studio'},req,body,status);
    return result.jobId?{feature,...result}:null;
  }
  if (kindOf(req)!=='GET') return null;
  for (const [rx,family,feature] of callbacks) {
    const match=rx.exec(p);
    if (!match) continue;
    const [id]=receipt(family,body);
    const bound=family==='workflow'?body.workflow?.id:family==='show'?body.show?.id:id;
    let requested;
    try {requested=decodeURIComponent(match[1]);} catch {return null;}
    if (!bound || bound!==requested) return null;
    let category=feature;
    if (family==='radar' && body.job?.kind==='review') category='business';
    if (family==='workflow' && Array.isArray(body.workflow?.steps) &&
        new Set(body.workflow.steps.map(s=>s?.agent_id)).size>1)
      category='multi_agent';
    if (family==='frame' && req[server]?.video?.({})?.cinematic) category='cinematic';
    const result=completion({async:true,family},req,body,status);
    return result.jobId?{feature:category,...result}:null;
  }
  return null;
}
