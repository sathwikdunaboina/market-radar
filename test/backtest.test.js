import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPIRY_RULES, expiryDates, realisedVol, seriesAt, breadthTracker, barSignals, simulate, summarize } from '../lib/backtest.js';
import { istDateKey, istParts } from '../public/js/analytics.js';

const BAR = 300000, open = (y, m, d) => Date.UTC(y, m - 1, d, 3, 45); // 09:15 IST
// 75 five-minute bars for one session: f(i) gives the close.
const session = (t0, f, wig = 3) => Array.from({ length: 75 }, (_, i) => { const c = f(i), o = i ? f(i - 1) : c; return [t0 + i * BAR, o, Math.max(o, c) + wig, Math.min(o, c) - wig, c, 0]; });
// Weekdays of November and December 2026 except the 10 and 24 November holidays.
const nov = new Set();
for (let d = Date.UTC(2026, 10, 2); d <= Date.UTC(2026, 11, 7); d += 86400000) { const k = new Date(d).toISOString().slice(0, 10), w = new Date(d).getUTCDay(); if (w && w < 6 && k !== '2026-11-10' && k !== '2026-11-24') nov.add(k); }

test('expiry dates: weekly and monthly, a holiday moves the expiry a day earlier', () => {
  const n = expiryDates(EXPIRY_RULES.NIFTY, '2026-11-01', nov, 2);
  assert.deepEqual(n.slice(0, 6), ['2026-11-03', '2026-11-09', '2026-11-17', '2026-11-23', '2026-12-01', '2026-12-08']);
  assert.deepEqual(expiryDates(EXPIRY_RULES.BANKNIFTY, '2026-11-01', nov, 2), ['2026-11-23', '2026-12-29']); // 24 Nov holiday; 29 Dec after the data
  assert.deepEqual(expiryDates(EXPIRY_RULES.SENSEX, '2026-11-01', nov, 1), ['2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26']);
});

test('series lookup, realised volatility and member breadth', () => {
  const c = [...session(open(2026, 12, 3), (i) => 100 + (i % 2)), ...session(open(2026, 12, 4), (i) => 100 + 2 * (i % 2))];
  const at = seriesAt(c);
  assert.ok(Number.isNaN(at(c[0][0] - 1)));
  assert.equal(at(c[3][0] + 60000), c[3][4]);
  const v1 = realisedVol(c, '2026-12-04'), v2 = realisedVol(c, '2026-12-05');
  assert.ok(v1 > 0 && v2 > v1, 'the second, wider session raises the volatility');
  const up = session(open(2026, 12, 4), (i) => 101 + i), dn = session(open(2026, 12, 4), (i) => 99 - i / 10);
  const prior = session(open(2026, 12, 3), () => 100);
  const br = breadthTracker({ A: [...prior, ...up], B: [...prior, ...dn], C: [...prior, ...up] });
  for (const x of prior) br(x[0]);
  assert.deepEqual(br(up[5][0]), { up: 2, down: 1 });
});

test('a steady rise gives call trades that respect the rules', () => {
  const prev = session(open(2026, 12, 4), (i) => 26000 + Math.sin(i) * 5), day = session(open(2026, 12, 7), (i) => 26000 + i * 6 + Math.sin(i) * 4, 5);
  const sig = barSignals({ candles: [...prev, ...day], fromKey: '2026-12-07', ivAt: () => 0.14 });
  assert.equal(sig.length, 75);
  assert.ok(sig.filter((s) => s.score >= 20).length > 50, 'mostly bullish');
  for (const policy of ['fresh', 'every', 'first']) {
    const trades = simulate(sig, { id: 'NIFTY', step: 50, expiries: ['2026-12-07', '2026-12-15'], policy });
    assert.ok(trades.length >= 1, policy);
    if (policy === 'first') assert.equal(trades.length, 1);
    let lastExit = 0;
    for (const t of trades) {
      assert.equal(t.side, 'CE'); assert.equal(t.expiry, '2026-12-15', 'expiry-day contract skipped');
      assert.ok(t.entryT >= lastExit, 'one trade at a time'); lastExit = t.exitT;
      const m = istParts(t.entryT).min; assert.ok(m >= 9 * 60 + 20 && m <= 14 * 60 + 45);
      assert.ok(istParts(t.exitT).min <= 15 * 60 + 15);
      assert.ok(t.sl < t.ltp && t.ltp < t.target);
      assert.ok(['target', 'stop', 'time'].includes(t.how));
      if (t.how === 'target') assert.ok(t.win && t.pct > 0);
    }
    assert.ok(trades.some((t) => t.how === 'target'), `${policy}: a clean trend reaches the target`);
  }
});

test('when one bar reaches both the stop and the target, the stop counts', () => {
  const prev = session(open(2026, 12, 4), (i) => 26000 + Math.sin(i) * 5), day = session(open(2026, 12, 7), (i) => 26000 + i * 6, 5);
  const sig = barSignals({ candles: [...prev, ...day], fromKey: '2026-12-07', ivAt: () => 0.14 });
  const i = sig.findIndex((s) => s.score >= 20 && istParts(s.end).min >= 10 * 60);
  const wild = sig.map((s, j) => (j === i + 1 ? { ...s, x: [s.x[0], s.x[1], s.x[1] + 2000, s.x[1] - 2000, s.x[4], 0] } : s));
  const t = simulate(wild.slice(i), { id: 'NIFTY', step: 50, expiries: ['2026-12-15'], policy: 'first' })[0];
  assert.equal(t.how, 'stop');
  assert.equal(t.exitT, wild[i + 1].end);
  assert.ok(t.pnl < 0);
  assert.equal(istDateKey(t.entryT), '2026-12-07');
});

test('summary: win rates, averages and profit factor', () => {
  const t = (netPct, how) => ({ netPct, pct: netPct + 1, win: netPct + 1 > 0, netWin: netPct > 0, how });
  const s = summarize([t(30, 'target'), t(-10, 'stop'), t(-20, 'stop'), t(-0.5, 'time')]);
  assert.equal(s.trades, 4); assert.equal(s.wins, 2); assert.equal(s.winRate, 50); assert.equal(s.netWinRate, 25);
  assert.equal(s.avgWin, 30); assert.ok(Math.abs(s.avgLoss + 10.1667) < 1e-3);
  assert.ok(Math.abs(s.profitFactor - 30 / 30.5) < 1e-9);
  assert.equal(s.perTrade, -0.125);
  assert.deepEqual([s.target, s.stop, s.time], [1, 2, 1]);
});
