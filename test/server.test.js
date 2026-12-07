import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as bot from '../lib/bot.js';

process.env.NO_FETCH = '1';
process.env.PORT = '18765';
const { start } = await import('../server.js');

test('server serves the app and answers the API without network', async (t) => {
  const srv = start();
  await new Promise((r) => srv.once('listening', r));
  t.after(() => srv.close());
  const base = 'http://127.0.0.1:18765';
  const h = await (await fetch(base + '/api/health')).json();
  assert.equal(h.ok, true);
  const page = await fetch(base + '/');
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Market Radar/);
  const js = await fetch(base + '/js/app.js');
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(base + '/api/market')).status, 503, 'no data before the first fetch');
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 403);
  assert.equal((await fetch(base + '/api/crypto/klines?symbol=BTCUSDT')).status, 404, 'crypto is gone');
  const a = await (await fetch(base + '/api/alerts')).json();
  assert.deepEqual(a.alerts, []);
});

test('bot stays quiet on the first scan, then alerts on new breakouts', () => {
  const DAY = 86400000, t0 = Date.now() - 30 * DAY;
  const mk = (closes) => closes.map((c, i) => [t0 + i * DAY, c, c * 1.005, c * 0.995, c, 1000]);
  bot.onMarket({ AAA: mk([...Array(25).fill(100), 110]) }, { AAA: 'IT' });
  assert.equal(bot.alertsSince(0).length, 0);
  bot.onMarket({ BBB: mk([...Array(25).fill(50), 40]) }, { BBB: 'Metal' });
  const al = bot.alertsSince(0);
  assert.equal(al.length, 1);
  assert.match(al[0].text, /BBB 10-day breakdown/);
  assert.equal(al[0].dir, -1);
});
