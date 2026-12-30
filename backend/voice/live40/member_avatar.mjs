export async function createLive40MemberAvatar({user,reservation,env=process.env,request=fetch,performanceNotes}) {
  if (env.KORLIX_LIVE40_MEMBERS_ENABLED!=='true' || env.KORLIX_GAS2_MODE!=='enforce' ||
      !env.RICI_AVATAR_BETA_KEY || !env.RICI_AVATAR_BETA_ID ||
      !user?.id || reservation?.userId!==user.id || !reservation.sessionId ||
      !reservation.video || !reservation.metered || !reservation.member ||
      !Number.isSafeInteger(reservation.maxSeconds) || reservation.maxSeconds>900)
    throw Object.assign(new Error('Video is unavailable.'),{statusCode:503});
  return mintRiciAvatar({maxSeconds:reservation.maxSeconds,env,request,performanceNotes});
}
async function mintRiciAvatar({maxSeconds,env=process.env,request=fetch,performanceNotes}) {
  if (!Number.isFinite(maxSeconds) || maxSeconds < 1) {
    throw Object.assign(new Error('There is no call time available.'), {statusCode: 403});
  }
  const config = {
    name: 'Rici',
    avatarId: env.RICI_AVATAR_BETA_ID,
    avatarModel: 'cara-4.1-express',
    enableAudioPassthrough: true,
    maxSessionLengthSeconds: Math.min(900, Math.floor(maxSeconds)),
    directorNotes: performanceNotes ?? {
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
      body: JSON.stringify({personaConfig: config,clientLabel:'korlix-ai-gas-v2',maxSessions:1})
    });
    if (!result.ok) throw unavailable();
    const {sessionToken} = await result.json();
    if (typeof sessionToken !== 'string' || !sessionToken) throw unavailable();
    return sessionToken;
  } catch { throw unavailable(); }
}
