import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { statSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { decodeFeedResponse, tokenExpiry, parseCandles, parseQuotes, normalizeUpstoxChain, parseInstruments } from '../lib/upstox.js';
import { parseFnoLots } from '../lib/providers.js';
import { istDateKey } from '../public/js/analytics.js';
import { fakeUpstox, FNO_CSV, int, dbl, str, msg, ohlc } from './fixtures/fake-upstox.js';

test('F&O list from NSE\'s lot file and from Upstox\'s instruments file', () => {
  assert.deepEqual(parseFnoLots(FNO_CSV), ['AAA', 'BBB']);
  assert.deepEqual(parseFnoLots('UNDERLYING,SYMBOL,DEC-26\nNIFTY 50,NIFTY,65\nMAHINDRA & MAHINDRA LTD,M&M,200\nBAJAJ AUTO LIMITED,BAJAJ-AUTO,75\n360 ONE WAM LIMITED,360ONE,500\nNIFTY NEXT 50,NIFTYNXT50,25\n'), ['M&M', 'BAJAJ-AUTO', '360ONE']);
  const { list, fno, fut } = parseInstruments([
    { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'AAA', instrument_key: 'NSE_EQ|A' },
    { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'BBB', instrument_key: 'NSE_EQ|B' },
    { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'CCC', instrument_key: 'NSE_EQ|C' },
    { segment: 'NSE_FO', instrument_type: 'FUT', underlying_key: 'NSE_EQ|A', instrument_key: 'NSE_FO|1', expiry: Date.UTC(2027, 0, 26, 10) },
    { segment: 'NSE_FO', instrument_type: 'FUT', underlying_key: 'NSE_EQ|A', instrument_key: 'NSE_FO|2', expiry: Date.UTC(2026, 11, 29, 10) },
    { segment: 'NSE_FO', instrument_type: 'FUT', underlying_type: 'EQUITY', underlying_symbol: 'CCC', instrument_key: 'NSE_FO|3' },
    { segment: 'NSE_FO', instrument_type: 'FUT', underlying_key: 'NSE_INDEX|Nifty 50', instrument_key: 'NSE_FO|4' },
    { segment: 'NSE_FO', instrument_type: 'CE', underlying_key: 'NSE_EQ|B', instrument_key: 'NSE_FO|5' },
  ]);
  assert.equal(list.length, 3);
  assert.deepEqual(fno, ['AAA', 'CCC'], 'stocks with futures only; options alone and index futures do not count');
  assert.deepEqual(fut, { AAA: [['2026-12-29', 'NSE_FO|2'], ['2027-01-26', 'NSE_FO|1']] }, 'futures by expiry, nearest first');
});

test('decode a V3 feed message: stock full feed, index full feed, plain LTPC', () => {
  const ltpc = (ltp, cp) => [...dbl(1, ltp), ...int(2, 1765090000123), ...int(3, 25), ...dbl(4, cp)];
  const stock = msg(2, [ // Feed.fullFeed
    ...msg(1, [ // FullFeed.marketFF
      ...msg(1, ltpc(1234.5, 1200)),
      ...msg(2, msg(1, [...int(1, 10), ...dbl(2, 1234), ...int(3, 5), ...dbl(4, 1235)])), // marketLevel, skipped
      ...msg(4, [...msg(1, ohlc('1d', 1210, 1240, 1205, 1234.5, 999)), ...msg(1, ohlc('I1', 1, 2, 0.5, 1.5, 7))]),
      ...dbl(5, 1222.2), ...int(6, 123456), ...dbl(7, 0), ...dbl(9, 5000), ...dbl(10, 4000), ...int(16, 1), // atp, vtt, oi, tbq, tsq, casEligible
    ]),
  ]);
  const index = msg(2, msg(2, [...msg(1, ltpc(26000.5, 25900)), ...msg(2, msg(1, ohlc('1d', 25950, 26050, 25900, 26000.5, 0)))]));
  const plain = msg(1, ltpc(5.5, 5));
  const entry = (k, v) => msg(2, [...str(1, k), ...msg(2, v)]);
  const bytes = Uint8Array.from([...int(1, 1), ...entry('NSE_EQ|INE002A01018', stock), ...entry('NSE_INDEX|Nifty 50', index), ...entry('NSE_EQ|X', plain), ...int(3, 1765090001000), ...msg(4, msg(1, [...str(1, 'NSE_EQ'), ...int(2, 2)]))]);
  const d = decodeFeedResponse(bytes);
  assert.equal(d.type, 1);
  assert.equal(d.ts, 1765090001000);
  const s = d.feeds['NSE_EQ|INE002A01018'];
  assert.equal(s.ltp, 1234.5); assert.equal(s.cp, 1200); assert.equal(s.ltt, 1765090000123); assert.equal(s.vtt, 123456);
  assert.deepEqual([s.day.open, s.day.high, s.day.low, s.day.close, s.day.vol], [1210, 1240, 1205, 1234.5, 999]);
  assert.deepEqual([s.atp, s.oi, s.tbq, s.tsq], [1222.2, 0, 5000, 4000]);
  const ix = d.feeds['NSE_INDEX|Nifty 50'];
  assert.equal(ix.ltp, 26000.5); assert.equal(ix.day.high, 26050);
  assert.equal(d.feeds['NSE_EQ|X'].ltp, 5.5);
});

test('token expires at 03:30 IST the next morning', () => {
  const at = Date.parse('2026-12-07T10:00:00+05:30');
  assert.equal(new Date(tokenExpiry(at)).toISOString(), new Date('2026-12-08T03:30:00+05:30').toISOString());
  const early = Date.parse('2026-12-08T02:00:00+05:30');
  assert.equal(tokenExpiry(early), Date.parse('2026-12-08T03:30:00+05:30'));
});

test('parse candles, quotes and option chain responses', () => {
  const c = parseCandles({ status: 'success', data: { candles: [['2026-12-05T00:00:00+05:30', 10, 12, 9, 11, 100, 0], ['2026-12-04T00:00:00+05:30', 9, 10, 8, 9.5, 50, 0]] } });
  assert.equal(c.length, 2); assert.ok(c[0][0] < c[1][0]); assert.deepEqual(c[1].slice(1), [10, 12, 9, 11, 100]);
  const q = parseQuotes({ status: 'success', data: { 'NSE_EQ:AAA': { instrument_token: 'NSE_EQ|INE1', last_price: 101, ohlc: { open: 99, high: 102, low: 98, close: 101 }, volume: 5000, net_change: 1, last_trade_time: '1765090000000' } } });
  assert.equal(q.get('NSE_EQ|INE1').prevClose, 100);
  assert.equal(q.get('NSE_EQ:AAA').ltp, 101);
  assert.equal(q.get('NSE_EQ|INE1').t, 1765090000000);
  const oc = normalizeUpstoxChain('NIFTY', { data: [
    { expiry: '2026-12-08', strike_price: 26100, underlying_spot_price: 26020, call_options: { market_data: { oi: 300, prev_oi: 250 } }, put_options: { market_data: { oi: 100, prev_oi: 120 } } },
    { expiry: '2026-12-08', strike_price: 26000, underlying_spot_price: 26020, call_options: { market_data: { oi: 200 } }, put_options: { market_data: { oi: 400, prev_oi: 300 } } },
  ] });
  assert.equal(oc.expiry, '2026-12-08'); assert.equal(oc.underlying, 26020);
  assert.deepEqual(oc.strikes.map((s) => [s.k, s.ceOI, s.peOI, s.ceChg, s.peChg]), [[26000, 200, 400, 0, 100], [26100, 300, 100, 50, -20]]);
  const full = normalizeUpstoxChain('RELIANCE', { data: [{ expiry: '2026-12-29', strike_price: 1400, underlying_spot_price: 1412,
    call_options: { market_data: { oi: 5000, prev_oi: 4000, ltp: 31.5, close_price: 28, volume: 12000 }, option_greeks: { iv: 24.1, delta: 0.55 } },
    put_options: { market_data: { oi: 3000, prev_oi: 3500, ltp: 0, close_price: 15, volume: 0 }, option_greeks: { iv: 0 } } }] });
  assert.deepEqual(full.strikes[0], { k: 1400, ceOI: 5000, ceChg: 1000, ceVol: 12000, ceLtp: 31.5, ceLtpChg: 3.5, ceIV: 24.1, peOI: 3000, peChg: -500, peVol: 0, peLtp: null, peLtpChg: null, peIV: null });
});

// ---- end to end: our server against a fake Upstox ----
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function startServer(t, port, env) {
  const tmp = (name) => path.join(os.tmpdir(), `mr-${name}-${process.pid}-${port}.json`);
  const files = { UPSTOX_TOKEN_FILE: tmp('token'), UPSTOX_INSTRUMENTS_CACHE: tmp('instruments'), IV_HISTORY_FILE: tmp('iv'), OI_HISTORY_FILE: tmp('oi'), PARTICIPANTS_FILE: tmp('part'), RISK_ALERTS_FILE: tmp('risk'), JOURNAL_FILE: tmp('journal') };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), YAHOO: 'off', NSE_PARTICIPANT_URL: 'off', UNIVERSE_FILE: path.join(ROOT, 'test/fixtures/universe.json'), UPSTOX_ACCESS_TOKEN: '', MARKET_CACHE_FILE: 'off', ...files, ...env },
  });
  const srv = { log: '', files, child, base: `http://127.0.0.1:${port}` };
  child.stdout.on('data', (d) => (srv.log += d)); child.stderr.on('data', (d) => (srv.log += d));
  t.after(() => { child.kill(); for (const f of Object.values(files)) rmSync(f, { force: true }); });
  srv.get = (p, o) => fetch(srv.base + p, o);
  srv.j = async (p) => (await srv.get(p)).json();
  srv.until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out; server log:\n' + srv.log); await new Promise((r) => setTimeout(r, 200)); } };
  return srv;
}

test('log in through Upstox, then serve Upstox prices, candles and options', { timeout: 60000 }, async (t) => {
  const fake = await fakeUpstox();
  t.after(() => fake.close());
  const fport = fake.address().port, port = 18766;
  const { get, j, until, files } = startServer(t, port, {
    UPSTOX_API_KEY: 'key', UPSTOX_API_SECRET: 'sec', UPSTOX_REDIRECT_URI: `http://localhost:${port}/upstox/callback`,
    UPSTOX_API_BASE: `http://127.0.0.1:${fport}`, UPSTOX_INSTRUMENTS_URL: `http://127.0.0.1:${fport}/NSE.json.gz`,
    NSE_FNO_URL: `http://127.0.0.1:${fport}/fo_mktlots.csv`, FNO_MIN: '1',
  });

  const h0 = await until(() => j('/api/health'));
  assert.equal(h0.upstox.canLogin, true); assert.equal(h0.upstox.connected, false);

  const login = await get('/upstox/login', { redirect: 'manual' });
  assert.equal(login.status, 302);
  const dialog = new URL(login.headers.get('location'));
  assert.equal(dialog.origin + dialog.pathname, `http://127.0.0.1:${fport}/v2/login/authorization/dialog`);
  assert.equal(dialog.searchParams.get('client_id'), 'key');
  assert.equal(dialog.searchParams.get('redirect_uri'), `http://localhost:${port}/upstox/callback`);
  const state = dialog.searchParams.get('state');
  assert.ok(state);

  assert.equal((await get(`/upstox/callback?code=good&state=forged`, { redirect: 'manual' })).status, 400);
  const cb = await get(`/upstox/callback?code=good&state=${state}`, { redirect: 'manual' });
  assert.equal(cb.status, 302); assert.equal(cb.headers.get('location'), '/#sectors');
  assert.equal(statSync(files.UPSTOX_TOKEN_FILE).mode & 0o777, 0o600);

  const h1 = await until(async () => { const h = await j('/api/health'); return h.source === 'upstox' && h.symbols === 2 && h; });
  assert.equal(h1.upstox.connected, true); assert.equal(h1.upstox.user, 'Test User');

  const m = await j('/api/market');
  assert.equal(m.source, 'upstox');
  assert.deepEqual(m.failed, ['ZZZ']);
  const uni = await j('/universe.json');
  assert.deepEqual(uni.sectors.find((s) => s.fno).stocks, ['AAA', 'BBB'], 'F&O list replaced by NSE\'s');
  assert.deepEqual(h1.fno, { count: 2, source: 'NSE' });
  const aaa = m.stocks.AAA, last = aaa.at(-1);
  assert.equal(aaa.length, 61, '60 days of history plus today from the quote');
  assert.equal(istDateKey(last[0]), istDateKey(Date.now()));
  assert.ok(last[4] > 110 && last[5] === 4321);
  assert.equal(m.indices.NIFTY.at(-1)[4], 26100);

  const q = await j('/api/quotes');
  assert.equal(q.source, 'upstox'); assert.equal(q.stocks.BBB[5], 4321);

  const c = await j('/api/candles?symbol=NIFTY&interval=3m');
  assert.equal(c.source, 'upstox'); assert.equal(c.candles.length, 3);

  const o = await j('/api/options?symbol=NIFTY');
  assert.equal(o.source, 'upstox'); assert.equal(o.strikes.length, 3); assert.equal(o.underlying, 26100);
  const DAY = 86400000, near = istDateKey(Date.now() + 3 * DAY), far = istDateKey(Date.now() + 10 * DAY);
  assert.equal(o.expiry, near); assert.deepEqual(o.expiries, [near, far], 'past expiries are dropped');

  const s1 = await j('/api/options?symbol=aaa'); // F&O stock, lower case on purpose
  assert.equal(s1.source, 'upstox'); assert.equal(s1.symbol, 'AAA'); assert.equal(s1.expiry, near); assert.equal(s1.lot, 500);
  assert.equal(s1.strikes.length, 5); assert.equal(s1.underlying, 110);
  assert.deepEqual([s1.strikes[0].ceLtp, s1.strikes[0].ceLtpChg, s1.strikes[0].ceVol, s1.strikes[0].ceIV], [10, 6, 1000, 20]);
  const s2 = await j(`/api/options?symbol=AAA&expiry=${far}`);
  assert.equal(s2.expiry, far); assert.equal(s2.strikes[0].ceLtp, 20, 'the chosen expiry is fetched');
  const s3 = await j('/api/options?symbol=AAA&expiry=2001-01-01');
  assert.equal(s3.expiry, near, 'an expiry that is not listed falls back to the nearest');
  const no = await get('/api/options?symbol=ZZZ');
  assert.equal(no.status, 404); assert.match((await no.json()).error, /not in F&O/);
  assert.equal((await get('/api/options?symbol=NIFTY&expiry=next')).status, 400);

  assert.equal(s1.strikes[0].ceKey, 'NSE_FO|C100', 'contract keys are kept for margin and candles');

  // F&O desk: margin, positions, straddle candles, term structure, futures.
  const H = { 'Content-Type': 'application/json', 'X-Market-Radar': '1' };
  const mg = await (await get('/api/margin', { method: 'POST', headers: H, body: JSON.stringify({ legs: [{ key: 'NSE_FO|C26000', qty: 65, side: -1 }, { key: 'NSE_FO|C26100', qty: 65, side: 1 }, { key: 'bad', qty: 1, side: 1 }] }) })).json();
  assert.deepEqual([mg.required, mg.final, mg.legs.length], [300000, 180000, 2]);
  assert.deepEqual(fake.margins[0].map((x) => [x.instrument_key, x.quantity, x.transaction_type, x.product]), [['NSE_FO|C26000', 65, 'SELL', 'D'], ['NSE_FO|C26100', 65, 'BUY', 'D']]);
  const pos = await j('/api/positions');
  assert.equal(pos.connected, true); assert.equal(pos.positions.length, 2);
  assert.deepEqual(pos.positions[0].meta, { kind: 'option', underlying: 'AAA', strike: 110, type: 'CE', expiry: istDateKey(Date.now() + 20 * DAY), lot: 500 });
  assert.equal(pos.positions[1].meta.kind, 'future'); assert.equal(pos.positions[1].qty, -500);
  assert.ok(pos.spots.AAA > 0);
  const sd = await j('/api/straddle?symbol=NIFTY');
  assert.equal(sd.source, 'upstox'); assert.equal(sd.strike, 26100); assert.equal(sd.pts.length, 2);
  assert.ok(fake.paths.some((p) => /intraday\/NSE_FO%7CC26100\/minutes\/5$/.test(p)) && fake.paths.some((p) => /intraday\/NSE_FO%7CP26100\/minutes\/5$/.test(p)));
  const tm = await j('/api/term?symbol=NIFTY');
  assert.deepEqual(tm.points.map((x) => x.expiry), [near, far]);
  const fu = await until(async () => { const f = await j('/api/futures'); return f.rows.length && f.rows.find((r) => r.sym === 'AAA' && r.contracts.length === 2 && r.contracts[0].oi) && f; });
  assert.deepEqual(fu.rows.find((r) => r.sym === 'NIFTY').contracts.map((c) => c.expiry), [istDateKey(Date.now() + 20 * DAY)]);

  // The feed URL refuses connections, so the server must fall back to polling quotes.
  const h2 = await until(async () => { const h = await j('/api/health'); return h.upstox.feed === 'poll' && h; });
  assert.equal(h2.upstox.connected, true);
});

test('stream ticks over the Upstox WebSocket feed into prices', { timeout: 60000 }, async (t) => {
  const fake = await fakeUpstox({ stream: true });
  t.after(() => fake.close());
  const fport = fake.address().port;
  const { j, until } = startServer(t, 18767, {
    UPSTOX_ACCESS_TOKEN: 'tok-123', UPSTOX_API_BASE: `http://127.0.0.1:${fport}`, UPSTOX_INSTRUMENTS_URL: `http://127.0.0.1:${fport}/NSE.json.gz`,
    NSE_FNO_URL: `http://127.0.0.1:${fport}/missing.csv`, FNO_MIN: '1',
  });

  const h = await until(async () => { const h = await j('/api/health'); return h.upstox.feed === 'stream' && h; });
  assert.equal(h.source, 'upstox');
  const sub = fake.subs[0];
  assert.equal(sub.method, 'sub'); assert.equal(sub.data.mode, 'full'); assert.ok(sub.guid);
  assert.deepEqual([...sub.data.instrumentKeys].sort(), ['NSE_EQ|INE000A00001', 'NSE_EQ|INE000B00002', 'NSE_INDEX|Nifty 50']);
  assert.deepEqual(h.fno, { count: 1, source: 'Upstox' }, 'NSE file missing, so the F&O list comes from Upstox futures');

  const q = await until(async () => { const q = await j('/api/quotes'); return q.stocks.AAA[4] === 250.5 && q.indices.NIFTY[4] === 26222 && q; });
  assert.equal(q.feed, 'stream'); assert.equal(q.stocks.AAA[5], 777);
  const m = await j('/api/market');
  assert.equal(m.stocks.BBB.at(-1)[4], 250.5, 'cached market body is refreshed by ticks');

  // Order flow: 5-minute candles for the F&O stocks, the futures' OI now and at the last close, bid and ask quantity.
  const f = await until(async () => { const f = await j('/api/flow'); return f.stocks.AAA && f.stocks.AAA.oi && f.stocks.AAA.prevOi && f; });
  assert.equal(f.source, 'upstox'); assert.equal(f.total, 1); assert.equal(f.covered, 1);
  const a = f.stocks.AAA;
  assert.ok(a.c.length >= 3, 'previous session and today');
  assert.deepEqual([a.oi, a.prevOi], [5500, 5000]);
  assert.ok(fake.paths.some((p) => /historical-candle\/intraday\/NSE_EQ%7CINE000A00001\/minutes\/5$/.test(p)), 'today\'s 5-minute candles');
});

test('a restart comes back at once with the saved prices and the day\'s order flow', { timeout: 60000 }, async (t) => {
  const fake = await fakeUpstox({ stream: true });
  t.after(() => fake.close());
  const fport = fake.address().port, cache = path.join(os.tmpdir(), `mr-cache-${process.pid}.json`);
  t.after(() => rmSync(cache, { force: true }));
  const env = {
    UPSTOX_ACCESS_TOKEN: 'tok-123', UPSTOX_API_BASE: `http://127.0.0.1:${fport}`, UPSTOX_INSTRUMENTS_URL: `http://127.0.0.1:${fport}/NSE.json.gz`,
    NSE_FNO_URL: `http://127.0.0.1:${fport}/missing.csv`, FNO_MIN: '1', MARKET_CACHE_FILE: cache,
  };
  const a = startServer(t, 18768, env);
  const f = await a.until(async () => { const f = await a.j('/api/flow'); return f.stocks.AAA && f.stocks.AAA.oi && f; });
  const m = await a.j('/api/market');
  a.child.kill('SIGTERM'); await once(a.child, 'exit');
  assert.ok(existsSync(cache), 'saved when the server stops');

  // Started again with no network at all: the saved prices and the book are there before any fetch.
  const b = startServer(t, 18769, { ...env, NO_FETCH: '1' });
  const m2 = await b.until(async () => { const r = await b.get('/api/market'); return r.status === 200 && r.json(); });
  assert.equal(m2.source, 'upstox');
  assert.deepEqual(m2.stocks.BBB.at(-1), m.stocks.BBB.at(-1));
  const f2 = await b.j('/api/flow');
  assert.equal(f2.covered, 1); assert.deepEqual(f2.stocks.AAA.c, f.stocks.AAA.c); assert.equal(f2.stocks.AAA.oi, f.stocks.AAA.oi);
  assert.match(b.log, /\[cache\] 2 stocks' prices and order flow for 1 from/);
  b.child.kill(); await once(b.child, 'exit');

  // A file saved on an earlier day brings back prices but not the order flow; one older than four days, nothing.
  const j = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...j, savedAt: j.savedAt - 86400e3 }));
  const c = startServer(t, 18770, { ...env, NO_FETCH: '1' });
  await c.until(async () => (await c.get('/api/market')).status === 200);
  assert.equal((await c.j('/api/flow')).covered, 0);
  c.child.kill(); await once(c.child, 'exit');
  writeFileSync(cache, JSON.stringify({ ...j, savedAt: j.savedAt - 5 * 86400e3 }));
  const d = startServer(t, 18771, { ...env, NO_FETCH: '1' });
  await d.until(() => d.j('/api/health'));
  assert.equal((await d.get('/api/market')).status, 503);
});
