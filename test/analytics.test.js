import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../public/js/analytics.js';
import * as demo from '../public/js/demo.js';
import { parseYahooChart, normalizeChain, nseDateToIso } from '../lib/providers.js';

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
  assert.equal(oc.strikes.length, 41);
  assert.equal(demo.optionChain(universe, 'SENSEX'), null);
  const fno = universe.sectors.find((s) => s.fno).stocks, notFno = [...syms].find((x) => !fno.includes(x));
  assert.equal(demo.optionChain(universe, notFno), null, 'stocks outside F&O have no options');
  const st = demo.optionChain(universe, 'RELIANCE');
  assert.equal(st.symbol, 'RELIANCE'); assert.ok(st.expiries.length >= 3 && st.expiries.includes(st.expiry));
  for (const e of st.expiries) assert.equal(new Date(e + 'T00:00:00Z').getUTCDay(), 2, 'NSE expiries fall on Tuesdays');
  assert.ok(st.strikes.every((x, i, a) => !i || (x.ceLtp <= a[i - 1].ceLtp && x.peLtp >= a[i - 1].peLtp)), 'calls cheapen and puts dearen as the strike rises');
  assert.ok(st.strikes.every((x) => x.ceLtp >= Math.max(0, st.underlying - x.k) - 0.05), 'calls at least intrinsic');
  const later = demo.optionChain(universe, 'RELIANCE', st.expiries.at(-1));
  assert.equal(later.expiry, st.expiries.at(-1));
  assert.ok(later.strikes[20].ceLtp > st.strikes[20].ceLtp, 'more time, more premium');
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
  assert.equal(c.expiry, '2026-12-11');
  assert.deepEqual(c.expiries, ['2026-12-11', '2026-12-18']);
  const pick = (x) => ({ k: x.k, ceOI: x.ceOI, peOI: x.peOI, ceChg: x.ceChg, peChg: x.peChg });
  assert.deepEqual(c.strikes.map(pick), [{ k: 26000, ceOI: 100, peOI: 200, ceChg: 5, peChg: -3 }, { k: 26100, ceOI: 300, peOI: 0, ceChg: 0, peChg: 0 }]);
  const eq = { records: { expiryDates: ['29-Dec-2026'], underlyingValue: 1412, data: [{ strikePrice: 1400, expiryDates: '29-Dec-2026',
    CE: { openInterest: 50, changeinOpenInterest: 5, totalTradedVolume: 900, lastPrice: 31.5, change: 3.5, impliedVolatility: 24.1 },
    PE: { openInterest: 40, changeinOpenInterest: -2, totalTradedVolume: 0, lastPrice: 0, change: 0, impliedVolatility: 0 } }] } };
  assert.deepEqual(normalizeChain('RELIANCE', eq, '29-Dec-2026').strikes[0], { k: 1400, ceOI: 50, ceChg: 5, ceVol: 900, ceLtp: 31.5, ceLtpChg: 3.5, ceIV: 24.1, peOI: 40, peChg: -2, peVol: 0, peLtp: null, peLtpChg: null, peIV: null });
  assert.equal(nseDateToIso('5-Jan-2027'), '2027-01-05');
  const v3 = { records: { underlyingValue: 26100, data: [{ strikePrice: 26000, expiryDates: '11-Dec-2026', CE: { openInterest: 7 }, PE: { openInterest: 9 } }] } };
  assert.equal(normalizeChain('NIFTY', v3, '11-Dec-2026').strikes[0].peOI, 9);
});

// ---------- top index option picks ----------
const ISTD = (iso) => Date.parse(iso + 'T04:30:00Z'); // 10:00 IST on that date
const fiveMin = (n, from, to, t0 = Date.UTC(2026, 11, 7, 3, 45)) => Array.from({ length: n }, (_, i) => {
  const c = from + ((to - from) * i) / (n - 1) + Math.sin(i) * 4;
  return [t0 + i * 300000, c - 2, c + 6, c - 6, c, 1000];
});
// A chain around spot: OI peaks at spot+3 strikes (calls) and spot-3 strikes (puts); calls gaining, puts falling today.
function mkChain(spot, step, { expiry = '2026-12-15', zeroVol = [] } = {}) {
  const atm = Math.round(spot / step) * step, strikes = [];
  for (let i = -10; i <= 10; i++) {
    const k = atm + i * step, ce = Math.max(1, spot - k + 80 - i * 5), pe = Math.max(1, k - spot + 80 + i * 5);
    strikes.push(A.chainRow(k,
      { oi: 1e5 * Math.exp(-(((i - 3) / 4) ** 2)), chg: 2e4, vol: zeroVol.includes(k) ? 0 : 5e5 * Math.exp(-((i / 5) ** 2)), ltp: ce, ltpChg: 12, iv: 13 + Math.abs(i) * 0.3 },
      { oi: 1e5 * Math.exp(-(((i + 3) / 4) ** 2)), chg: 1e4, vol: 4e5 * Math.exp(-((i / 5) ** 2)), ltp: pe, ltpChg: -9, iv: 14 + Math.abs(i) * 0.3 }));
  }
  return { symbol: 'X', underlying: spot, expiry, expiries: [expiry], lot: 75, strikes };
}
const now = ISTD('2026-12-07');
// A sentiment reading whose trend ribbon, price-vs-average and breadth votes all point the score's way.
const sent = (score, label, agree = true) => ({ score, label, factors: ['ribbon', 'vwap', 'breadth'].map((key) => ({ key, vote: (agree ? 1 : -1) * Math.sign(score) * 0.6 })) });

test('trade expiry skips an option that expires today', () => {
  assert.equal(A.tradeExpiry(['2026-12-07', '2026-12-14', '2026-12-28'], now), '2026-12-14');
  assert.equal(A.tradeExpiry(['2026-12-28', '2026-12-14'], now), '2026-12-14');
  assert.equal(A.tradeExpiry(['2026-12-07'], now), '2026-12-07'); // nothing later listed: keep it
  assert.equal(A.tradeExpiry(['2026-11-30'], now), null);
  assert.equal(A.tradeExpiry(['2026-12-08', '2026-12-15'], now), '2026-12-08');
  assert.equal(A.tradeExpiry(['2026-12-08', '2026-12-15'], now, 1), '2026-12-15', 'rollDays 1 also skips tomorrow');
  assert.equal(A.signed(-41), '−41'); assert.equal(A.signed(7), '+7'); assert.equal(A.signed(0), '0');
});

test('black-scholes delta: about 0.5 at the money, puts are calls minus one', () => {
  const c = A.bsDelta(26000, 26000, 7 / 365, 0.13, true), p = A.bsDelta(26000, 26000, 7 / 365, 0.13, false);
  assert.ok(c > 0.5 && c < 0.56, String(c));
  assert.ok(Math.abs(c - 1 - p) < 1e-9);
  assert.ok(A.bsDelta(26000, 26500, 7 / 365, 0.13, true) < 0.2);
  assert.equal(A.bsDelta(26000, 25000, 0, 0.13, true), 1); // expired in the money
});

test('option picks: calls in an uptrend, puts in a downtrend, nothing when neutral', () => {
  const up = { id: 'NIFTY', name: 'Nifty 50', candles: fiveMin(80, 25800, 26020), sentiment: sent(55, 'Buy'), prevScores: [48], chain: mkChain(26020, 50, { zeroVol: [26050] }) };
  const dn = { id: 'BANKNIFTY', name: 'Bank Nifty', candles: fiveMin(80, 59600, 59180), sentiment: sent(-70, 'Strong sell'), prevScores: [-66], chain: mkChain(59180, 100) };
  const flat = { id: 'FINNIFTY', name: 'Fin Nifty', candles: fiveMin(80, 27600, 27610), sentiment: sent(8, 'Neutral'), prevScores: [5], chain: mkChain(27610, 50) };
  const gone = { id: 'SENSEX', name: 'Sensex', candles: fiveMin(80, 85000, 85300), sentiment: sent(45, 'Buy'), prevScores: [45], chain: null, reason: 'Log in to Upstox.' };
  const r = A.optionPicks([up, dn, flat, gone], { now });
  assert.equal(r.picks.length, 4);
  assert.deepEqual(r.picks.map((q) => q.score), [...r.picks.map((q) => q.score)].sort((a, b) => b - a), 'sorted by score');
  for (const id of ['NIFTY', 'BANKNIFTY']) assert.equal(r.picks.filter((q) => q.id === id).length, 2, 'two per index');
  for (const q of r.picks) {
    const ch = q.id === 'NIFTY' ? up.chain : dn.chain, step = q.id === 'NIFTY' ? 50 : 100;
    assert.equal(q.side, q.id === 'NIFTY' ? 'CE' : 'PE');
    assert.ok(q.sl < q.ltp && q.ltp < q.target, `${q.id} ${q.k}: ${q.sl} < ${q.ltp} < ${q.target}`);
    assert.ok(q.sl >= q.ltp * 0.5 - 0.05, 'stop never more than half the premium');
    assert.ok(q.dir * (q.idxTarget - q.spot) > 0 && q.dir * (q.spot - q.idxStop) > 0, 'index levels on the right sides');
    assert.ok(Math.abs(q.k - ch.underlying) <= 3.5 * step, 'near the money');
    assert.ok(q.score >= 0 && q.score <= 100 && q.why.length >= 3);
    assert.equal(q.lot, 75);
  }
  assert.ok(!r.picks.some((q) => q.id === 'NIFTY' && q.k === 26050), 'a strike with no trades today is skipped');
  const row = (id) => r.indices.find((x) => x.id === id);
  assert.equal(row('FINNIFTY').picks, 0); assert.match(row('FINNIFTY').why, /\+8 is inside ±40: no clear direction/);
  for (const q of r.picks) {
    assert.ok(q.inWindow, '10:00 IST is inside the entry hours');
    assert.ok(q.lock && q.ltp < q.lock.sl && q.lock.sl < q.lock.at && q.lock.at < q.target, 'profit lock between entry and target');
    assert.ok(q.dir * (q.lock.idxStop - q.spot) > 0 && q.dir * (q.lock.idx - q.lock.idxStop) > 0);
  }
  assert.equal(row('SENSEX').picks, 0); assert.equal(row('SENSEX').why, 'Log in to Upstox.');
  assert.match(r.picks.find((q) => q.id === 'NIFTY').why[0], /^Nifty 50 sentiment Buy \(\+55\)$/);
  assert.match(r.picks.find((q) => q.id === 'NIFTY').why.join(' '), /long build-up/);
  // The test puts fall in price on rising OI (writers adding): scored as short build-up, against the trade.
  const bn = r.picks.find((q) => q.id === 'BANKNIFTY');
  assert.match(bn.why.join(' '), /short build-up/); assert.equal(bn.parts.flow, 0);
  assert.match(bn.why.join(' '), /Call OI building faster than put OI/);
});

test('pick direction: threshold, two bars in a row, trend and breadth agreeing', () => {
  const v = (x) => ({ ribbon: x, vwap: x, breadth: x });
  assert.deepEqual(A.pickDirection(45, [41], v(1)), { dir: 1, why: '' });
  assert.deepEqual(A.pickDirection(-60, [-45], v(-0.2)), { dir: -1, why: '' });
  assert.match(A.pickDirection(39, [60], v(1)).why, /\+39 is inside ±40/);
  assert.match(A.pickDirection(45, [30], v(1)).why, /2 five-minute bars in a row/);
  assert.match(A.pickDirection(45, [], v(1)).why, /2 five-minute bars in a row/);
  assert.equal(A.pickDirection(45, [-50], v(1)).dir, 0, 'the bar before pointed the other way');
  assert.equal(A.pickDirection(45, [41], { ribbon: 1, vwap: 1 }).why, 'Bullish sentiment, but member breadth does not agree.');
  assert.equal(A.pickDirection(-45, [-41], { ribbon: 1, vwap: 1, breadth: 0 }).why, 'Bearish sentiment, but the trend ribbon, price against its session average and member breadth do not agree.');
  const loose = { ...A.PICK_RULES, minScore: 20, confirm: 1, agree: [] };
  assert.equal(A.pickDirection(25, [], {}, loose).dir, 1, 'the first version of the rules');
});

test('option picks outside the entry hours are marked watch only', () => {
  const up = { id: 'NIFTY', name: 'Nifty 50', candles: fiveMin(80, 25800, 26020), sentiment: sent(55, 'Buy'), prevScores: [48], chain: mkChain(26020, 50) };
  const late = A.optionPicks([{ ...up, asOf: Date.parse('2026-12-07T14:05:00+05:30') }], { now });
  assert.ok(late.picks.length && late.picks.every((q) => !q.inWindow));
  const early = A.optionPicks([{ ...up, asOf: Date.parse('2026-12-07T09:40:00+05:30') }], { now });
  assert.ok(early.picks.every((q) => !q.inWindow));
  const inside = A.optionPicks([{ ...up, asOf: Date.parse('2026-12-07T09:45:00+05:30') }], { now });
  assert.ok(inside.picks.every((q) => q.inWindow));
  const split = A.optionPicks([{ ...up, sentiment: sent(55, 'Buy', false) }], { now });
  assert.equal(split.picks.length, 0); assert.match(split.indices[0].why, /do not agree/);
});

test('stock shortlist ranks F&O movers and skips quiet or non-F&O stocks', () => {
  const day = (i, c, v = 1000) => [Date.UTC(2026, 10, 1 + i, 3, 45), c, c * 1.005, c * 0.995, c, v];
  const series = (last, lastBar) => [...Array.from({ length: 30 }, (_, i) => day(i, 100)), lastBar(last)];
  const stocks = {
    RUN: series(103, (p) => [Date.UTC(2026, 11, 7, 3, 45), 100, 103.1, 99.9, p, 4000]),   // +3%, closes at the high, 4x volume
    DROP: series(98, (p) => [Date.UTC(2026, 11, 7, 3, 45), 100, 100.2, 97.9, p, 2000]),   // -2%, near the low
    FADE: series(101, (p) => [Date.UTC(2026, 11, 7, 3, 45), 100, 103, 99, p, 1000]),      // +1%, well off the high
    QUIET: series(100.2, (p) => [Date.UTC(2026, 11, 7, 3, 45), 100, 100.5, 99.8, p, 1000]),
    CASH: series(105, (p) => [Date.UTC(2026, 11, 7, 3, 45), 100, 105, 100, p, 5000]),
  };
  const snaps = A.snapshots(stocks, Date.UTC(2026, 11, 7, 12));
  const r = A.stockShortlist(stocks, snaps, { fno: ['RUN', 'DROP', 'FADE', 'QUIET'], sectorOf: { RUN: 'Metal', DROP: 'IT' }, sectorAvg: { Metal: 1, IT: 0.4 } });
  assert.deepEqual(r.map((x) => x.sym), ['RUN', 'DROP', 'FADE']);
  assert.deepEqual(r.map((x) => x.dir), [1, -1, 1]);
  assert.ok(r[0].score > 90 && r[0].trend);
  assert.ok(r[1].score < r[0].score);
  assert.equal(A.stockShortlist(stocks, snaps, { fno: ['RUN', 'DROP', 'FADE'], n: 1 }).length, 1);
});

test('option picks for stocks: one strike per stock', () => {
  const mk = (id, spot, step, dir) => ({ id, name: id, candles: fiveMin(80, spot - dir * spot * 0.01, spot), sentiment: sent(dir * 60, dir > 0 ? 'Buy' : 'Sell'), prevScores: [dir * 55], asOf: ISTD('2026-12-07'), chain: mkChain(spot, step) });
  const r = A.optionPicks([mk('TATASTEEL', 160, 2.5, 1), mk('ADANIENT', 2400, 20, -1)], { now, max: 6, perIndex: 1 });
  assert.equal(r.picks.length, 2);
  assert.deepEqual(r.picks.map((q) => q.side).sort(), ['CE', 'PE']);
  assert.ok(r.candidates > 2);
});

// ---------- order flow ----------
test('volume profile spreads each bar over its range and estimates the share bought', () => {
  const c = [[0, 100, 102, 100, 102, 1000], [1, 101, 101, 99, 99, 3000]]; // closes at its high, then at its low
  const p = A.volumeProfile(c, { bins: 4 });
  assert.equal(p.total, 4000);
  assert.equal(p.buyPct, 25);
  assert.deepEqual(p.rows.map((r) => Math.round(r.vol)), [1125, 1375, 1125, 375]);
  assert.deepEqual(p.rows.map((r) => Math.round(r.buy)), [0, 250, 375, 375]);
  assert.equal(p.pocI, 1);
  assert.deepEqual(p.vaI, [0, 2]);
  assert.equal(A.volumeProfile([[0, 1, 1, 1, 1, 0]]), null);
});

test('order blocks: the last down bar before a breakout burst, then tested and broken', () => {
  const t0 = Date.UTC(2026, 11, 8, 3, 45), M5 = 300000;
  const c = Array.from({ length: 16 }, (_, i) => [t0 + i * M5, 100, 100.5, 99.5, i % 2 ? 100.1 : 99.9, 1000]);
  c.push([t0 + 16 * M5, 100.2, 100.3, 99.6, 99.7, 1000]);   // the down bar
  c.push([t0 + 17 * M5, 99.8, 101.8, 99.8, 101.7, 3000]);   // burst above the last 8 highs, 2 points from 99.7
  c.push([t0 + 18 * M5, 101.7, 102.2, 101.6, 102, 1500]);
  c.push([t0 + 19 * M5, 102, 102, 100.2, 100.8, 1500]);     // back into the block
  c.push([t0 + 20 * M5, 100.8, 101.6, 100.7, 101.5, 1000]);
  const obs = A.orderBlocks(c).filter((b) => b.dir > 0);
  assert.equal(obs.length, 1);
  assert.deepEqual([obs[0].top, obs[0].bot, obs[0].i, obs[0].confirm, obs[0].tests, obs[0].broken], [100.3, 99.6, 16, 17, 1, false]);
  assert.equal(A.nearestBlock(obs, 101, 1).status, 'away');
  assert.equal(A.nearestBlock(obs, 100.4, 1).status, 'near');
  assert.equal(A.nearestBlock(obs, 100, 1).status, 'in');
  assert.equal(A.nearestBlock(obs, 100, -1), null);
  c.push([t0 + 21 * M5, 101.5, 101.5, 99.2, 99.4, 2000]);   // closes below it
  assert.equal(A.orderBlocks(c).find((b) => b.i === 16).broken, true);
});

test('futures OI build-up readings', () => {
  assert.deepEqual([[1, 2], [1, -2], [-1, 2], [-1, -2]].map(([p, o]) => A.oiBuildup(p, o).label), ['Long build-up', 'Short covering', 'Short build-up', 'Long unwinding']);
  assert.equal(A.oiBuildup(1, NaN), null);
  assert.equal(A.oiBuildup(0, 3), null);
});

test('flow read: five signals for the day\'s direction, missing inputs left out', () => {
  const t0 = Date.UTC(2026, 11, 8, 3, 45), M5 = 300000;
  const prev = Array.from({ length: 20 }, (_, i) => [t0 - 86400000 + i * M5, 98, 98.5, 97.5, 98, 1000]);
  const today = Array.from({ length: 30 }, (_, i) => { const p = 100 + i * 0.1; return [t0 + i * M5, p - 0.05, p + 0.05, p - 0.1, p + 0.04, 1000 + 50 * i]; });
  const x = { sym: 'RUN', candles: [...prev, ...today], price: 102.94, pct: 2, rvol: 2, oi: 110, prevOi: 100, tbq: 1500, tsq: 1000 };
  const r = A.flowRead(x);
  assert.equal(r.dir, 1);
  assert.deepEqual(Object.fromEntries(Object.entries(r.sig).map(([k, s]) => [k, s.vote])), { vwap: 1, poc: 1, buy: 1, oi: 1, book: 1 });
  assert.equal(r.buildup.label, 'Long build-up');
  assert.equal(r.agree, 5); assert.equal(r.avail, 5);
  assert.equal(r.score, Math.round(100 * (0.5 + 0.2 * (2 / 3) + 0.15)));
  const bare = A.flowRead({ ...x, oi: NaN, prevOi: 0, tbq: 0, tsq: 0 });
  assert.equal(bare.avail, 3); assert.equal(bare.sig.oi, null); assert.equal(bare.sig.book, null);
  assert.equal(A.flowRead({ ...x, pct: 0.01 }).dir, 0);
});

test('star checks: Nifty, its breadth, the sector, volume and time must all lean the trade\'s way', () => {
  const R = A.STAR_RULES, at = 10 * 60;
  const call = { dir: 1, niftyScore: 35, niftyBreadth: 0.4, sectorAvg: 0.8, rvol: 2, minute: at };
  const a = A.starChecks(call);
  assert.equal(a.pass, true); assert.equal(a.passed, 5);
  assert.deepEqual(a.checks.map((c) => c.key), ['nifty', 'breadth', 'sector', 'rvol', 'time']);
  assert.equal(a.checks.find((c) => c.key === 'breadth').detail, '70%'); // 0.4: 70 of every 100 moving stocks rising
  // the same numbers fail a put: everything leans up
  const put = A.starChecks({ ...call, dir: -1 });
  assert.equal(put.pass, false); assert.equal(put.passed, 2); // only volume and time
  assert.equal(A.starChecks({ dir: -1, niftyScore: -35, niftyBreadth: -0.4, sectorAvg: -0.8, rvol: 2, minute: at }).pass, true);
  // each check on its own, at its edge
  const one = (k, v) => A.starChecks({ ...call, [k]: v }).checks.find((c) => c.key === ({ niftyScore: 'nifty', niftyBreadth: 'breadth', sectorAvg: 'sector', rvol: 'rvol', minute: 'time' })[k]).ok;
  assert.equal(one('niftyScore', R.nifty), true); assert.equal(one('niftyScore', R.nifty - 1), false);
  assert.equal(one('niftyBreadth', R.breadth), true); assert.equal(one('niftyBreadth', 0.29), false);
  assert.equal(one('sectorAvg', R.sector), true); assert.equal(one('sectorAvg', 0.49), false);
  assert.equal(one('rvol', R.rvol), true); assert.equal(one('rvol', 1.49), false);
  assert.equal(one('minute', R.entryTo), true); assert.equal(one('minute', R.entryTo + 1), false);
  // a missing number fails its check rather than passing quietly
  for (const k of ['niftyScore', 'niftyBreadth', 'sectorAvg', 'rvol', 'minute']) assert.equal(one(k, NaN), false, k);
  // rules can be changed (the backtest tries others)
  assert.equal(A.starChecks({ ...call, rvol: 1.2 }, { ...R, rvol: 1 }).pass, true);
});

test('star live checks: only one that is known and against the trade counts', () => {
  const none = A.starConfirms({ dir: 1, fut: null, optFlow: 0.5, shift: 0.5, news: null, book: NaN });
  assert.equal(none.against, 0); assert.equal(none.known, 0);
  assert.ok(none.list.every((c) => c.state === 'na'));
  const good = A.starConfirms({ dir: 1, fut: { dir: 1, label: 'Long build-up' }, optFlow: 1, shift: 0.8, news: 'positive', book: 1.5 });
  assert.equal(good.agree, 5); assert.equal(good.against, 0);
  assert.equal(good.list.find((c) => c.key === 'shift').detail, 'put OI building faster');
  const bad = A.starConfirms({ dir: 1, fut: { dir: -1, label: 'Short build-up' }, optFlow: 0, shift: 0.2, news: 'negative', book: 0.5 });
  assert.equal(bad.against, 5);
  assert.equal(bad.list.find((c) => c.key === 'book').detail, 'offers 2.00×');
  // the same readings back a put
  const put = A.starConfirms({ dir: -1, fut: { dir: -1, label: 'Short build-up' }, optFlow: 1, shift: 0.8, news: 'negative', book: 0.5 });
  assert.equal(put.against, 0); assert.equal(put.agree, 5);
  assert.equal(put.list.find((c) => c.key === 'shift').detail, 'call OI building faster');
  // in between: neither for nor against
  const mid = A.starConfirms({ dir: 1, fut: null, optFlow: 0.8, shift: 0.5, news: 'mixed', book: 1.1 });
  assert.deepEqual(mid.list.map((c) => c.state), ['na', 'ok', 'na', 'na', 'na']);
  assert.equal(A.starConfirms({ dir: 1, optFlow: 0.3 }).list.find((c) => c.key === 'opt').state, 'no');
});

test('star score ranks by the option\'s score and how strongly the market leans the trade\'s way', () => {
  const q = { dir: 1, score: 100 }, x = { niftyScore: 60, niftyBreadth: 0.6, sectorAvg: 1.5, rvol: 3 };
  const all = { known: 5, agree: 5 };
  assert.equal(A.starScore(q, x, all), 100);
  assert.equal(A.starScore({ ...q, score: 60 }, x, all), 80);
  assert.ok(A.starScore(q, { ...x, niftyScore: 25 }, all) < 100);
  assert.equal(A.starScore(q, x, { known: 0, agree: 0 }), 95); // nothing known: half the live share
  // leaning the other way earns nothing rather than taking points off
  assert.equal(A.starScore({ dir: -1, score: 80 }, x, { known: 1, agree: 0 }), 40 + 5);
});

test('flow levels: nearest support and resistance each side, the block zone and reward to risk', () => {
  const t0 = Date.UTC(2026, 11, 11, 3, 45), bar = (i, o, h, l, c, v = 1000) => [t0 + i * 300000, o, h, l, c, v];
  const prev = [bar(-80, 100, 104, 99, 103), bar(-79, 103, 106, 102, 105)]; // previous high 106, low 99, close 105
  // today: opens 105, dips to 104, runs to 111, now 110
  const day = [bar(0, 105, 105.5, 104, 104.5), bar(1, 104.5, 107, 104.4, 106.8), bar(2, 106.8, 111, 106.5, 110.5), bar(3, 110.5, 110.8, 109.6, 110)];
  const prof = A.volumeProfile(day), vw = A.vwap(day).at(-1);
  const block = { dir: 1, top: 105.5, bot: 104, broken: false, tests: 0 };
  const up = A.flowLevels({ dir: 1, price: 110, day, prev, prof, vwap: vw, blocks: [block], atrD: 4 });
  // above: the day high 111, then the day low + 2 ranges (104 + 8 = 112); below: the nearest of VWAP, value area, ...
  assert.equal(up.res[0].name, 'Day high'); assert.equal(up.res[0].price, 111);
  assert.equal(up.res[1].price, 112);
  assert.ok(up.sup[0].price < 110 && up.sup[1].price < up.sup[0].price, 'supports below the price, nearest first');
  assert.ok((up.sup[0].price - up.sup[1].price) / 110 * 100 >= A.LEVEL_RULES.gap, 'kept levels are apart');
  assert.equal(up.stop, up.sup[0]); assert.equal(up.target, up.res[0]);
  assert.ok(Math.abs(up.rr - (111 - 110) / (110 - up.sup[0].price)) < 1e-9);
  assert.ok(Math.abs(up.risk - ((110 - up.sup[0].price) / 110) * 100) < 1e-9);
  assert.equal(up.zone, null, 'the bullish block is far below');
  // price back in the block: it becomes the zone
  const inBlock = A.flowLevels({ dir: 1, price: 105, day, prev, prof, vwap: vw, blocks: [block], atrD: 4 });
  assert.equal(inBlock.zone.top, 105.5); assert.equal(inBlock.zone.status, 'in');
  // a fall: the stop is the first resistance, the target the first support
  const dn = A.flowLevels({ dir: -1, price: 110, day, prev, prof, vwap: vw, blocks: [], atrD: 4 });
  assert.equal(dn.stop, dn.res[0]); assert.equal(dn.target, dn.sup[0]);
  // nothing above and no daily range: no target, so no reward to risk
  const top = A.flowLevels({ dir: 1, price: 111.5, day, prev, prof, vwap: vw, blocks: [] });
  assert.equal(top.res.length, 0); assert.equal(top.target, undefined); assert.ok(Number.isNaN(top.rr));
  assert.equal(A.flowLevels({ dir: 1, price: 110, day: [], prev }), null);
});
