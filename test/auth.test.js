// PIN login: signed cookies, wrong-PIN limits, safe redirects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, safeNext, loginPage } from '../lib/auth.js';

const clock = (t = 1_800_000_000_000) => { const c = () => c.t; c.t = t; return c; };

test('no PIN: everything is let through', () => {
  const a = makeAuth({ pin: '' });
  assert.equal(a.on, false); assert.equal(a.valid(''), true);
});

test('the right PIN gives a cookie that is valid until it expires; a changed PIN or secret signs out', () => {
  const now = clock(), a = makeAuth({ pin: '2468', secret: 's1', days: 30, now });
  assert.equal(a.attempt('1.1.1.1', '1357').ok, false);
  const r = a.attempt('1.1.1.1', '2468');
  assert.equal(r.ok, true);
  const cookie = `other=1; mr_session=${r.token}`;
  assert.equal(a.valid(cookie), true);
  assert.equal(a.valid(''), false); assert.equal(a.valid('mr_session=garbage'), false);
  const [exp, sig] = r.token.split('.');
  assert.equal(a.valid(`mr_session=${+exp + 1000}.${sig}`), false, 'a later expiry with the old signature');
  assert.equal(a.valid(`mr_session=${exp}.${sig.slice(0, -1)}A`), false, 'a changed signature');
  assert.equal(makeAuth({ pin: '2469', secret: 's1', now }).valid(cookie), false, 'another PIN');
  assert.equal(makeAuth({ pin: '2468', secret: 's2', now }).valid(cookie), false, 'another secret');
  assert.equal(makeAuth({ pin: '2468', secret: 's1', now }).valid(cookie), true, 'the same PIN after a restart');
  now.t += 31 * 86400000;
  assert.equal(a.valid(cookie), false, 'expired');
});

test('wrong PINs: five per address, then a wait; a cap on misses from everywhere', () => {
  const now = clock(), a = makeAuth({ pin: '2468', perIp: 5, ipLockMs: 15 * 60000, globalMax: 8, globalWindowMs: 3600000, now });
  for (let i = 0; i < 4; i++) assert.equal(a.attempt('1.1.1.1', '0000').left, 4 - i);
  const fifth = a.attempt('1.1.1.1', '0000');
  assert.equal(fifth.left, 0); assert.equal(fifth.wait, 15 * 60000);
  const locked = a.attempt('1.1.1.1', '2468');
  assert.equal(locked.ok, false, 'even the right PIN waits'); assert.ok(locked.wait > 0);
  assert.equal(a.attempt('2.2.2.2', '2468').ok, true, 'another address is not held up');
  now.t += 15 * 60000 + 1;
  assert.equal(a.attempt('1.1.1.1', '2468').ok, true, 'after the wait');
  // three more misses from three addresses reach the cap of 8 for everyone
  for (const ip of ['3.3.3.3', '4.4.4.4', '5.5.5.5']) a.attempt(ip, '0000');
  const capped = a.attempt('6.6.6.6', '2468');
  assert.equal(capped.ok, false); assert.ok(capped.wait > 0 && capped.wait <= 3600000);
  now.t += 3600000;
  assert.equal(a.attempt('6.6.6.6', '2468').ok, true, 'the cap lifts when its hour ends');
});

test('after login, only paths on this server', () => {
  for (const ok of ['/', '/#books', '/?x=1#y']) assert.equal(safeNext(ok), ok);
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', '/\r\nSet-Cookie:x', '', null]) assert.equal(safeNext(bad), '/');
});

test('the login page escapes what it shows', () => {
  const h = loginPage({ error: '<b>x</b>', next: '/"><script>' });
  assert.ok(!h.includes('<b>x</b>') && !h.includes('"><script>'));
  assert.match(h, /name="pin" type="password"/);
});
