import test from 'node:test';
import assert from 'node:assert/strict';
import {exposeRiciVideoHeaders, createRiciAvatarToken} from '../rici_avatar_beta.mjs';

const trade = 'https://rici-investing-room.digiplayja.chatgpt.site';
const studio = 'https://korlix-rici-live-studio.digiplayja.chatgpt.site';
function responseHeaders(origin, avatar = '1', meter = 'monthly-v1') {
  const input = new Headers({'x-korlix-rici-avatar': avatar, 'x-korlix-video-meter': meter});
  if (origin) input.set('Origin', origin);
  const output = new Headers({'Access-Control-Expose-Headers': 'X-Korlix-Live-Convo-Session-Id'});
  exposeRiciVideoHeaders({get: name => input.get(name)}, {
    vary: value => output.append('Vary', value),
    append: (name, value) => output.append(name, value),
  });
  return output;
}

test('both Korlix video sites can read the metered session handshake', () => {
  for (const origin of [trade, studio]) {
    const h = responseHeaders(origin);
    assert.deepEqual(h.get('access-control-expose-headers').split(/,\s*/), [
      'X-Korlix-Live-Convo-Session-Id', 'X-Korlix-Rici-Avatar-Token', 'X-Korlix-Video-Meter'
    ]);
    assert.equal(h.get('vary'), 'Origin');
    assert.equal(h.has('X-Korlix-Rici-Avatar-Token'), false);
  }
});

test('other sites and non-video requests retain their original header visibility', () => {
  for (const h of [responseHeaders(null), responseHeaders('https://example.org'),
    responseHeaders(trade, '0'), responseHeaders(studio, '1', '')]) {
    assert.equal(h.get('access-control-expose-headers'), 'X-Korlix-Live-Convo-Session-Id');
  }
});

test('creating a video session still requires a confirmed eligible Korlix account', async () => {
  let issued = false;
  await assert.rejects(createRiciAvatarToken({
    user: null, env: {}, maxSeconds: 60, request: async () => { issued = true; }
  }), {statusCode: 403});
  assert.equal(issued, false);
});
