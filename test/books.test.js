// Book picks: the setups taken from trading books, the option structure, expiry and legs, and the backtest's trade replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../public/js/analytics.js';
import { simulateSwing, staysInside, summarizeR, runIntraday } from '../lib/backtest-books.js';

const DAY = 86400000, IST = 330 * 60000;
const day0 = Date.UTC(2026, 0, 5) - IST + 15.5 * 3600000; // a 15:30 IST close
const bar = (i, o, h, l, c, v = 1000) => [day0 + i * DAY, o, h, l, c, v];
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// A steady uptrend, then two down days to the 20-day EMA and a day that closes back up.
function pullbackSeries() {
  const c = [];
  for (let i = 0; i < 70; i++) { const p = 100 + 0.5 * i; c.push(bar(i, p - 0.2, p + 0.6, p - 0.6, p)); }
  for (const drop of [1.8, 1.8]) {
    const p = c[c.length - 1][4] - drop;
    c.push(bar(c.length, p + drop * 0.8, p + drop, p - 0.3, p));
    const e20 = A.ema(c.map((x) => x[4]), 20).at(-1);
    c[c.length - 1][3] = Math.min(c[c.length - 1][3], e20 - 0.05); // the low reaches the 20-day EMA
  }
  const prev = c[c.length - 1][4];
  c.push(bar(c.length, prev, prev + 0.8, prev - 0.2, prev + 0.6));
  return c;
}

test('trend pullback (Murphy): a dip to the 20-day EMA in an uptrend that closes back up', () => {
  const c = pullbackSeries(), s = A.bookDaily(c).filter((x) => x.id === 'pullback');
  assert.equal(s.length, 1);
  const p = s[0];
  assert.equal(p.dir, 1); assert.equal(p.entry, c.at(-1)[4]);
  assert.ok(p.risk >= p.atr - 1e-9 && p.risk <= 3 * p.atr + 1e-9, 'the stop sits 1 to 3 ATRs away');
  assert.ok(near(p.entry - p.stop, p.risk) && near(p.target - p.entry, 2 * p.risk), 'target two risks away');
  assert.match(p.why, /Uptrend/);
  // The same series one day earlier (still falling) is no setup, and too short a history gives none.
  assert.equal(A.bookDaily(c.slice(0, -1)).filter((x) => x.id === 'pullback').length, 0);
  assert.deepEqual(A.bookDaily(c.slice(-40)), []);
});

test('volume breakout (Murphy, Schwager) and the quiet range squeeze (Natenberg, McMillan)', () => {
  const c = [];
  for (let i = 0; i < 70; i++) { const p = 100 + (i % 2 ? 0.4 : -0.4); c.push(bar(i, p, p + 0.5, p - 0.5, p)); }
  const quiet = A.bookDaily(c);
  assert.deepEqual(quiet.map((x) => x.id), ['range'], 'a narrow, flat range');
  assert.equal(quiet[0].dir, 0); assert.ok(quiet[0].lo < 100 && quiet[0].hi > 100);
  c.push(bar(70, 100.2, 103.2, 100.1, 103, 3000)); // above the 20-day high on three times the volume
  const b = A.bookDaily(c).find((x) => x.id === 'breakout');
  assert.equal(b.dir, 1); assert.ok(near(b.volX, 3)); assert.ok(near(b.level, 100.9));
  assert.ok(b.stop < b.level, 'the stop is back under the old high');
  c[70][5] = 1200; // the same close on ordinary volume is no breakout
  assert.equal(A.bookDaily(c).some((x) => x.id === 'breakout'), false);
});

// Five-minute bars for one session from 09:15 IST; prices: one close per bar (opens at the previous close).
function session(dayIdx, closes, vols) {
  const t0 = Date.UTC(2026, 0, 5 + dayIdx) - IST + (9 * 60 + 15) * 60000;
  return closes.map((p, i) => { const o = i ? closes[i - 1] : p; return [t0 + i * 300000, o, Math.max(o, p) + 0.05, Math.min(o, p) - 0.05, p, vols ? vols[i] : 1000]; });
}

// The previous session's value centred near 100; today opens above it and closes back inside from 09:45.
function valueDay(after = []) {
  const cl = Array.from({ length: 75 }, (_, i) => 100 + 0.9 * Math.sin(i / 2));
  const prev = session(0, cl, cl.map((p) => (Math.abs(p - 100) < 0.3 ? 3000 : 400))), vp = A.volumeProfile(prev);
  const today = session(1, [...Array.from({ length: 6 }, (_, i) => vp.vaHi + 0.3 - i * 0.03), ...Array(12).fill(vp.vaHi - 0.1), ...after]);
  today[0][1] = vp.vaHi + 0.35; today[0][2] = vp.vaHi + 0.4; // the open and the day's high, above value
  return { prev, vp, today };
}

test('value area 80% rule (Dalton): an open above value, accepted back inside for two half-hours, aims for the far side', () => {
  const { prev, vp, today } = valueDay();
  const s = A.valueArea80(prev, today);
  assert.equal(s.id, 'value80'); assert.equal(s.dir, -1); assert.equal(s.opened, 'above');
  assert.ok(near(s.target, vp.vaLo)); assert.ok(near(s.entry, vp.vaHi - 0.1));
  assert.equal(A.istParts(s.at).min, 9 * 60 + 15 + 90, 'entry at 10:45, after the second half-hour back inside');
  assert.ok(near(s.stop, vp.vaHi + 0.4), 'stop at the high made outside value'); assert.ok(near(s.rr, (vp.vaHi - 0.1 - vp.vaLo) / 0.5, 1e-6));
  const far = today.map((x) => [...x]); far[0][2] = vp.vaHi + 3;
  assert.equal(A.valueArea80(prev, far), null, 'a stop further away than the target: no trade');
  // Opening inside value is no setup; nor is one still forming (only a half-hour and a bit back inside).
  const inside = today.map((x) => [...x]); inside[0][1] = vp.poc;
  assert.equal(A.valueArea80(prev, inside), null);
  assert.equal(A.valueArea80(prev, today.slice(0, 15)), null);
});

test('options rich or cheap, the structure each setup trades, and the expiry', () => {
  assert.equal(A.volRegime(40, 25).key, 'rich'); assert.equal(A.volRegime(20, 25).key, 'cheap'); assert.equal(A.volRegime(27, 25).key, 'fair');
  assert.equal(A.volRegime(27, 25, 80).key, 'rich', 'a high IV rank tips a fair ratio to rich');
  assert.equal(A.volRegime(NaN, 25).key, 'unknown');
  const up = { id: 'pullback', dir: 1 }, dn = { id: 'breakout', dir: -1 }, sq = { id: 'range', dir: 0 }, va = { id: 'value80', dir: 1 };
  assert.deepEqual(['cheap', 'fair', 'rich', 'unknown'].map((key) => A.bookStructure(up, { key })), ['long-call', 'bull-call', 'bull-put', 'bull-call']);
  assert.deepEqual(['cheap', 'fair', 'rich'].map((key) => A.bookStructure(dn, { key })), ['long-put', 'bear-put', 'bear-call']);
  assert.deepEqual(['cheap', 'fair', 'rich'].map((key) => A.bookStructure(sq, { key })), ['long-straddle', 'long-straddle', null], 'no squeeze trade when the move is priced in');
  assert.equal(A.bookStructure(va, { key: 'rich' }), 'long-call', 'within the day: the option itself');
  const now = Date.parse('2026-12-14T10:00:00+05:30'), exps = ['2026-12-29', '2027-01-26', '2027-02-23'];
  assert.equal(A.bookExpiry(exps, 'bull-call', up, now), '2027-01-26', 'buyers skip the last three weeks');
  assert.equal(A.bookExpiry(exps, 'bull-put', up, now), '2026-12-29', 'sellers take the nearest with a week or more');
  assert.equal(A.bookExpiry(exps, 'long-call', va, now), '2026-12-29');
  assert.equal(A.bookExpiry(exps, 'bull-put', up, Date.parse('2026-12-24T10:00:00+05:30')), '2027-01-26');
});

test('legs: spreads sell where the setup says the move should stop', () => {
  const now = Date.parse('2026-12-14T10:00:00+05:30'), T = A.yearsLeft('2027-01-26', now), spot = 1000, strikes = [];
  for (let k = 800; k <= 1200; k += 20) strikes.push(A.chainRow(k, { oi: 1000, ltp: +A.bsPrice(spot, k, T, 0.3, true).toFixed(2), iv: 30 }, { oi: 1000, ltp: +A.bsPrice(spot, k, T, 0.3, false).toFixed(2), iv: 30 }));
  const ch = { symbol: 'AAA', underlying: spot, expiry: '2027-01-26', lot: 500, strikes };
  const setup = { id: 'pullback', dir: 1, entry: 1000, stop: 955, target: 1090 };
  const ks = (id, s = setup) => A.bookLegs(id, ch, s, { lot: 500, now }).map((l) => `${l.side > 0 ? '+' : '-'}${l.k}${l.type}`);
  assert.deepEqual(ks('bull-call'), ['+1000CE', '-1100CE'], 'buy at the money, sell at the first strike past the target');
  assert.deepEqual(ks('long-straddle'), ['+1000CE', '+1000PE']);
  const bp = ks('bull-put');
  assert.equal(bp[0], '-940PE', 'sell the put under the stop'); assert.match(bp[1], /^\+\d+PE$/); assert.ok(+bp[1].slice(1, -2) < 940);
  const ic = A.bookLegs('iron-condor', ch, setup, { lot: 500, now });
  assert.equal(ic.length, 4); assert.ok(ic[0].k > 1060 && ic[2].k < 940, 'short strikes outside one expected move');
  const st = A.strategyStats(A.bookLegs('bull-call', ch, setup, { lot: 500, now }), { spot, now, iv: 30 });
  assert.ok(st.maxLoss < 0 && st.maxProfit > 0 && !st.lossUnlimited);
  assert.deepEqual(A.bookLegs('bull-call', { ...ch, strikes: strikes.slice(10, 11) }, setup, { now }), [], 'too short a chain');
});

test('score and market fit', () => {
  assert.equal(A.marketFit(1, 1), 1); assert.equal(A.marketFit(1, 0), 0); assert.equal(A.marketFit(-1, 1), -1);
  assert.equal(A.marketFit(0, 0), 1); assert.equal(A.marketFit(0, -1), 0);
  assert.equal(A.bookScore({ strength: 1, market: 1, oi: 1, rr: 3, volKnown: true }), 100);
  assert.equal(A.bookScore({ strength: 0, market: -1, oi: -1, rr: NaN, volKnown: false }), 5);
});

test('backtest replay: next-open entry, stop before target in one bar, missed when chased, time exit', () => {
  const c = [];
  for (let i = 0; i < 30; i++) c.push(bar(i, 100, 101, 99, 100));
  const s = { dir: 1, entry: 100, stop: 98, target: 104, atr: 2 };
  const up = c.map((x) => [...x]); up[11] = bar(11, 100, 104.5, 99.5, 104);
  const t1 = simulateSwing(up, 10, s);
  assert.equal(t1.how, 'target'); assert.equal(t1.entry, 100); assert.ok(near(t1.R, (4 - 0.1) / 2));
  const both = c.map((x) => [...x]); both[12] = bar(12, 100, 105, 97, 101);
  assert.equal(simulateSwing(both, 10, s).how, 'stop', 'both touched in one bar: the stop counts');
  const gap = c.map((x) => [...x]); gap[11] = bar(11, 101.5, 102, 101, 101.8);
  assert.deepEqual(simulateSwing(gap, 10, s), { missed: true }, 'opened more than half an ATR from the signal');
  const t2 = simulateSwing(c, 5, s);
  assert.equal(t2.how, 'time'); assert.equal(t2.bars, 10); assert.ok(near(t2.R, -0.1 / 2));
  assert.equal(simulateSwing(c, 25, s), null, 'the data ends before the exit');
  const sum = summarizeR([t1, t2]);
  assert.equal(sum.trades, 2); assert.equal(sum.wins, 1); assert.ok(near(sum.perTrade, (t1.R + t2.R) / 2));
  // The squeeze test: a flat stock stays inside; one that runs away does not.
  const flat = []; for (let i = 0; i < 60; i++) flat.push(bar(i, 100, 100.5, 99.5, 100 + (i % 2 ? 0.3 : -0.3)));
  assert.equal(staysInside(flat, 30).inside, true);
  const run = flat.map((x) => [...x]); for (let i = 31; i < 60; i++) run[i][4] = 100 + (i - 30) * 2;
  assert.equal(staysInside(run, 30).inside, false);
});

test('backtest replay of the value area rule within the day', () => {
  const { prev, today } = valueDay(Array.from({ length: 57 }, (_, i) => 100.5 - i * 0.05));
  const daily = [bar(-1, 100, 101, 99, 100)];
  const [t] = runIntraday({ AAA: [...prev, ...today] }, daily, { fromKey: '2026-01-01', toKey: '2026-12-31' });
  assert.equal(t.id, 'value80'); assert.equal(t.dir, -1); assert.equal(t.how, 'target'); assert.ok(t.R > 0);
});

test('risk at the stop: the worst day of the holding period, never more than the full loss', () => {
  const now = Date.parse('2026-12-14T10:00:00+05:30'), T = A.yearsLeft('2027-01-26', now), spot = 1000, strikes = [];
  for (let k = 800; k <= 1200; k += 20) strikes.push(A.chainRow(k, { oi: 1000, ltp: +A.bsPrice(spot, k, T, 0.3, true).toFixed(2), iv: 30 }, { oi: 1000, ltp: +A.bsPrice(spot, k, T, 0.3, false).toFixed(2), iv: 30 }));
  const ch = { symbol: 'AAA', underlying: spot, expiry: '2027-01-26', lot: 500, strikes };
  const up = { id: 'pullback', dir: 1, entry: 1000, stop: 955, target: 1090 }, dn = { id: 'pullback', dir: -1, entry: 1000, stop: 1045, target: 910 };
  const risk = (id, s) => {
    const legs = A.bookLegs(id, ch, s, { lot: 500, now }), st = A.strategyStats(legs, { spot, now, iv: 30 });
    return { r: A.bookRisk(legs, s, { now, maxLoss: st.maxLoss }), full: -st.maxLoss, legs };
  };
  const call = risk('long-call', up);
  assert.ok(call.r > 0 && call.r < call.full, 'a bought call loses part of its premium at the stop');
  const late = -A.strategyPnl(call.legs, up.stop, now + 14 * DAY);
  assert.ok(near(call.r, Math.min(call.full, late), 1e-6), 'for a bought option the worst day is the last, after time decay');
  const bc = risk('bear-call', dn);
  const early = -A.strategyPnl(bc.legs, dn.stop, now);
  assert.ok(bc.r > 0 && near(bc.r, early, 1e-6), 'for a sold spread the worst day is the first, before it earns time decay');
  assert.ok(bc.r < bc.full, 'its short strike sits beyond the stop, so the stop comes before the full loss');
  const day = A.bookRisk(call.legs, { ...up, id: 'value80' }, { now, maxLoss: -call.full });
  assert.ok(near(day, -A.strategyPnl(call.legs, up.stop, now), 1e-6), 'the 80% rule is closed the same day');
  const sq = risk('long-straddle', { id: 'range', dir: 0, entry: 1000 });
  assert.ok(sq.r > 0 && sq.r < sq.full, 'a straddle with no move loses time value over the holding period');
  assert.ok(Number.isNaN(A.bookRisk([], up)));
});
