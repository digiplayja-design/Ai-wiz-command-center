// Separate opt-in credentials and worker. This path never starts a call,
// registers a social subscription, or reads caller/contact information.
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { createApnsHttp2Transport, nativeAppIds, validateSocialNativeSubscription } from '../social/native_push_providers.mjs';
import { fail, uuid } from './core.mjs';

const app = nativeAppIds.korlix_ai;
const messages = Object.freeze({
  test: 'Your K-Nova test alert arrived.',
  lead: 'You have a new sales lead.',
  callback: 'You have a new callback request.',
});
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
const unavailable = () => fail('K-Nova alerts are temporarily unavailable.', 503);

function productionToken({token, app_id, environment}) {
  try {
    return validateSocialNativeSubscription({provider: 'apns', token, app_id, environment},
      {SOCIAL_NATIVE_APNS_APP_ID: app}).token;
  } catch {
    fail('Register this iPhone with the production KORLIX AI app.');
  }
}

function credentials(env, now) {
  const kid = env.KORLIX_KNOVA_APNS_KEY_ID, iss = env.KORLIX_KNOVA_APNS_TEAM_ID;
  if (![kid, iss].every(value => typeof value === 'string' && /^[A-Z0-9]{10}$/.test(value))) return;
  const raw = env.KORLIX_KNOVA_APNS_PRIVATE_KEY.trim().replaceAll('\\n', '\n');
  const key = createPrivateKey(raw.startsWith('-----BEGIN') ? raw : Buffer.from(raw, 'base64'));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return;
  let issued, cached;
  return () => {
    const iat = Math.floor(now() / 1000);
    if (!cached || iat < issued || iat - issued >= 2700) {
      const input = encode({alg: 'ES256', kid}) + '.' + encode({iss, iat});
      cached = input + '.' + sign('sha256', Buffer.from(input), {key, dsaEncoding: 'ieee-p1363'}).toString('base64url');
      issued = iat;
    }
    return 'bearer ' + cached;
  };
}

function outcome(error) {
  const status = error?.statusCode;
  if (status === 410 || ['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic'].includes(error?.providerCode)) return 'expired';
  if (!status || status >= 500 || [403, 408, 429].includes(status)) return 'retry';
  return 'failed';
}

export function createKNovaIphone({database, environment = process.env, now = Date.now, autoStart = true,
  apnsRequest, warn = message => console.warn(message)} = {}) {
  let business, authorize, busy = false, stopped = false, nextWarning = 0;
  const requested = environment.KORLIX_KNOVA_APNS_ENABLED === 'true';
  try {
    business = uuid(environment.KORLIX_RICI_BUSINESS_ID || environment.KORLIX_TRIAL_BUSINESS_ID).toLowerCase();
    if (requested && database?.rpc) authorize = credentials(environment, now);
  } catch { /* Misconfiguration must leave the rest of the server running. */ }
  const available = !!authorize;
  if (requested && !available) warn('[K-Nova] iPhone alerts are unavailable. Check server configuration.');
  const request = available ? apnsRequest || createApnsHttp2Transport() : null;
  function health(message) {
    if (now() < nextWarning) return;
    nextWarning = now() + 60000;
    warn('[K-Nova] ' + message);
  }

  async function rpc(actor, action, data) {
    let result;
    try {
      result = await database.rpc('korlix_knova_iphone', {
        p_actor: actor, p_business: business, p_action: action, p_data: data,
      });
    } catch { unavailable(); }
    if (result?.error?.message === 'Notification account unavailable') fail('This account cannot manage these alerts.', 403);
    if (result?.error || !result?.data) unavailable();
    return result.data;
  }

  async function send({token, binding}, kind, id) {
    const target = productionToken({token, app_id: app, environment: 'production'});
    const body = JSON.stringify({
      aps: {category: 'KNOVA_SALES', sound: 'default', alert: {
        title: environment.KORLIX_RICI_PHONE_ID && kind !== 'test' ? 'Rici' : 'K-Nova', body: messages[kind]}},
      knova: {binding: uuid(binding).toLowerCase(), kind},
    });
    try {
      const response = await request({
        origin: 'https://api.push.apple.com',
        headers: {
          ':method': 'POST', ':path': '/3/device/' + target, authorization: authorize(),
          'apns-topic': app, 'apns-push-type': 'alert', 'apns-priority': '10',
          'apns-expiration': String(Math.floor(now() / 1000) + 300), 'apns-collapse-id': id,
        }, body,
      });
      return response?.statusCode === 200 ? 'sent' : outcome(response);
    } catch (error) { return outcome(error); }
  }

  async function configure(actor, id, body) {
    const action = body?.action;
    if (!['state', 'enable', 'disable', 'test'].includes(action)) fail('Choose a valid alert action.');
    const scope = uuid(id).toLowerCase() === business;
    if (!scope && action === 'state') return {available: false, enabled: false, testSent: false};
    if (!scope) fail('These alerts are unavailable for this business.', 403);
    if (!available && (action === 'enable' || action === 'test')) unavailable();
    const data = {device: uuid(body.device).toLowerCase(), binding: uuid(body.binding).toLowerCase()};
    if (action === 'enable') data.token = productionToken(body);
    const registration = await rpc(uuid(actor), action, data);
    if (typeof registration.enabled !== 'boolean') unavailable();
    const result = {available, enabled: registration.enabled, testSent: false};
    if (result.enabled && (action === 'enable' || action === 'test')) {
      if (registration.binding !== data.binding || (action === 'enable' && registration.token !== data.token)) unavailable();
      const status = await send(registration, 'test', randomUUID());
      result.testSent = status === 'sent';
      if (status === 'expired') {
        const current = await rpc(actor, 'disable', {
          device: data.device, binding: data.binding, rejected_token: registration.token,
        });
        if (typeof current.enabled !== 'boolean') unavailable();
        result.enabled = current.enabled;
      }
      if (!result.testSent) health('Apple did not confirm a test alert.');
    }
    return result;
  }

  async function deliver(item) {
    const id = uuid(item.id), lease = uuid(item.lease);
    let status = 'failed';
    if (['lead', 'callback'].includes(item.kind)) status = await send(item, item.kind, id);
    if (status !== 'sent') health('Sales alert delivery outcome: ' + status + '.');
    await rpc(null, 'finish', {id, lease, status});
  }

  async function poll() {
    if (!available || stopped || busy) return;
    busy = true;
    try {
      const {items} = await rpc(null, 'claim', {});
      if (!Array.isArray(items) || items.length > 8) unavailable();
      if (stopped) return;
      // Each lease is independent. Allow other deliveries to finish even if
      // one settlement fails, then let the database reclaim any stale lease.
      const outcomes = await Promise.allSettled(items.map(deliver));
      if (outcomes.some(value => value.status === 'rejected')) health('Sales alert settlement will retry.');
    } catch { health('Sales alert queue will retry.'); }
    finally { busy = false; }
  }
  const timer = autoStart && available ? setInterval(poll, 7500) : null;
  timer?.unref();
  if (timer) console.info("[K-Nova] Production iPhone alert worker started.");
  return {configure, poll, stop() { stopped = true; clearInterval(timer); request?.close?.(); }};
}
