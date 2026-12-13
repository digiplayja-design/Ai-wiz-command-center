import { createHash } from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
import { AppStudioError, fail, specRequest, decodeSpec } from './model.mjs';
import { verifyDesign } from './verification.mjs';

const parse = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 16 * 1024 * 1024, fields: 8, fieldSize: 24000 },
}).single('reference');
const modes = ['quick', 'professional', 'autonomous'];
let uploading = 0;
export async function parseBuild(q, r) {
  if (q.is('multipart/form-data')) {
    if (uploading >= 3) fail('Reference uploads are busy. Try again shortly.', 429);
    uploading++;
    try {
      await new Promise((resolve, reject) =>
        parse(q, r, (e) =>
          e ? reject(new AppStudioError('Use one image or MP4 of 16 MB or less.')) : resolve(),
        ),
      );
      try {
        q.body = JSON.parse(q.body.request);
      } catch {
        fail('The build request was incomplete.');
      }
      if (!q.file?.buffer.length || q.body?.referenceConsent !== true)
        fail('Confirm your reference before building.');
    } finally {
      uploading--;
    }
  }
  const b = q.body ?? {},
    mode = b.mode ?? 'quick';
  if (!modes.includes(mode)) fail('Choose a supported build option.');
  if (mode === 'autonomous' && b.backgroundConsent !== true)
    fail('Confirm background processing before starting.');
  const extra = mode === 'quick' ? {} : { mode };
  if (q.file) {
    const bytes = q.file.buffer;
    if (
      bytes.subarray(4, 8).toString() === 'ftyp' &&
      bytes.length > 24 &&
      /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(bytes.subarray(8, 12).toString())
    )
      extra.reference = 'video';
    else if (bytes.length <= 6 * 1024 * 1024) {
      const info = await sharp(bytes, { limitInputPixels: 24000000 })
        .metadata()
        .catch(() => null);
      if (!info || !['png', 'jpeg', 'webp'].includes(info.format) || info.pages > 1)
        fail('Use a JPG, PNG, WebP image or MP4 video.');
      extra.reference = 'sketch';
    } else fail('Use images up to 6 MB or MP4 video up to 16 MB.');
    extra.digest = createHash('sha256').update(bytes).digest('hex');
  }
  return extra;
}

export const studioRun = (r) => ({
  cancellable:
    r.state === 'running' && !!(r.studio?.mode || r.input?.request?.mode || r.input?.request?.reference),
  mode: r.studio?.mode || r.input?.request?.mode || 'quick',
  stage:
    r.state === 'completed'
      ? 'ready'
      : r.state === 'failed'
        ? r.studio?.stage === 'cancelled'
          ? 'cancelled'
          : 'failed'
        : r.studio?.stage || 'designing',
  checks: r.studio?.checks || [],
  repairs: r.studio?.repairs || 0,
});
export function studioWorker({
  database,
  clientFactory,
  call,
  logger = console,
  autoStart = true,
  verify = verifyDesign,
}) {
  const running = new Map();
  const job = async (actor, action, id, data = {}) => {
    const res = await database.rpc('korlix_studio_job', {
      p_actor: actor,
      p_action: action,
      p_id: id,
      p_data: data,
    });
    if (res.error?.code === '40001') fail(res.error.message, 422);
    if (res.error)
      fail(
        res.error.code === 'P0002' ? 'Build not found.' : 'Build status could not be confirmed.',
        res.error.code === 'P0002' ? 404 : 503,
      );
    return res.data;
  };
  const progress = async (ctx, fields) => {
    const state = await job(ctx.owner, 'progress', ctx.id, { ...fields, lease: ctx.lease });
    if (state.state !== 'running') throw new AppStudioError('Build ended.', 409);
  };
  async function cleanup(client, provider, file) {
    if (file)
      await client.files
        .delete(file, { timeout: 10000, maxRetries: 0 })
        .catch(() => logger.warn('App Studio reference expiry pending'));
    if (provider)
      await client.responses
        .delete(provider, { timeout: 10000, maxRetries: 0 })
        .catch(() => logger.warn('App Studio response cleanup pending'));
  }
  async function cancelProvider(client, id) {
    if (id)
      await client.responses
        .cancel(id, { timeout: 10000, maxRetries: 0 })
        .catch(() => logger.warn('App Studio cancellation not confirmed by provider'));
  }
  async function failed(ctx, e) {
    const msg =
      e instanceof AppStudioError && e.status !== 409 ? e.message : 'KORLIX could not complete this build.';
    await job(ctx.owner, 'fail', ctx.id, {
      lease: ctx.lease,
      error: msg.includes('credit') ? msg : msg + ' Your credit was returned.',
    }).catch(() => logger.warn('App Studio build requires recovery'));
  }
  async function check(ctx, answer, input, client, media = []) {
    let repairs = ctx.repairs || 0;
    for (;;) {
      await progress(ctx, { stage: 'testing', repairs });
      let spec, checks;
      try {
        spec = decodeSpec(answer, ctx.mode);
        checks = await verify(spec);
      } catch (e) {
        if (
          repairs >= (ctx.mode === 'autonomous' ? 2 : ctx.mode === 'professional' ? 1 : 0) ||
          answer?.status !== 'completed' ||
          answer.output?.some((x) => x.content?.some((y) => y.type === 'refusal'))
        )
          throw e;
        repairs++;
        await progress(ctx, { stage: 'repairing', repairs });
        answer = await client.responses.create(
          specRequest(
            {
              ...input,
              diagnostic: e instanceof AppStudioError ? e.message : 'Renderer check failed',
              previousAttempt: String(answer.output_text || '').slice(0, 20000),
            },
            { advanced: true, media, repair: true },
          ),
          { maxRetries: 0, timeout: 75000, signal: ctx.abort.signal },
        );
        continue;
      }
      await progress(ctx, { stage: 'saving', checks });
      await job(ctx.owner, 'finish', ctx.id, { spec, checks, repairs, lease: ctx.lease });
      return;
    }
  }
  async function start(owner, run, file) {
    const { id, input } = run,
      mode = input.request.mode || 'quick',
      ctx = { id, owner, mode, abort: new AbortController() };
    running.set(id, ctx);
    let client,
      uploadId,
      provider,
      suspended = false;
    try {
      client = clientFactory();
      await progress(ctx, { mode, stage: file ? 'reading' : 'designing' });
      const media = [];
      if (input.request.reference === 'video') {
        const upload = await client.files.create(
          {
            purpose: 'user_data',
            file: new File([file.buffer], 'reference.mp4', { type: 'video/mp4' }),
            expires_after: { anchor: 'created_at', seconds: mode === 'autonomous' ? 90000 : 3600 },
          },
          { maxRetries: 0, timeout: 60000, signal: ctx.abort.signal },
        );
        uploadId = upload.id;
        media.push({ type: 'input_video_reference', execution: 'server', file_id: uploadId });
      } else if (file) {
        const img = await sharp(file.buffer, { limitInputPixels: 24000000 })
          .rotate()
          .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 88 })
          .toBuffer();
        media.push({ type: 'input_image', image_url: 'data:image/jpeg;base64,' + img.toString('base64') });
      }
      await progress(ctx, { stage: mode === 'autonomous' ? 'planning' : 'designing' });
      const answer = await client.responses.create(
        specRequest(input, { advanced: mode !== 'quick', persistent: mode === 'autonomous', media }),
        { maxRetries: 0, timeout: mode === 'autonomous' ? 60000 : 240000, signal: ctx.abort.signal },
      );
      if (mode === 'autonomous') {
        provider = answer.id;
        if (!provider) throw Error('Missing provider id');
        if (['queued', 'in_progress'].includes(answer.status)) {
          await progress(ctx, {
            stage: 'building',
            provider,
            file: uploadId || null,
            pollAt: new Date().toISOString(),
          });
          suspended = true;
          return;
        }
      }
      await check(ctx, answer, input, client, media);
    } catch (e) {
      if (client && provider) await cancelProvider(client, provider);
      await failed(ctx, e);
    } finally {
      running.delete(id);
      if (client && !suspended) await cleanup(client, provider, uploadId);
    }
  }
  async function resume(row) {
    const { studio, id, owner_id: owner } = row,
      ctx = {
        id,
        owner,
        lease: studio.lease,
        mode: 'autonomous',
        repairs: studio.repairs,
        abort: new AbortController(),
      };
    const client = clientFactory();
    let settled = false;
    running.set(id, ctx);
    try {
      if (Date.now() - Date.parse(row.created_at) > 86400000) {
        await cancelProvider(client, studio.provider);
        throw new AppStudioError('The build reached its time limit.', 422);
      }
      let response;
      try {
        response = await client.responses.retrieve(
          studio.provider,
          {},
          { maxRetries: 0, timeout: 25000, signal: ctx.abort.signal },
        );
      } catch (e) {
        if (![400, 401, 403, 404].includes(e.status)) return;
        throw e;
      }
      if (['queued', 'in_progress'].includes(response.status)) return;
      const run = await call(owner, 'run_get', id);
      if (run.state === 'running') {
        const media = studio.file
          ? [{ type: 'input_video_reference', execution: 'server', file_id: studio.file }]
          : [];
        await check(ctx, response, run.input, client, media);
      }
      settled = true;
    } catch (e) {
      if (e instanceof AppStudioError && e.status === 503) return;
      await failed(ctx, e);
      settled = true;
    } finally {
      running.delete(id);
      if (settled) await cleanup(client, studio.provider, studio.file);
      else await job(owner, 'wait', id, { lease: ctx.lease }).catch(() => {});
    }
  }
  let busy = false;
  async function tick() {
    if (busy || !database || !clientFactory) return;
    busy = true;
    try {
      const rows = await job(null, 'claim', null);
      await Promise.allSettled(rows.map(resume));
    } catch {
      logger.warn('App Studio worker will retry');
    } finally {
      busy = false;
    }
  }
  const timer = autoStart && database && clientFactory ? setInterval(tick, 15000) : null;
  timer?.unref();
  async function cancel(owner, id) {
    const run = await call(owner, 'run_get', id);
    if (!run.input?.request?.mode && !run.input?.request?.reference)
      fail('Only advanced or reference builds can be cancelled.', 409);
    const result = await job(owner, 'cancel', id);
    if (result.state === 'failed' && run.state === 'running') {
      running.get(id)?.abort.abort();
      if (result.provider) {
        const client = clientFactory();
        await cancelProvider(client, result.provider);
        await cleanup(client, result.provider, run.studio?.file);
      }
    }
    return call(owner, 'run_get', id);
  }
  return {
    start,
    tick,
    cancel,
    stop() {
      clearInterval(timer);
    },
  };
}
