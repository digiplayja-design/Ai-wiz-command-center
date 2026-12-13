import { fail, text, uuid } from './model.mjs';
import { providerSettings } from '../scheduling/provider_core.mjs';
import { stripeProvider } from '../scheduling/stripe_provider.mjs';

const scheduleRoot = () =>
  new URL(process.env.KORLIX_SCHEDULING_PUBLIC_URL || 'https://chee-chai-chee-backend.onrender.com').origin;
function version(v) {
  if (!Number.isSafeInteger(v) || v < 0 || v > 2147483647) fail('Refresh this app before saving.');
  return v;
}
function dataStore(db, actor, id, session) {
  return async (action, payload = {}) => {
    const { error, data } = await db.rpc('korlix_studio_data', {
      p_actor: actor,
      p_action: action,
      p_id: uuid(id),
      p_data: session ? { ...payload, session_hash: session } : payload,
    });
    if (error) {
      const status = { P0002: 404, P0001: 400, 40001: 409, 42501: 403, 54000: 429 }[error.code];
      if (status) fail(error.message, status);
      if (error.code === '23505') fail('This item is already saved. Refresh your records.', 409);
      fail('Unable to access app data. Refresh and retry.', 503);
    }
    return data;
  };
}

export function fieldsFor(collection, values) {
  if (
    !values ||
    typeof values !== 'object' ||
    Array.isArray(values) ||
    Object.keys(values).some((k) => !collection.fields.some((f) => f.id === k))
  )
    fail('Check your form fields.');
  return Object.fromEntries(
    collection.fields.map((f) => {
      const v = text(values[f.id] ?? (f.type === 'checkbox' ? 'false' : ''), 600, f.label, !f.required);
      if (
        (f.type === 'checkbox' && !['true', 'false'].includes(v)) ||
        (v && f.type === 'number' && !/^-?\d{1,12}(\.\d{1,6})?$/.test(v)) ||
        (v && f.type === 'select' && !f.options.includes(v)) ||
        (v &&
          f.type === 'date' &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(v) ||
            !Number.isFinite(Date.parse(v)) ||
            new Date(v).toISOString().slice(0, 10) !== v))
      )
        fail('Check ' + f.label + '.');
      return [f.id, v];
    }),
  );
}
function records(app, path, handler, owner) {
  app.get(
    path,
    handler((q, store) => store('list', { section: q.params.section })),
  );
  app.post(
    path,
    handler(async (q, store) => {
      const { collections, design } = await store('schema');
      const c = collections.find((c) => c.id === q.params.section);
      if (!c || design !== q.body?.design) fail('This form changed. Refresh and try again.', 409);
      return store('put', {
        section: c.id,
        design,
        id: uuid(q.body.id),
        version: version(q.body.version),
        fields: fieldsFor(c, q.body.fields),
      });
    }),
  );
  if (owner)
    app.delete(
      path + '/:row',
      handler((q, store) => {
        if (q.body?.confirmed !== true) fail('Confirm removal first.');
        return store('delete', {
          section: q.params.section,
          id: uuid(q.params.row),
          design: version(q.body.design),
          version: version(q.body.version),
        });
      }),
    );
}

async function merchant(db, owner, forNew = true) {
  const config = providerSettings(process.env, scheduleRoot()).providers.stripe;
  if (!config.ready || (forNew && (!config.enabled || !config.webhook))) return null;
  const adapter = stripeProvider(config);
  let query = db
    .from('korlix_schedule_connections')
    .select('remote_id,label,livemode')
    .eq('owner_id', owner)
    .eq('provider', 'stripe')
    .eq('config_hash', config.fingerprint)
    .eq('enabled', true)
    .eq('state', 'connected')
    .eq('livemode', adapter.livemode);
  if (forNew) query = query.eq('charges_enabled', true);
  const { data, error } = await query.maybeSingle();
  return !error && data ? { ...data, adapter } : null;
}
async function booking(db, owner, slug) {
  if (!slug) return '';
  if (!/^[a-z0-9][a-z0-9-]{5,79}$/.test(slug) || !scheduleRoot().startsWith('https://'))
    fail('Choose a published 2MEETU event.');
  const { data, error } = await db
    .from('korlix_schedule_events')
    .select('slug')
    .eq('owner_id', owner)
    .eq('state', 'published')
    .eq('slug', slug)
    .maybeSingle();
  if (error || !data) fail('Choose one of your published 2MEETU events.', 409);
  return scheduleRoot() + '/book/' + data.slug;
}
export function registerOwnerData(app, { base, route, database }) {
  const path = base + '/projects/:id';
  const handler = (fn) =>
    route(async (q, r, u) => r.json(await fn(q, dataStore(database, u.id, q.params.id), u.id)));
  records(app, path + '/records/:section', handler, true);
  app.get(
    path + '/connections',
    handler(async (_q, store, owner) => {
      const settings = await store('settings');
      const m = await merchant(database, owner);
      return { ...settings, stripe: m ? { label: m.label, live: m.livemode } : null };
    }),
  );
  app.put(
    path + '/connections',
    handler(async (q, store, owner) => {
      const b = q.body || {};
      if (b.confirmed !== true || typeof b.shared !== 'boolean' || typeof b.checkout !== 'boolean')
        fail('Confirm these connections.');
      const update = {
        version: version(b.version),
        design: version(b.design),
        shared: b.shared,
        booking: await booking(database, owner, b.slug),
      };
      if (b.checkout) {
        const m = await merchant(database, owner);
        if (!m || m.livemode !== b.live || m.label !== b.account)
          fail('Verify the selected merchant in 2MEETU and refresh.', 409);
        if (!Number.isSafeInteger(b.amount) || b.amount < 50 || b.amount > 999999)
          fail('Enter a price from $0.50 to $9,999.99.');
        Object.assign(update, {
          merchant: m.remote_id,
          amount: b.amount,
          product: text(b.product, 100, 'Product'),
          live: m.livemode,
        });
      }
      return store('link', update);
    }),
  );
}

export async function payment(store, id, b, root, lookup) {
  const create = b?.confirmed === true;
  const params = { id: uuid(id), ...(create ? { version: version(b.version) } : {}) };
  const { payment: p, owner, customer } = await store(create ? 'bill' : 'check', params);
  if (!p) return { state: 'none' };
  const summary = { amount: p.amount, live: p.live, product: p.product };
  if (p.state === 'paid' || (!create && !p.checkout)) return { ...summary, state: p.state };
  const m = await lookup(owner, create);
  if (!m || m.remote_id !== p.merchant || m.livemode !== p.live)
    fail('The business needs to check its Stripe connection.', 409);
  const pay = {
    studio: true,
    booking_id: p.id,
    checkout_id: p.checkout,
    account_id: p.merchant,
    amount_cents: p.amount,
    currency: 'usd',
    livemode: p.live,
  };
  let session;
  if (p.checkout) session = await m.adapter.retrieve(pay);
  else {
    // A lost response can replay only the original key and exact Checkout request.
    // After the Stripe idempotency window we require reconciliation, never a new charge.
    if (!customer || !create || Date.now() - Date.parse(p.created_at) > 23 * 3600000)
      fail('Contact the business to check this payment.', 409);
    const url = new URL('/portals/checkout/return', root).href;
    session = await m.adapter.checkout(
      pay,
      new URLSearchParams({
        mode: 'payment',
        client_reference_id: p.id,
        'metadata[korlix_studio]': p.id,
        'payment_intent_data[metadata][korlix_studio]': p.id,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': 'usd',
        'line_items[0][price_data][unit_amount]': String(p.amount),
        'line_items[0][price_data][product_data][name]': p.product,
        success_url: url,
        cancel_url: url,
      }).toString(),
    );
  }
  const state = session.paid ? 'paid' : session.expired ? 'expired' : 'pending';
  const saved = await store('confirm', {
    id: params.id,
    payment: p.id,
    checkout: session.checkout_id,
    state,
  });
  return {
    ...summary,
    state: saved.payment.state,
    ...(customer && create && saved.payment.state === 'pending' ? { url: session.checkout_url } : {}),
  };
}
export function registerPortalData(app, { runtime, route, database, publicRoot }) {
  const handler = (fn) =>
    route(async (q, r, _u, sh) => r.json(await fn(q, dataStore(database, null, q.params.id, sh))), {
      session: true,
    });
  records(app, runtime + '/records/:section', handler, false);
  app.get(
    runtime + '/studio',
    handler(async (_q, store) => {
      const settings = await store('settings');
      if (!settings.shared) return settings;
      try {
        return { ...settings, ...(await store('schema')) };
      } catch (e) {
        if (e.status !== 404) throw e;
        return { ...settings, shared: false };
      }
    }),
  );
  const path = runtime + '/requests/:requestId/checkout';
  app.get(
    path,
    handler((q, store) =>
      payment(store, q.params.requestId, null, publicRoot, (...a) => merchant(database, ...a)),
    ),
  );
  app.post(
    path,
    handler((q, store) => {
      if (q.body?.confirmed !== true) fail('Confirm checkout.');
      return payment(store, q.params.requestId, q.body, publicRoot, (...a) => merchant(database, ...a));
    }),
  );
  app.get('/portals/checkout/return', (_q, r) =>
    r
      .set('Cache-Control', 'no-store')
      .type('text/plain')
      .send('Return to your KORLIX portal and choose Check payment for the verified result.'),
  );
}
