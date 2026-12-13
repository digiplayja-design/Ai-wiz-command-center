const riciVideoWebOrigins = new Set([
  'https://korlix-rici-live-studio.digiplayja.chatgpt.site',
  'https://rici-investing-room.digiplayja.chatgpt.site',
]);

export function exposeRiciVideoHeaders(req, res) {
  if (req.get('x-korlix-rici-avatar') !== '1' || req.get('x-korlix-video-meter') !== 'monthly-v1') return;
  res.vary('Origin');
  if (riciVideoWebOrigins.has(req.get('Origin'))) {
    res.append('Access-Control-Expose-Headers', 'X-Korlix-Rici-Avatar-Token, X-Korlix-Video-Meter');
  }
}

/** Mint a short-lived avatar token only for a signed-in, allowlisted beta tester. */
export async function assertRiciPilotAccess(user, env = process.env, database) {
  const testers = new Set((env.RICI_AVATAR_BETA_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
  let allowed = false;
  if (user?.id && user.email_confirmed_at) {
    allowed = testers.has(String(user.email || '').trim().toLowerCase());
    if (!allowed && database) {
      const {data,error} = await database.from('korlix_user_feature_entitlements')
        .select('expires_at').eq('user_id',user.id).eq('feature_key','rici_video_pilot').eq('status','active');
      if (error) throw Object.assign(new Error('Rici pilot access could not be checked.'), {statusCode:503});
      allowed = data?.some(row => row.expires_at === null || Date.parse(row.expires_at) > Date.now());
    }
  }
  if (!allowed) {
    throw Object.assign(new Error('This account does not have access to the Rici avatar beta.'), {statusCode: 403});
  }
  if (!env.RICI_AVATAR_BETA_KEY || !env.RICI_AVATAR_BETA_ID) {
    throw Object.assign(new Error('The Rici avatar pilot is currently closed.'), {statusCode: 503});
  }
}
export async function createRiciAvatarToken({user, maxSeconds, env = process.env, request = fetch, database}) {
  await assertRiciPilotAccess(user, env, database);
  if (!Number.isFinite(maxSeconds) || maxSeconds < 1) {
    throw Object.assign(new Error('There is no call time available.'), {statusCode: 403});
  }
  const config = {
    name: 'Rici',
    avatarId: env.RICI_AVATAR_BETA_ID,
    avatarModel: 'cara-4.1-express',
    enableAudioPassthrough: true,
    maxSessionLengthSeconds: Math.min(180, Math.floor(maxSeconds)),
    directorNotes: {
      expressivity: 0.25,
      customStylePrompt: 'Speak as if chatting across a table. Keep the jaw relaxed, with small mouth movements that follow each sound and stop during pauses.'
    }
  };
  const unavailable = () => Object.assign(new Error('Rici’s avatar is unavailable. You can still start a voice-only call.'), {statusCode: 503});
  try {
    const result = await request('https://api.anam.ai/v1/auth/session-token', {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {Authorization: 'Bearer ' + env.RICI_AVATAR_BETA_KEY, 'Content-Type': 'application/json'},
      body: JSON.stringify({personaConfig: config})
    });
    if (!result.ok) throw unavailable();
    const {sessionToken} = await result.json();
    if (typeof sessionToken !== 'string' || !sessionToken) throw unavailable();
    return sessionToken;
  } catch { throw unavailable(); }
}
