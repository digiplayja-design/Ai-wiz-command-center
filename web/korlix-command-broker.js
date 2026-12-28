// The Flutter parent owns authentication and the fixed KORLIX API route.
// The browser-local child receives a message port and JSON results only.
(() => {
  'use strict';
  const service = 'https://chee-chai-chee-backend.onrender.com';
  const endpoint = service + '/api/command-center';
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const valid = m => {
    if (!object(m) || !m.id || typeof m.id !== 'string' || m.id.length > 160) return false;
    if (m.method === 'GET') return m.body == null;
    return m.method === 'POST' && object(m.body) && Object.keys(m.body).length === 2 &&
      Number.isSafeInteger(m.body.revision) && m.body.revision >= 0 && object(m.body.action);
  };

  window.korlixCommandCenter = (base, session, revoked) => {
    if (location.protocol !== 'https:' || new URL(base).href !== service + '/')
      throw Error('Unrecognized server');
    const origin = location.origin;
    let initial = session();
    let granted = false, closed = false, child, page, port, watch, wait;
    const inFlight = new Set();

    function clearChild() {
      window.removeEventListener('message', ready);
      clearTimeout(wait);
      port?.close();
      port = undefined;
      if (page) URL.revokeObjectURL(page);
      page = undefined;
      if (child && !child.closed) child.close();
      child = undefined;
    }
    function dispose() {
      if (closed) return;
      closed = true;
      granted = false;
      initial = '';
      clearInterval(watch);
      window.removeEventListener('pagehide', revoke);
      window.removeEventListener('storage', storageChanged);
      for (const controller of inFlight) controller.abort();
      clearChild();
    }
    function revoke() {
      if (closed) return;
      dispose();
      revoked();
    }
    function storageChanged(event) {
      // Observe account changes in other tabs without reading stored credentials.
      if (!event.key || /korlix_(access_token|refresh_token|user_email|device_id)$/i.test(event.key))
        revoke();
    }
    function current() {
      if (closed) return false;
      try {
        if (initial && session() === initial) return true;
      } catch { /* Account no longer available. */ }
      revoke();
      return false;
    }
    function samePage() {
      try {
        return !!(page && child && !child.closed && child.location.href === page);
      } catch { return false; }
    }

    async function request(suffix, method = 'GET', body = null) {
      if (!current()) throw Error('Session changed');
      const headers = new Headers(JSON.parse(initial));
      if (!/^Bearer \S+$/i.test(headers.get('authorization') || '')) throw Error('Sign in');
      const html = suffix === '/ui';
      headers.set('Accept', html ? 'text/html' : 'application/json');
      let data;
      if (method === 'POST') {
        headers.set('Content-Type', 'application/json');
        data = JSON.stringify({revision: body.revision, action: body.action});
        if (new TextEncoder().encode(data).length > 16384) throw Error('Command too large');
      }
      const controller = new AbortController();
      inFlight.add(controller);
      const timeout = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch(endpoint + suffix, {
          method, headers, body: data, signal: controller.signal, cache: 'no-store',
          credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
        });
        if ([401, 403, 404].includes(response.status)) revoke();
        if (!current()) throw Error('Session closed');
        const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (html) {
          if (response.status !== 200 || type !== 'text/html' ||
              !/\bno-store\b/i.test(response.headers.get('cache-control') || ''))
            throw Error('Private page unavailable');
          const file = await response.blob();
          if (!file.size || file.size > 1048576 || !current()) throw Error('Invalid page');
          return file;
        }
        if (type !== 'application/json') throw Error('Invalid content type');
        const payload = await response.json();
        if (!object(payload) || !current()) throw Error('Invalid response');
        return {status: response.status, body: payload};
      } finally {
        clearTimeout(timeout);
        inFlight.delete(controller);
      }
    }

    async function authorize() {
      window.addEventListener('pagehide', revoke, {once: true});
      window.addEventListener('storage', storageChanged);
      try {
        const reply = await request('/access');
        if (reply.status === 200 && reply.body.enabled === true && current()) {
          granted = true;
          watch = setInterval(() => {
            if (current() && child && (child.closed || (port && !samePage()))) clearChild();
          }, 1000);
          return true;
        }
      } catch { /* Never use a cached or locally inferred permission. */ }
      dispose();
      return false;
    }
    function ready(event) {
      if (!granted || port || event.origin !== origin || event.source !== child ||
          event.data?.type !== 'korlix-center-ready' || !samePage() || !current()) return;
      window.removeEventListener('message', ready);
      clearTimeout(wait);
      URL.revokeObjectURL(page);
      const {port1, port2} = new MessageChannel();
      port = port1;
      port1.onmessage = async ({data}) => {
        if (port !== port1 || !samePage() || !current()) return;
        if (!valid(data)) {
          if (typeof data?.id === 'string' && data.id.length <= 160)
            port1.postMessage({id: data.id, status: 400, body: {error: 'Invalid request.'}});
          return;
        }
        let reply;
        try {
          reply = await request('', data.method, data.body);
        } catch {
          reply = {status: 503, body: {error: 'Connection interrupted. Refresh before retrying.'}};
        }
        if (port === port1 && samePage() && current()) port1.postMessage({id: data.id, ...reply});
      };
      child.postMessage({type: 'korlix-center-connect'}, origin, [port2]);
    }
    async function load(target) {
      try {
        const file = await request('/ui');
        if (target !== child || target.closed || !current()) return;
        if (target.location.href !== 'about:blank') throw Error('Window changed');
        page = URL.createObjectURL(file);
        window.addEventListener('message', ready);
        wait = setTimeout(clearChild, 20000);
        target.location.replace(page);
      } catch {
        if (child === target) clearChild();
      }
    }
    function open() {
      if (!granted || !current()) return false;
      clearChild();
      child = window.open('about:blank', '_blank');
      if (!child) return false;
      child.document.title = 'KORLIX';
      child.document.body.textContent = 'Checking access…';
      void load(child);
      return true;
    }
    return {authorize, open, dispose};
  };
})();
