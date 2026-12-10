import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPIRY_RULES, STOCK_EXPIRY, expiryDates, realisedVol, seriesAt, breadthTracker, barSignals, simulate, summarize, prepareStocks, runStocks } from '../lib/backtest.js';
import { istDateKey, istParts, homeSectors, stockStrikeStep, PICK_RULES, STOCK_PICK_RULES, STAR_RULES } from '../public/js/analytics.js';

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

test('stock strike spacing and home sectors', () => {
  assert.equal(STOCK_PICK_RULES.entryTo, 11 * 60, 'stock picks stop new entries at 11:00');
  assert.deepEqual({ ...STOCK_PICK_RULES, entryTo: PICK_RULES.entryTo }, PICK_RULES, 'otherwise the index rules');
  assert.deepEqual([40, 90, 160, 335, 1340, 3528, 6200, 26000].map(stockStrikeStep), [1, 2, 5, 10, 20, 50, 100, 250]);
  const secs = [{ name: 'Nifty 50', stocks: ['A', 'B'] }, { name: 'F&O', fno: true, stocks: ['A', 'B', 'C'] }, { name: 'Metal', stocks: ['A'] }, { name: 'Bank', stocks: ['B'] }];
  assert.deepEqual(homeSectors(secs), { A: 'Metal', B: 'Bank', C: 'F&O' });
});

// Three steel stocks climbing together and one flat one, for the stock replay: a prior session, then the tested one.
function stockData() {
  const days = [], d0 = Date.UTC(2026, 9, 26, 3, 45);
  for (let t = d0; days.length < 32; t += 86400000) { const w = new Date(t).getUTCDay(); if (w && w < 6) days.push(t); }
  // daily bars up to the prior session, which closes at the base price as its 5-minute bars do
  const daily = (base, f) => days.slice(0, 31).map((t, i) => { const c = i === 30 ? base : base * (1 + 0.012 * Math.sin(i * 1.7) * f); return [t, c, c * 1.01, c * 0.99, c, 1e6]; });
  const [prevT, dayT] = days.slice(30);
  const intra = (base, slope) => [...session(prevT, (i) => base * (1 + Math.sin(i) * 0.0004), base * 0.0006), ...session(dayT, (i) => base * (1 + slope * i + Math.sin(i) * 0.0003), base * 0.0006)].map((x) => [...x.slice(0, 5), 60000]);
  const nifty = [...session(prevT, (i) => 26000 + Math.sin(i) * 5), ...session(dayT, (i) => 26000 + Math.sin(i) * 5)];
  return {
    universe: { indices: [{ id: 'NIFTY', name: 'Nifty 50', step: 50 }], sectors: [{ name: 'F&O', fno: true, stocks: ['STEELA', 'STEELB', 'STEELC', 'FLAT'] }, { name: 'Metal', stocks: ['STEELA', 'STEELB', 'STEELC'] }, { name: 'Other', stocks: ['FLAT'] }] },
    data: {
      kind: 'stocks', nifty, niftyDaily: daily(26000, 0.5), vix: nifty.map((x) => [x[0], 12, 12, 12, 12, 0]),
      intra: { STEELA: intra(160, 0.0006), STEELB: intra(950, 0.0005), STEELC: intra(2400, 0.0007), FLAT: intra(500, 0) },
      daily: { STEELA: daily(160, 1), STEELB: daily(950, 1), STEELC: daily(2400, 1), FLAT: daily(500, 1) },
    },
    day: istDateKey(dayT),
  };
}

test('stock replay: rising stocks give call picks within the entry window, a flat one none', () => {
  const { universe, data, day } = stockData();
  const prep = prepareStocks(universe, data, day);
  assert.deepEqual(prep.tested, [day]);
  assert.deepEqual(prep.fno, ['STEELA', 'STEELB', 'STEELC', 'FLAT']);
  assert.equal(prep.primary.STEELA, 'Metal');
  assert.deepEqual(prep.expiries.slice(0, 2), expiryDates(STOCK_EXPIRY, prep.days[0], new Set(prep.days), 6).slice(0, 2));
  const trades = runStocks(prep, STOCK_PICK_RULES);
  assert.ok(trades.length >= 3, `${trades.length} trades`);
  assert.deepEqual([...new Set(trades.map((t) => t.id))].sort(), ['STEELA', 'STEELB', 'STEELC']);
  const open = {};
  for (const t of [...trades].sort((a, b) => a.entryT - b.entryT)) {
    assert.equal(t.side, 'CE'); assert.equal(t.sector, 'Metal');
    assert.equal(t.k % stockStrikeStep(t.spot), 0); assert.ok(Math.abs(t.k - t.spot) <= stockStrikeStep(t.spot) / 2 + 1e-9, 'at the money');
    const m = istParts(t.entryT).min; assert.ok(m >= STOCK_PICK_RULES.entryFrom && m <= STOCK_PICK_RULES.entryTo && STOCK_PICK_RULES.entryTo === 11 * 60, 'entry window');
    assert.ok(istParts(t.exitT).min <= STOCK_PICK_RULES.exitAt && t.exitT > t.entryT);
    assert.ok(!(open[t.id] > t.entryT), 'one trade per stock at a time'); open[t.id] = t.exitT;
    assert.ok(t.iv >= 0.12 && t.iv <= 0.36 + 1e-9, 'IV within 1-3x VIX');
    assert.ok(Number.isFinite(t.netPct) && t.netPct < t.pct, 'costs charged');
  }
  // fewer picks shown at a time means no more trades
  assert.ok(runStocks(prep, { ...STOCK_PICK_RULES, stock: { max: 1 } }).length <= trades.length);
  // a later entry cut-off before the first pick leaves nothing
  assert.equal(runStocks(prep, { ...STOCK_PICK_RULES, entryTo: 9 * 60 + 40 }).length, 0);
});

test('stock replay: each trade is marked a star by the market checks at entry, without changing the trades', () => {
  const { universe, data, day } = stockData();
  // a Nifty 50 list for the breadth check: the three rising stocks and the flat one
  const u = { ...universe, sectors: [...universe.sectors, { name: 'Nifty 50', stocks: ['STEELA', 'STEELB', 'STEELC', 'FLAT'] }] };
  const prep = prepareStocks(u, data, day);
  assert.equal(prep.primary.STEELA, 'Metal', 'a broad list is not a home sector');
  const base = runStocks(prep, STOCK_PICK_RULES);
  assert.ok(base.length >= 3);
  for (const t of base) { assert.equal(typeof t.star, 'boolean'); assert.ok(t.starPassed >= 0 && t.starPassed <= 5); }
  const key = (l) => l.map((t) => `${t.id}:${t.entryT}:${t.exitT}`).join();
  const loose = runStocks(prep, { ...STOCK_PICK_RULES, star: { nifty: -100, breadth: 0.3, sector: -10, rvol: 0, entryTo: 15 * 60 } });
  assert.equal(key(loose), key(base), 'star rules only mark trades');
  assert.ok(loose.every((t) => t.star && t.starPassed === 5), 'all three rising stocks, so breadth passes');
  const strict = runStocks(prep, { ...STOCK_PICK_RULES, star: { nifty: -100, breadth: 1.01, sector: -10, rvol: 0, entryTo: 15 * 60 } });
  assert.ok(strict.every((t) => !t.star && t.starPassed === 4));
  // the real rules end stars at 10:30; a cut-off before the first entry leaves none
  assert.ok(runStocks(prep, { ...STOCK_PICK_RULES, star: { ...STAR_RULES, entryTo: 9 * 60 + 40 } }).every((t) => !t.star));
});
