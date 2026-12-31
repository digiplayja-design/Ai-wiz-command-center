// This endpoint can only read published clips. A cache miss never starts a job.
const MAX_BYTES = 2_000_000;
const MAX_BASE64 = Math.ceil(MAX_BYTES / 3) * 4;

/** The publisher produces a 44-byte header and mono 24 kHz signed 16-bit PCM. */
export function validateWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length <= 44 || bytes.length > MAX_BYTES ||
      bytes.length % 2 !== 0 ||
      bytes.toString('latin1', 0, 4) !== 'RIFF' ||
      bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
      bytes.readUInt32LE(16) !== 16 || bytes.readUInt16LE(20) !== 1 ||
      bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== 24_000 ||
      bytes.readUInt32LE(28) !== 48_000 || bytes.readUInt16LE(32) !== 2 ||
      bytes.readUInt16LE(34) !== 16 || bytes.toString('latin1', 36, 40) !== 'data' ||
      bytes.readUInt32LE(40) !== bytes.length - 44) {
    throw new Error('Invalid tutorial audio');
  }
  return bytes;
}

function validStep(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 2 || !Object.hasOwn(body, 'lesson') ||
      !Object.hasOwn(body, 'step')) return false;
  const {lesson, step} = body;
  return typeof lesson === 'string' && lesson.length > 0 && lesson.length <= 95 &&
    lesson === lesson.trim().toLowerCase() && !/[\x00-\x1f\x7f]/.test(lesson) &&
    Number.isInteger(step) && step >= 0 && step <= 2;
}

export function registerPlayback(app, {database, requireUser}) {
  app.post('/api/guides/rici30', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const refuse = status => res.status(status).json({error: 'Tutorial audio unavailable.'});
    if (!req.is('application/json') || !validStep(req.body)) return refuse(400);
    const {lesson, step} = req.body;
    let user;
    try {
      user = await requireUser(req);
    } catch {
      return refuse(401);
    }
    if (!user || typeof user.id !== 'string' || !user.id.trim() || user.is_anonymous) {
      return refuse(401);
    }
    try {
      const profile = await database.from('user_profiles').select('id,is_disabled')
        .eq('id', user.id).maybeSingle();
      if (profile.error) return refuse(503);
      if (profile.data?.id !== user.id || profile.data.is_disabled !== false) return refuse(403);

      const mapped = await database.from('korlix_guide177_map').select('lesson,step,clip')
        .eq('lesson', lesson).eq('step', step).maybeSingle();
      if (mapped.error) return refuse(503);
      if (!mapped.data || mapped.data.lesson !== lesson || mapped.data.step !== step) return refuse(404);
      const {clip} = mapped.data;
      if (typeof clip !== 'string' || !/^[0-9a-f]{64}$/.test(clip)) return refuse(503);

      const recording = await database.from('korlix_guide177_lines').select('clip,wav')
        .eq('clip', clip).maybeSingle();
      const encoded = recording.data?.wav;
      if (recording.error || recording.data?.clip !== clip || typeof encoded !== 'string' ||
          encoded.length > MAX_BASE64) return refuse(503);
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) return refuse(503);
      validateWav(bytes);
      if (!req.aborted && !res.destroyed) return res.type('audio/wav').send(bytes);
    } catch {
      if (!res.headersSent && !res.destroyed) return refuse(503);
    }
  });
}
