import {createHmac, timingSafeEqual} from 'node:crypto';

const prefix = '/api/live-convo/avatar-beta/office';
const cookieName = 'korlix_rici_office_session';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const mime = {'anam-cue':'video/mp4', 'anam-visit':'video/mp4', 'anam-return':'video/mp4', 'anam-room':'image/jpeg', 'anam-working-room':'video/mp4',
  'anam-listening-office':'video/mp4','anam-consult-visit':'video/mp4','anam-consult-hold':'video/mp4','anam-consult-return':'video/mp4', voice:'audio/mpeg'};
const officeCuts=new Map([['cue','anam-cue'],['visit','anam-consult-visit'],['anam-visit','anam-consult-visit'],
  ['return','anam-consult-return'],['anam-return','anam-consult-return']]);
const lifetime = 210000;

export function officeAccess(secret, now = Date.now) {
  const signature = value => createHmac('sha256', secret).update('rici-office-v1\0' + value).digest('base64url');
  const options = {path: prefix, httpOnly: true, secure: true, sameSite: 'strict'};
  return {
    connected(res, userId) {
      if (!secret || !uuid.test(userId)) return;
      const claim = userId + '.' + (now() + lifetime);
      res.cookie(cookieName, claim + '.' + signature(claim), {...options, maxAge: lifetime});
    },
    ended(res) { res.clearCookie(cookieName, options); },
    read(req) {
      if (!secret) return null;
      const entry = (req.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='));
      if (!entry) return null;
      const [id, expiry, mac, extra] = entry.slice(cookieName.length + 1).split('.');
      const time = now();
      if (extra !== undefined || !uuid.test(id) || !/^\d{13}$/.test(expiry) || Number(expiry) <= time || Number(expiry) > time+lifetime || !/^[\w-]{43}$/.test(mac || '')) return null;
      return timingSafeEqual(Buffer.from(mac), Buffer.from(signature(id + '.' + expiry))) ? id : null;
    }
  };
}

export function mountOfficeRoutes(app, {database, requireUser, access}) {
  const files = new Map();
  async function tester(req) {
    const id = req.get('Authorization') ? (await requireUser(req)).id : access.read(req);
    if (!id) return null;
    const {data,error} = await database.from('korlix_rici_office_pilot').select('user_id,step_at').eq('user_id',id).maybeSingle();
    if (error) throw new Error('Office unavailable');
    return data;
  }
  app.use(prefix, (_req,res,next) => { res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}); next(); });
  app.get(prefix + '/status', async (req,res) => {
    try {
      const seat = await tester(req);
      return res.json({enabled:!!seat, remainingMs:seat?.step_at ? Math.max(0,Date.parse(seat.step_at)+180000-Date.now()) : 0});
    } catch { return res.status(503).json({enabled:false}); }
  });
  app.get(prefix + '/media/:clip', async (req,res) => {
    // Previously shipped clients request unversioned names. Serve the corrected cuts to those clients too.
    const name=req.params.clip;
    const clip=officeCuts.get(name)||name;
    try {
      if (!Object.hasOwn(mime,clip) || !(await tester(req))) return res.sendStatus(404);
      if (!files.has(clip)) {
        const {data,error} = await database.from('korlix_rici_office_media').select('part,payload').eq('clip',clip).order('part');
        if (error || !data?.length || data.some((row,i) => row.part !== i)) return res.sendStatus(503);
        files.set(clip,Buffer.concat(data.map(row=>Buffer.from(row.payload,'base64'))));
      }
      return res.type(mime[clip]).send(files.get(clip));
    } catch { return res.sendStatus(503); }
  });
  app.post(prefix + '/step', async (req,res) => {
    if (!req.is('application/json') || !uuid.test(req.body?.visitId || '') || typeof req.body?.confirm !== 'boolean') return res.sendStatus(400);
    const origin=req.get('origin');
    if (!req.get('Authorization') && origin !== 'https://chee-chai-chee-backend.onrender.com' && (origin || req.get('sec-fetch-site')!=='same-origin')) return res.sendStatus(403);
    try {
      const seat = await tester(req);
      if (!seat) return res.sendStatus(403);
      if (req.body.cancel===true && req.body.confirm===false) {
        const {error}=await database.rpc('korlix_rici_office_cancel',{p_user:seat.user_id,p_visit:req.body.visitId});
        return error ? res.sendStatus(503) : res.json({released:true});
      }
      const {data,error} = await database.rpc('korlix_rici_office_step',{p_user:seat.user_id,p_visit:req.body.visitId,p_confirm:req.body.confirm});
      if (error || !data) return res.sendStatus(503);
      return res.json(data);
    } catch { return res.sendStatus(503); }
  });
}
