import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rmSync } from 'node:fs';
import * as bot from '../lib/bot.js';

process.env.NO_FETCH = '1';
process.env.PORT = '18765';
for (const k of ['IV_HISTORY_FILE', 'OI_HISTORY_FILE', 'PARTICIPANTS_FILE', 'RISK_ALERTS_FILE', 'JOURNAL_FILE', 'NEWS_FILE', 'MARKET_CACHE_FILE']) process.env[k] = path.join(os.tmpdir(), `mr-test-${k}-${process.pid}.json`);
const { start } = await import('../server.js');
const srv = start();
await new Promise((r) => srv.once('listening', r));
after(() => new Promise((r) => { srv.closeAllConnections(); srv.close(r); for (const k of ['RISK_ALERTS_FILE', 'JOURNAL_FILE']) rmSync(process.env[k], { force: true }); }));

test('server serves the app and answers the API without network', async () => {
  const base = 'http://127.0.0.1:18765';
  const h = await (await fetch(base + '/api/health')).json();
  assert.equal(h.ok, true);
  const page = await fetch(base + '/');
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Market Radar/);
  const js = await fetch(base + '/js/app.js');
  assert.match(js.headers.get('content-type'), /javascript/);
  // Files go out gzipped with an ETag; asking again with it gets an empty 304.
  assert.equal(js.headers.get('content-encoding'), 'gzip');
  const tag = js.headers.get('etag');
  assert.match(tag, /^W\/"/);
  const again = await fetch(base + '/js/app.js', { headers: { 'If-None-Match': tag } });
  assert.equal(again.status, 304); assert.equal((await again.arrayBuffer()).byteLength, 0);
  const plain = await fetch(base + '/js/app.js', { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null); assert.match(await plain.text(), /^import /);
  assert.equal((await fetch(base + '/js')).status, 404, 'a folder is not a file');
  assert.equal((await fetch(base + '/api/market')).status, 503, 'no data before the first fetch');
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 403);
  assert.equal((await fetch(base + '/api/crypto/klines?symbol=BTCUSDT')).status, 404, 'crypto is gone');
  const a = await (await fetch(base + '/api/alerts')).json();
  assert.deepEqual(a.alerts, []);
  const n = await (await fetch(base + '/api/news')).json();
  assert.deepEqual(n.items, []); assert.deepEqual(n.stocks, []);
  assert.equal(n.feeds.length, 4, 'the default feeds');
  assert.ok(n.since < Date.now()); assert.equal('reader' in n, false);
  assert.equal(Object.keys(await (await fetch(base + '/stock-names.json')).json()).length > 200, true);
});

test('journal and risk alerts: saved through JSON requests from the app only', async () => {
  const base = 'http://127.0.0.1:18765', H = { 'Content-Type': 'application/json', 'X-Market-Radar': '1' };
  const post = (p, body, headers = H) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post('/api/journal', { date: '2026-12-10', sym: 'NIFTY' }, { 'Content-Type': 'text/plain' })).status, 403, 'a plain form post is refused');
  assert.equal((await post('/api/journal', { date: 'yesterday', sym: 'NIFTY' })).status, 400);
  const [saved] = await (await post('/api/journal', { date: '2026-12-10', time: '10:05', sym: 'nifty 26000 ce', setup: 'Index pick', qty: 65, entry: 120, exit: 150 })).json();
  assert.equal(saved.sym, 'NIFTY 26000 CE'); assert.ok(saved.id);
  await post('/api/journal', { ...saved, exit: 160 });
  let list = (await (await fetch(base + '/api/journal')).json()).trades;
  assert.equal(list.length, 1); assert.equal(list[0].exit, 160);
  await fetch(base + '/api/journal?id=' + saved.id, { method: 'DELETE', headers: H });
  list = (await (await fetch(base + '/api/journal')).json()).trades;
  assert.equal(list.length, 0);
  assert.equal((await post('/api/risk-alerts', { kind: 'spot-below' , value: 100 })).status, 400, 'a price alert needs a symbol');
  const rule = await (await post('/api/risk-alerts', { kind: 'pnl-below', value: -5000, note: 'daily stop' })).json();
  assert.equal(rule.active, true);
  const r = await (await fetch(base + '/api/risk-alerts')).json();
  assert.equal(r.rules.length, 1); assert.equal(r.connected, false); assert.ok(r.kinds['pnl-below']);
  const off = await (await post('/api/risk-alerts', { id: rule.id, active: false })).json();
  assert.equal(off.active, false);
  assert.equal((await (await fetch(base + '/api/positions')).json()).connected, false);
  assert.equal((await post('/api/margin', { legs: [{ key: 'NSE_FO|1', qty: 65, side: 1 }] })).status, 503, 'margin needs Upstox');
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
