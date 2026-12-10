// Options desk analytics: Greeks, implied volatility, strategies, gamma exposure, unusual activity, futures, journal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../public/js/analytics.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const NOW = Date.parse('2026-12-10T10:00:00+05:30');
const EXP = '2026-12-29';

// A chain priced off Black-Scholes at a flat 14% IV (or a smile), strikes every 50 around 26,000.
function chain({ spot = 26000, iv = (k) => 14, oi = () => [100000, 100000], chg = () => [0, 0], vol = () => [50000, 50000], expiry = EXP } = {}) {
  const T = A.yearsLeft(expiry, NOW), strikes = [];
  for (let k = 25000; k <= 27000; k += 50) {
    const v = iv(k) / 100, [co, po] = oi(k), [cc, pc] = chg(k), [cv, pv] = vol(k);
    strikes.push(A.chainRow(k, { oi: co, chg: cc, vol: cv, ltp: +A.bsPrice(spot, k, T, v, true).toFixed(2), ltpChg: 1, iv: iv(k), key: `NSE_FO|C${k}` },
      { oi: po, chg: pc, vol: pv, ltp: +A.bsPrice(spot, k, T, v, false).toFixed(2), ltpChg: -1, iv: iv(k), key: `NSE_FO|P${k}` }));
  }
  return { symbol: 'NIFTY', underlying: spot, expiry, strikes };
}

test('Black-Scholes Greeks agree with put-call parity and finite differences', () => {
  const S = 26000, K = 26200, T = 20 / 365, v = 0.14, h = 1;
  const c = A.bsGreeks(S, K, T, v, true), p = A.bsGreeks(S, K, T, v, false);
  near(c.price - p.price, S - K * Math.exp(-A.RATE * T), 1e-6, 'parity');
  near(c.delta, A.bsDelta(S, K, T, v, true), 1e-12, 'delta');
  near(c.gamma, (A.bsGreeks(S + h, K, T, v, true).delta - A.bsGreeks(S - h, K, T, v, true).delta) / (2 * h), 1e-8, 'gamma');
  near(c.vega, A.bsPrice(S, K, T, v + 0.005, true) - A.bsPrice(S, K, T, v - 0.005, true), 0.01, 'vega per point');
  near(c.theta, A.bsPrice(S, K, T - 1 / 365, v, true) - c.price, 0.2, 'theta per day');
  assert.ok(c.theta < 0 && p.theta < 0);
  const dead = A.bsGreeks(S, K, 0, v, false);
  assert.equal(dead.price, 200); assert.equal(dead.delta, -1); assert.equal(dead.gamma, 0);
});

test('implied volatility inverts the price, and refuses prices below intrinsic value', () => {
  for (const [K, call] of [[25000, true], [26000, false], [27500, true], [24000, false]]) {
    const px = A.bsPrice(26000, K, 15 / 365, 0.183, call);
    near(A.impliedVol(px, 26000, K, 15 / 365, call), 0.183, 1e-5, `K ${K}`);
  }
  assert.ok(Number.isNaN(A.impliedVol(900, 26000, 25000, 15 / 365, true)));
  assert.ok(Number.isNaN(A.impliedVol(0, 26000, 25000, 15 / 365, true)));
});

test('at-the-money stats, expected move and the IV smile', () => {
  const ch = chain({ spot: 26010, iv: (k) => 14 + Math.max(0, (26000 - k) / 100) * 0.6 });
  const a = A.atmStats(ch, NOW);
  assert.equal(a.k, 26000);
  near(a.iv, 14, 1e-9);
  near(a.straddle, a.ce + a.pe, 1e-9);
  near(A.expectedMove(26000, 14, 365), 3640, 1e-9);
  near(A.expectedMove(26000, 14, 36.5), 3640 * Math.sqrt(0.1), 1e-6);
  const sm = A.ivSmile(ch, NOW);
  assert.ok(sm.otm.every(([k, v]) => v > 0) && sm.otm.length === ch.strikes.length);
  assert.ok(sm.rr25 > 1, `puts carry more IV than calls (rr25 ${sm.rr25})`);
  assert.ok(sm.p25.k < 26010 && sm.c25.k > 26010);
  // Missing IV is implied from the last price.
  const r = { k: 26000, ceIV: null, ceLtp: A.bsPrice(26000, 26000, 0.05, 0.2, true) };
  near(A.sideIv(r, 'ce', 26000, 0.05), 20, 1e-3);
});

test('IV rank, percentile and historical volatility', () => {
  const r = A.ivRank([10, 12, 14, 16, 18, 20], 15);
  near(r.rank, 50, 1e-9); near(r.pct, 50, 1e-9); assert.equal(r.n, 6);
  assert.equal(A.ivRank([10], 12), null);
  assert.equal(A.ivRank([10, 12, 14], 22).rank, 100);
  // A series alternating ±1% has a daily SD of about 1%, so roughly 16% a year.
  const closes = [100]; for (let i = 0; i < 40; i++) closes.push(closes[i] * (i % 2 ? 0.99 : 1.01));
  near(A.histVol(closes, 20), 16, 0.5);
  assert.equal(A.hvSeries(closes, 20).length, 21);
});

test('bull call spread: capped profit and loss, one breakeven', () => {
  const ch = chain(), legs = [A.chainLeg(ch, 26000, 'CE', 1, { lot: 65, now: NOW }), A.chainLeg(ch, 26200, 'CE', -1, { lot: 65, now: NOW })];
  assert.equal(legs[0].key, 'NSE_FO|C26000');
  const debit = legs[0].price - legs[1].price, st = A.strategyStats(legs, { spot: 26000, now: NOW, iv: 14 });
  near(st.net, debit * 65, 1e-6); assert.ok(st.debit);
  near(st.maxLoss, -debit * 65, 1e-6); near(st.maxProfit, (200 - debit) * 65, 1e-6);
  assert.ok(!st.profitUnlimited && !st.lossUnlimited);
  assert.equal(st.breakevens.length, 1); near(st.breakevens[0], 26000 + debit, 0.01);
  near(st.rr, (200 - debit) / debit, 1e-6);
  assert.ok(st.pop > 25 && st.pop < 60, `pop ${st.pop}`);
  assert.ok(st.greeks.delta > 0 && st.greeks.delta < 65);
});

test('short straddle: unlimited loss, two breakevens, chance of profit matches the lognormal model', () => {
  const ch = chain(), legs = A.buildStrategy('short-straddle', ch, { lot: 65, now: NOW });
  assert.deepEqual(legs.map((l) => [l.side, l.type, l.k]), [[-1, 'CE', 26000], [-1, 'PE', 26000]]);
  const credit = legs[0].price + legs[1].price, st = A.strategyStats(legs, { spot: 26000, now: NOW, iv: 14 });
  assert.ok(st.lossUnlimited && !st.profitUnlimited && !st.debit);
  near(st.maxProfit, credit * 65, 1e-6);
  assert.equal(st.breakevens.length, 2);
  near(st.breakevens[0], 26000 - credit, 0.01); near(st.breakevens[1], 26000 + credit, 0.01);
  const T = A.yearsLeft(EXP, NOW), v = 0.14, z = (x) => (Math.log(x / 26000) - (A.RATE - v * v / 2) * T) / (v * Math.sqrt(T));
  near(st.pop, (A.ncdf(z(st.breakevens[1])) - A.ncdf(z(st.breakevens[0]))) * 100, 0.01);
  assert.ok(st.greeks.theta > 0 && st.greeks.vega < 0 && st.greeks.gamma < 0);
});

test('long call has unlimited profit; futures legs price off spot', () => {
  const ch = chain(), st = A.strategyStats([A.chainLeg(ch, 26000, 'CE', 1, { lot: 65, now: NOW })], { spot: 26000, now: NOW });
  assert.ok(st.profitUnlimited && !st.lossUnlimited);
  const f = A.chainLeg(ch, null, 'FUT', 1, { lot: 65, now: NOW });
  assert.ok(f.price > 26000 && f.price < 26200);
  near(A.strategyPnl([f], 26100, A.expiryTime(EXP)), (26100 - f.price) * 65, 1e-6);
  near(A.strategyGreeks([f], 26000, NOW).delta, 65, 1e-9);
});

test('ready-made strategies put wings at symmetric strikes', () => {
  const ch = chain(), ic = A.buildStrategy('iron-condor', ch, { lot: 65, now: NOW });
  assert.equal(ic.length, 4);
  const [sc, lc, sp, lp] = ic;
  assert.ok(sc.k > 26000 && lc.k > sc.k && sp.k < 26000 && lp.k < sp.k);
  assert.equal(sc.k - 26000, 26000 - sp.k); assert.equal(lc.k - sc.k, sp.k - lp.k);
  const st = A.strategyStats(ic, { spot: 26000, now: NOW, iv: 14 });
  assert.ok(!st.lossUnlimited && !st.profitUnlimited && st.breakevens.length === 2 && st.maxProfit > 0 && st.maxLoss < 0);
  for (const s of A.STRATEGIES) assert.equal(A.buildStrategy(s.id, ch, { now: NOW }).length, s.legs.length, s.id);
  // P&L curve: at expiry equals intrinsic payoff; before it, time value lifts a long option.
  const cv = A.payoffCurve([ic[1]], { lo: 25000, hi: 27000, n: 4, t: NOW });
  assert.deepEqual(cv.xs, [25000, 25500, 26000, 26500, 27000]);
  assert.ok(cv.atT[2] > cv.atExp[2]);
});

test('position size: the smaller of the risk and margin limits', () => {
  assert.deepEqual(A.sizeLots({ capital: 500000, riskPct: 2, lossPerLot: 3000, marginPerLot: 120000 }), { budget: 10000, byRisk: 3, byMargin: 4, lots: 3, limit: 'risk' });
  assert.equal(A.sizeLots({ capital: 200000, riskPct: 5, lossPerLot: 1000, marginPerLot: 90000 }).limit, 'margin');
  assert.equal(A.sizeLots({ capital: 200000, riskPct: 5, lossPerLot: 0, marginPerLot: 0 }).lots, 0);
});

test('gamma exposure flips between heavy put OI below and heavy call OI above', () => {
  const ch = chain({ oi: (k) => (k > 26000 ? [400000, 20000] : k < 26000 ? [20000, 400000] : [100000, 100000]) });
  const g = A.gammaExposure(ch, { now: NOW });
  assert.ok(g.flip > 25600 && g.flip < 26400, `flip ${g.flip}`);
  assert.ok(g.callWall > 26000 && g.putWall < 26000);
  assert.ok(g.rows.every((r) => r.call >= 0 && r.put <= 0));
});

test('unusual options activity flags a fresh OI jump with heavy volume', () => {
  const ch = chain({ oi: (k) => (k === 26300 ? [300000, 100000] : [100000, 100000]), chg: (k) => (k === 26300 ? [200000, 0] : [2000, 2000]), vol: (k) => (k === 26300 ? [900000, 50000] : [50000, 50000]) });
  const u = A.unusualOptions(ch, { sym: 'NIFTY' });
  assert.equal(u[0].k, 26300); assert.equal(u[0].side, 'CE');
  near(u[0].oiPct, 200, 1e-9); near(u[0].volX, 18, 1e-9);
  assert.equal(u[0].buildup, 'Long build-up');
  assert.ok(u.every((x) => x.k === 26300), 'nothing else stands out');
  assert.equal(A.unusualOptions(ch, { rules: { ...A.UOA_RULES, minTurnover: 1e12 } }).length, 0);
});

test('futures carry, rollover and participant positions', () => {
  const c = A.carry(26150, 26000, 20);
  near(c.basis, 150, 1e-9); near(c.annual, (150 / 26000) * 100 * 365 / 20, 1e-9);
  near(A.rolloverPct(300, 600, 100), 70, 1e-9);
  assert.ok(Number.isNaN(A.rolloverPct(0, 0)));
  const v = A.participantView({ rows: { FII: { futIdxLong: 30000, futIdxShort: 90000, ceIdxLong: 5, ceIdxShort: 2, peIdxLong: 1, peIdxShort: 4 } } });
  near(v.FII.longPct, 25, 1e-9); assert.equal(v.FII.net, -60000); assert.equal(v.FII.callNet, 3); assert.equal(v.FII.putNet, -3);
});

test('journal statistics: win rate, profit factor, drawdown and groupings', () => {
  const t = [
    { date: '2026-12-07', time: '09:40', setup: 'Breakout', side: 'long', qty: 65, entry: 100, exit: 120, fees: 50 }, // +1250
    { date: '2026-12-08', time: '10:15', setup: 'Breakout', side: 'long', qty: 65, entry: 100, exit: 90 },          // −650
    { date: '2026-12-09', time: '13:05', setup: 'Straddle sell', side: 'short', qty: 130, entry: 200, exit: 150 },   // +6500
    { date: '2026-12-09', time: '14:00', setup: '', pnl: -1000 },
    { date: '2026-12-10', setup: 'X', side: 'long' },                                                                // incomplete: left out
  ];
  near(A.tradePnl(t[0]), 1250, 1e-9); near(A.tradePnl(t[2]), 6500, 1e-9);
  const s = A.journalStats(t);
  assert.equal(s.n, 4); assert.equal(s.wins, 2); near(s.winRate, 50, 1e-9);
  near(s.net, 6100, 1e-9); near(s.profitFactor, 7750 / 1650, 1e-9); near(s.maxDrawdown, 1000, 1e-9);
  assert.deepEqual(s.bySetup.map((g) => [g.key, g.n]), [['Breakout', 2], ['Straddle sell', 1], ['No setup', 1]]);
  assert.deepEqual(s.byDay.map((g) => g.key), ['Mon', 'Tue', 'Wed']);
  assert.deepEqual(s.byHour.map((g) => g.key), ['09:00', '10:00', '13:00', '14:00']);
  assert.equal(s.curve[s.curve.length - 1][1], 6100);
});

test('short rupee labels keep the zeros of whole crores', async () => {
  const { short } = await import('../public/js/charts.js');
  const cases = [[2e9, '₹200Cr'], [1.5e9, '₹150Cr'], [1e9, '₹100Cr'], [5e8, '₹50Cr'], [1.5e7, '₹1.5Cr'], [1e7, '₹1Cr'], [5e6, '₹50L'], [1e6, '₹10L'], [1.25e5, '₹1.25L'], [2e4, '₹20K'], [1500, '₹1.5K'], [0, '₹0'], [-2.5e9, '−₹250Cr']];
  for (const [v, want] of cases) assert.equal(short(v), want, String(v));
  assert.equal(short(3e7, false), '3Cr');
});
