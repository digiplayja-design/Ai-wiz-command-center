import {timingSafeEqual} from 'node:crypto';

const whole = value => Number.isSafeInteger(value) && value >= 0;
const validKey = key => typeof key === 'string' && /^[0-9a-fA-F]{64}$/.test(key);

function authenticated(req, key) {
  const value = req.headers?.authorization;
  if (!validKey(key) || typeof value !== 'string' || !/^Bearer [0-9a-fA-F]{64}$/.test(value)) return false;
  if (req.headersDistinct?.authorization && req.headersDistinct.authorization.length !== 1) return false;
  return timingSafeEqual(Buffer.from(key, 'ascii'), Buffer.from(value.slice(7), 'ascii'));
}
function link(value) {
  try {
    const url = new URL(value);
    if (url.protocol==='https:' && !url.username && !url.password && !url.search) return url.href;
  } catch {}
  return null;
}

export function installWorkdesk(app, {database,env}) {
  const key = env.NOVA_WORKDESK_KEY;
  const url = link(env.NOVA_WORKDESK_URL);
  // Separate service credential. No user tokens, actor IDs, delegation or free text.
  app.post('/api/social/ai_team/workdesk',async(req,res) => {
    res.set('Cache-Control','private, no-store');
    const fail = code => res.status(code).json({ok:false});
    try {
      if (!authenticated(req,key)) return fail(401);
      const body = req.body;
      if (!body || typeof body!=='object' || Array.isArray(body)
          || Object.keys(body).sort().join(',')!=='pending,version'
          || !Object.hasOwn(body,'pending') || !Object.hasOwn(body,'version')
          || !whole(body.pending) || !whole(body.version)
          || (req.query && Object.keys(req.query).length)) return fail(400);
      const {data,error} = await database.rpc('korlix_ai_workdesk_sync_v1',{
        p_version:body.version, p_pending:body.pending
      });
      if (error || data?.ok!==true || !whole(data.version) || !whole(data.pending)
          || data.version<body.version) return fail(503);
      return res.status(200).json({ok:true,version:data.version,pending:data.pending});
    } catch { return fail(503); }
  });

  // A missing integration must not break ordinary Social and Messenger access.
  return async actor => {
    if (!url || !validKey(key)) return null;
    try {
      const {data,error} = await database.rpc('korlix_ai_workdesk_notice_v1',{p_actor:actor});
      if (error || !whole(data?.pending)) return null;
      return data.pending ? {pending:data.pending,url} : {pending:0};
    } catch { return null; }
  };
}
