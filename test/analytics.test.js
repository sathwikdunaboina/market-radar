import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../public/js/analytics.js';
import * as demo from '../public/js/demo.js';
import { parseYahooChart, normalizeChain } from '../lib/providers.js';

const universe = JSON.parse(readFileSync(new URL('../public/universe.json', import.meta.url)));
const DAY = 86400000;
const bars = (closes, t0 = Date.UTC(2026, 0, 5, 3, 45), step = DAY) => closes.map((c, i) => [t0 + i * step, c, c * 1.01, c * 0.99, c, 1000]);

test('ema and sma', () => {
  assert.deepEqual(A.sma([1, 2, 3, 4], 2).slice(1), [1.5, 2.5, 3.5]);
  const e = A.ema([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(e[1]));
  assert.equal(e[2], 2);
  assert.equal(e[3], 3);
  assert.equal(e[4], 4);
});

test('rsi is 100 on a straight rise and ~0 on a straight fall', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(A.rsi(up).at(-1), 100);
  const dn = up.slice().reverse();
  assert.ok(A.rsi(dn).at(-1) < 1);
});

test('atr of constant-range bars equals the range', () => {
  const c = Array.from({ length: 20 }, (_, i) => [i, 100, 102, 98, 100, 0]);
  assert.equal(A.atr(c, 14).at(-1), 4);
});

test('10-day breakout is found on the first close above the prior high', () => {
  const closes = [...Array(20).fill(100), 104, 106];
  const s = A.scanBreakout(bars(closes), 10, 5);
  assert.equal(s.dir, 1);
  assert.equal(s.idx, 20); // the first breakout bar, not the follow-through
  assert.ok(Math.abs(s.since - (106 / 104 - 1) * 100) < 1e-9);
  const d = A.scanBreakout(bars([...Array(20).fill(100), 95]), 10, 5);
  assert.equal(d.dir, -1);
  assert.equal(A.scanBreakout(bars(Array(25).fill(100)), 10, 5), null);
});

test('reversal needs stretched RSI and a close through the prior bar', () => {
  const closes = [...Array.from({ length: 25 }, (_, i) => 200 - i * 3)];
  const c = bars(closes);
  c.push([c.at(-1)[0] + DAY, 126, 135, 125, 134, 1000]); // green, closes above prior high
  const r = A.scanReversal(c, 5);
  assert.equal(r.dir, 1);
});

test('trend ribbon flips and scores each signal', () => {
  const closes = [...Array.from({ length: 40 }, (_, i) => 100 + i), ...Array.from({ length: 40 }, (_, i) => 139 - i * 1.5), ...Array.from({ length: 40 }, (_, i) => 80 + i * 1.5)];
  const rb = A.trendRibbon(bars(closes, 0, 60000), { len: 10, atrLen: 5, mult: 1.5 });
  const dirs = rb.signals.map((s) => s.dir);
  assert.deepEqual(dirs, [-1, 1]);
  assert.ok(rb.signals[0].result > 0, 'short during the fall made money');
  assert.equal(rb.trend.at(-1), 1);
  assert.equal(rb.stats.trades, 1);
});

test('squarify fills the rectangle', () => {
  const items = [6, 6, 4, 3, 2, 2, 1].map((value) => ({ value }));
  const out = A.squarify(items, 0, 0, 600, 400);
  const area = out.reduce((s, r) => s + r.w * r.h, 0);
  assert.ok(Math.abs(area - 240000) < 1e-6);
  for (const r of out) { assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 600 + 1e-6 && r.y + r.h <= 400 + 1e-6); }
});

test('options summary: pcr and max pain', () => {
  const s = A.optionsSummary({ strikes: [{ k: 100, ceOI: 10, peOI: 50 }, { k: 110, ceOI: 30, peOI: 30 }, { k: 120, ceOI: 60, peOI: 5 }] });
  assert.equal(s.pcr, 85 / 100);
  assert.equal(s.maxPain, 110);
  assert.equal(s.resistance[0], 120);
  assert.equal(s.support[0], 100);
});

test('snapshot and sector summary', () => {
  const c = bars([100, 100, 100, 100, 110]);
  const s = A.snapshot('X', c, c.at(-1)[0] + 20 * 3600e3);
  assert.equal(Math.round(s.pct), 10);
  assert.equal(s.rvol, 1);
  const sum = A.sectorSummary('S', ['X', 'Y'], { X: s, Y: { ...s, sym: 'Y', pct: -2 } });
  assert.equal(sum.up, 1); assert.equal(sum.down, 1); assert.ok(Math.abs(sum.avg - 4) < 1e-9);
});

test('sentiment returns a bounded score with every factor', () => {
  const c = demo.indexCandles(universe, 'NIFTY', 1);
  const s = A.sentiment(c, { breadth: { up: 30, down: 20 }, options: { pcr: 1.2 } });
  assert.ok(s.score >= -100 && s.score <= 100);
  assert.equal(s.factors.length, 8);
  assert.ok(s.factors.every((f) => Number.isFinite(f.vote)));
});

test('demo data has the live API shapes', () => {
  const m = demo.market(universe);
  const syms = new Set(universe.sectors.flatMap((s) => s.stocks));
  assert.equal(Object.keys(m.stocks).length, syms.size);
  for (const c of Object.values(m.stocks)) { assert.equal(c.length, 90); for (const x of c) assert.ok(x.length === 6 && x.every(Number.isFinite) && x[2] >= x[3]); }
  const snaps = A.snapshots(m.stocks);
  const sw = A.swingScan(m.stocks);
  assert.ok(Object.values(snaps).length === syms.size);
  assert.ok(sw.bo10.length > 0, 'demo produces some 10-day breakouts');
  const oc = demo.optionChain(universe, 'NIFTY');
  assert.equal(oc.strikes.length, 31);
  assert.equal(demo.optionChain(universe, 'SENSEX'), null);
});

test('universe: the F&O list is complete and every F&O stock has an industry sector', () => {
  const broad = (s) => s.broad || s.fno;
  const f = universe.sectors.filter((s) => s.fno);
  assert.equal(f.length, 1);
  const list = f[0].stocks;
  assert.ok(list.length > 150, 'F&O list looks too short');
  assert.equal(new Set(list).size, list.length, 'no duplicates');
  const industry = new Set(universe.sectors.filter((s) => !broad(s)).flatMap((s) => s.stocks));
  assert.deepEqual(list.filter((x) => !industry.has(x)), []);
  for (const s of universe.sectors) assert.equal(new Set(s.stocks).size, s.stocks.length, `duplicate in ${s.name}`);
});

test('resample 1m to 3m keeps OHLCV', () => {
  const t0 = Date.UTC(2026, 0, 5, 3, 45);
  const c = Array.from({ length: 6 }, (_, i) => [t0 + i * 60000, 10 + i, 11 + i, 9 + i, 10.5 + i, 1]);
  const r = A.resample(c, 3);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], [t0, 10, 13, 9, 12.5, 3]);
});

test('parse Yahoo chart JSON and skip null bars', () => {
  const j = { chart: { result: [{ meta: { regularMarketPrice: 5 }, timestamp: [1, 2, 3], indicators: { quote: [{ open: [1, null, 3], high: [2, 2, 4], low: [0.5, 1, 2], close: [1.5, 1.5, 3.5], volume: [10, 20, null] }] } }], error: null } };
  const { candles, meta } = parseYahooChart(j);
  assert.equal(meta.regularMarketPrice, 5);
  assert.deepEqual(candles, [[1000, 1, 2, 0.5, 1.5, 10], [3000, 3, 4, 2, 3.5, 0]]);
  assert.throws(() => parseYahooChart({ chart: { result: null, error: { description: 'No data found' } } }), /No data/);
});

test('normalize NSE option chain (legacy and v3 field names)', () => {
  const legacy = { records: { expiryDates: ['11-Dec-2026', '18-Dec-2026'], underlyingValue: 26100, data: [
    { strikePrice: 26000, expiryDate: '11-Dec-2026', CE: { openInterest: 100, changeinOpenInterest: 5 }, PE: { openInterest: 200, changeinOpenInterest: -3 } },
    { strikePrice: 26000, expiryDate: '18-Dec-2026', CE: { openInterest: 999 } },
    { strikePrice: 26100, expiryDate: '11-Dec-2026', CE: { openInterest: 300 } },
  ] } };
  const c = normalizeChain('NIFTY', legacy);
  assert.equal(c.expiry, '11-Dec-2026');
  assert.deepEqual(c.strikes, [{ k: 26000, ceOI: 100, peOI: 200, ceChg: 5, peChg: -3 }, { k: 26100, ceOI: 300, peOI: 0, ceChg: 0, peChg: 0 }]);
  const v3 = { records: { underlyingValue: 26100, data: [{ strikePrice: 26000, expiryDates: '11-Dec-2026', CE: { openInterest: 7 }, PE: { openInterest: 9 } }] } };
  assert.equal(normalizeChain('NIFTY', v3, '11-Dec-2026').strikes[0].peOI, 9);
});
