// Backtest of the Index picks rules on past 5-minute index candles.
// Past option chains (strike-wise premiums, OI, IV) are not freely available, so three parts of the live screen are
// approximated: the strike is the at-the-money one; its premium is a Black-Scholes price at India VIX, scaled for
// each index by its realised volatility against Nifty's; and the sentiment score leaves out the put-call ratio vote.
// The rest is the live code: the sentiment signals and member breadth, the ±20 threshold, skipping an expiry-day
// contract, and the stop and target rules.
import * as A from '../public/js/analytics.js';

// NSE index options expire on Tuesdays (Nifty weekly, Bank Nifty and Fin Nifty on the month's last Tuesday);
// Sensex weekly on Thursdays. A holiday moves an expiry to the trading day before.
export const EXPIRY_RULES = {
  NIFTY: { dow: 2, weekly: true }, BANKNIFTY: { dow: 2, weekly: false }, FINNIFTY: { dow: 2, weekly: false }, SENSEX: { dow: 4, weekly: true },
};
// The rules as the live screen applies them, plus the backtest's trading hours and costs (see simulate).
// The first version of the rules, before tuning; the live ones are PICK_RULES in public/js/analytics.js.
export const ORIGINAL_RULES = {
  minScore: 20, confirm: 1, agree: [], targetR: 2, lock: null, rollDays: 0, entryFrom: 9 * 60 + 20, entryTo: 14 * 60 + 45, exitAt: 15 * 60 + 15,
};
export const DEFAULTS = { ...ORIGINAL_RULES, cost: 0.0075 };
const DAY = 86400000, BAR = 300000, key = A.istDateKey, minute = (t) => A.istParts(t).min;
const dkey = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const prevKey = (k) => new Date(Date.parse(k + 'T00:00:00Z') - DAY).toISOString().slice(0, 10);

// Expiry dates (IST date keys) from the month of `fromKey`. `tradingDays` are the sessions seen in the data:
// an expiry inside their span that is not one of them was a holiday.
export function expiryDates(rule, fromKey, tradingDays, months = 3) {
  const days = [...tradingDays].sort(), open = new Set(days), first = days[0], last = days[days.length - 1];
  const [y0, m0] = fromKey.split('-').map(Number), out = [];
  for (let k = 0; k < months; k++) {
    const y = y0 + Math.floor((m0 - 1 + k) / 12), m = ((m0 - 1 + k) % 12) + 1, n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const hits = [];
    for (let d = 1; d <= n; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === rule.dow) hits.push(dkey(y, m, d));
    for (let e of rule.weekly ? hits : hits.slice(-1)) {
      while (e >= first && e <= last && !open.has(e)) e = prevKey(e);
      if (e >= fromKey) out.push(e);
    }
  }
  return [...new Set(out)].sort();
}

// Realised volatility of 5-minute log returns (overnight gaps left out) over the `n` sessions before `dayKey`.
export function realisedVol(c, dayKey, n = 5) {
  const days = new Set([...new Set(c.map((x) => key(x[0])))].filter((d) => d < dayKey).slice(-n));
  let s = 0, k = 0, prev = null;
  for (const x of c) {
    const d = key(x[0]);
    if (!days.has(d)) { prev = null; continue; }
    if (prev && key(prev[0]) === d) { const r = Math.log(x[4] / prev[4]); s += r * r; k++; }
    prev = x;
  }
  return k ? Math.sqrt(s / k) : NaN;
}

// Last close at or before time t in a candle series.
export function seriesAt(c) {
  return (t) => {
    let lo = 0, hi = c.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (c[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans < 0 ? NaN : c[ans][4];
  };
}

// Members up and down against their previous close at each bar. Stateful: call it with bar times in order.
export function breadthTracker(members) {
  const list = Object.values(members).filter((c) => c && c.length).map((c) => {
    const at = new Map(c.map((x) => [x[0], x[4]])), prev = new Map();
    let day = null, last = NaN;
    for (const x of c) { const d = key(x[0]); if (d !== day) { if (day) prev.set(d, last); day = d; } last = x[4]; }
    return { at, prev, cur: NaN, day: null };
  });
  return (t) => {
    const d = key(t);
    let up = 0, down = 0;
    for (const s of list) {
      if (s.day !== d) { s.day = d; s.cur = NaN; }
      const v = s.at.get(t);
      if (v !== undefined) s.cur = v;
      const p = s.prev.get(d);
      if (!(p > 0) || !Number.isFinite(s.cur)) continue;
      if (s.cur > p) up++; else if (s.cur < p) down++;
    }
    return { up, down };
  };
}

// The sentiment score at the close of every bar from `fromKey` on, computed as the live screen does: on the prior
// session plus today so far, with member breadth. iv is the option volatility (a fraction) to price with.
export function barSignals({ candles, fromKey, toKey = '9999', ivAt, breadthAt = null }) {
  const days = [];
  for (const x of candles) {
    if (minute(x[0]) >= 15 * 60 + 30) continue; // Yahoo sometimes adds a 15:30 closing tick
    const d = key(x[0]);
    if (!days.length || days[days.length - 1].d !== d) days.push({ d, bars: [] });
    days[days.length - 1].bars.push(x);
  }
  const out = [];
  for (let di = 1; di < days.length; di++) {
    const { d, bars } = days[di];
    if (d < fromKey || d > toKey) { if (breadthAt) for (const x of bars) breadthAt(x[0]); continue; }
    const prev = days[di - 1].bars;
    for (let i = 0; i < bars.length; i++) {
      const x = bars[i], slice = prev.concat(bars.slice(0, i + 1)), br = breadthAt ? breadthAt(x[0]) : null;
      const s = A.sentiment(slice, { breadth: br && br.up + br.down ? br : null });
      out.push({ d, x, end: x[0] + BAR, slice, score: s.score, votes: Object.fromEntries(s.factors.map((f) => [f.key, f.vote])), iv: ivAt(x[0], d) });
    }
  }
  return out;
}

// Trades for one index under a policy:
//   'fresh' - take a pick when it appears (the bar before had no pick in that direction);
//   'every' - take one whenever the index has a pick and no trade is open on it;
//   'first' - only the first pick of the day.
// A pick needs the sentiment score beyond ±minScore for `confirm` bars in a row, and every factor named in `agree`
// (vwap, ema, rsi, macd, ribbon, open, breadth) voting the same way. One trade per index at a time, entries between
// entryFrom and entryTo (bar close, IST minutes), all closed by exitAt. The stop is 1 risk and the target targetR
// risks away on the index (see pickLevels). lock {at, to}: once the index has moved `at` risks in favour, the stop
// moves to `to` risks in profit from the next bar. rollDays: see tradeExpiry.
// A trade exits at the option stop or target, or when the index reaches its stop or target, whichever comes first;
// when a bar reaches both, the stop is assumed to come first. cost is charged on each side (fees and slippage).
export function simulate(signals, { id, step, expiries, policy = 'fresh', ...o }) {
  const P = { ...DEFAULTS, ...o };
  const trades = [];
  let open = null, prevOk = 0, day = null, took = false, last = null, scores = [];
  for (const s of signals) {
    if (s.d !== day) {
      if (open && last) closeTrade(trades, open, last.end, priceAt(open, last.end, last.iv, last.x[4]), 'time', P.cost); // the day's data ended early
      day = s.d; prevOk = 0; scores = []; took = false; open = null;
    }
    last = s;
    const m = minute(s.end);
    if (open) {
      const ex = exitCheck(open, s.x, s.end, s.iv, P);
      if (ex) { closeTrade(trades, open, s.end, ex[1], ex[0], P.cost); open = null; }
    }
    const ok = A.pickDirection(s.score, scores, s.votes, P).dir; // the screen's own rule; scores: earlier bars today, newest first
    scores.unshift(s.score);
    const fresh = policy === 'every' || (policy === 'fresh' && ok !== prevOk) || (policy === 'first' && !took);
    if (!open && ok && fresh && m >= P.entryFrom && m <= P.entryTo) {
      open = openTrade({ id, day, score: s.score }, s.slice, ok, s.x[4], step, expiries, s.end, s.iv, P);
      if (open) took = true;
    }
    prevOk = ok;
  }
  if (open && last) closeTrade(trades, open, last.end, priceAt(open, last.end, last.iv, last.x[4]), 'time', P.cost);
  return trades;
}
// The option's model price at time t, if the underlying were at S.
function priceAt(tr, t, iv, S) { return A.bsPrice(S, tr.k, A.yearsTo(tr.expiry, t), iv, tr.dir > 0); }
// A trade bought at the at-the-money strike at the close of a bar ending at t, with the screen's stop and target, or
// null when there is no expiry to trade.
function openTrade(base, slice, dir, spot, step, expiries, t, iv, P) {
  const call = dir > 0, k = Math.round(spot / step) * step, expiry = A.tradeExpiry(expiries, t, P.rollDays);
  if (!expiry) return null;
  const T = A.yearsTo(expiry, t), ltp = A.roundTick(A.bsPrice(spot, k, T, iv, call));
  const delta = Math.abs(A.bsDelta(spot, k, T, iv, call)), lv = A.pickLevels(slice, dir, spot, P.targetR);
  return { ...base, entryT: t, dir, side: call ? 'CE' : 'PE', k, expiry, spot, iv, ltp, delta, ...lv, ...A.premiumLevels(ltp, delta, lv.risk, P.targetR) };
}
// One bar x (ending at t) of an open trade: [how, exit price] when it stops out, hits the target or runs out of
// time, else null, in which case the stop moves up once the lock level is reached (from the next bar).
function exitCheck(tr, x, t, iv, P) {
  const dir = tr.dir, adv = dir > 0 ? x[3] : x[2], fav = dir > 0 ? x[2] : x[3], px = (S) => priceAt(tr, t, iv, S);
  const stop = Math.max(tr.sl, px(tr.idxStop)), target = Math.min(tr.target, px(tr.idxTarget)), atOpen = px(x[1]);
  const how = atOpen <= stop ? ['stop', atOpen] : atOpen >= target ? ['target', atOpen] : px(adv) <= stop ? ['stop', stop]
    : px(fav) >= target ? ['target', target] : minute(t) >= P.exitAt ? ['time', px(x[4])] : null;
  if (how) return [tr.locked && how[0] === 'stop' ? 'lock' : how[0], how[1]];
  if (P.lock && !tr.locked && dir * (fav - tr.spot) >= P.lock.at * tr.risk) { tr.idxStop = tr.spot + dir * P.lock.to * tr.risk; tr.locked = true; }
  return null;
}
function closeTrade(trades, tr, t, px, how, cost) {
  const net = px * (1 - cost) - tr.ltp * (1 + cost);
  trades.push({ ...tr, exitT: t, exitPx: px, how, pnl: px - tr.ltp, pct: (px / tr.ltp - 1) * 100, netPct: (net / tr.ltp) * 100, win: px > tr.ltp, netWin: net > 0 });
}

// Everything simulate needs, for each index with an expiry rule, from raw 5-minute candles:
// data = { idx: {id: candles}, vix: candles, members: {symbol: candles} }; tests the sessions fromKey..toKey.
export function prepare(universe, data, fromKey, toKey = '9999') {
  const indices = universe.indices.filter((x) => !x.tickerOnly && EXPIRY_RULES[x.id] && data.idx[x.id] && data.idx[x.id].length);
  const nifty = data.idx.NIFTY || data.idx[indices[0].id];
  const tradingDays = new Set(nifty.map((x) => key(x[0])));
  const tested = [...tradingDays].filter((d) => d >= fromKey && d <= toKey).sort();
  const vixAt = seriesAt(data.vix), first = [...tradingDays].sort()[0];
  return {
    tested,
    indices: indices.map((ix) => {
      const c = data.idx[ix.id], ratio = {};
      for (const d of tested) { const r = realisedVol(c, d) / realisedVol(nifty, d); ratio[d] = Number.isFinite(r) ? Math.min(2, Math.max(0.6, r)) : 1; }
      const sector = universe.sectors.find((x) => x.name === ix.breadth);
      const mem = sector ? Object.fromEntries(sector.stocks.filter((x) => data.members[x]).map((x) => [x, data.members[x]])) : {};
      const breadthAt = Object.keys(mem).length ? breadthTracker(mem) : null;
      return {
        id: ix.id, name: ix.name, step: ix.step, expiries: expiryDates(EXPIRY_RULES[ix.id], first, tradingDays, 6),
        ivRatio: tested.reduce((a, d) => a + ratio[d], 0) / (tested.length || 1),
        signals: barSignals({ candles: c, fromKey, toKey, breadthAt, ivAt: (t, d) => (vixAt(t) / 100) * (ratio[d] || 1) }),
      };
    }),
  };
}
// Trades for every prepared index under one set of rules.
export const runAll = (prep, rules = {}) => prep.indices.flatMap((ix) => simulate(ix.signals, { id: ix.id, step: ix.step, expiries: ix.expiries, ...rules }));

export function summarize(trades) {
  const n = trades.length, sum = (l, f) => l.reduce((a, t) => a + f(t), 0);
  const wins = trades.filter((t) => t.win), netWins = trades.filter((t) => t.netWin), losses = trades.filter((t) => !t.netWin);
  const gain = sum(netWins, (t) => t.netPct), loss = -sum(losses, (t) => t.netPct);
  return {
    trades: n, wins: wins.length, winRate: n ? (wins.length / n) * 100 : NaN, netWins: netWins.length, netWinRate: n ? (netWins.length / n) * 100 : NaN,
    avgWin: netWins.length ? gain / netWins.length : NaN, avgLoss: losses.length ? -loss / losses.length : NaN,
    perTrade: n ? sum(trades, (t) => t.netPct) / n : NaN, profitFactor: loss > 0 ? gain / loss : gain > 0 ? Infinity : NaN,
    target: trades.filter((t) => t.how === 'target').length, stop: trades.filter((t) => t.how === 'stop').length, time: trades.filter((t) => t.how === 'time').length,
    lock: trades.filter((t) => t.how === 'lock').length,
  };
}

// ---------- stock option picks ----------
// The Stock picks screen replayed at each 5-minute close, with the live code wherever the data allows: every F&O
// stock gets the screen's snapshot (move from the previous close, place in the day's range, volume against its 20-day
// average for the time of day, side of the 20-day EMA) and the sector averages; stockShortlist keeps the top ten; each
// of those gets the sentiment on its own 5-minute candles (prior session plus today) with its home sector's breadth,
// and the pick rules. A pick is taken when it appears, one trade per stock at a time.
// Approximated, as past option chains are not freely available: the strike is the at-the-money one on NSE's usual
// spacing for the price; the premium is a Black-Scholes price at India VIX times the stock's 20-day volatility against
// Nifty's, from daily closes, kept within 1-3x (a stand-in for its own IV: five-minute returns would overstate it for
// low-priced stocks, whose ticks are a large share of the price); the screen ranks the shortlisted stocks by
// their option chains (liquidity, OI build-up), here by the strength of the sentiment, and keeps the top six; and the
// put-call ratio vote is left out.
// Each trade is also marked `star` when it passes the Star pick checks at entry (starChecks: Nifty 50's sentiment on its
// own 5-minute candles with its members' breadth, that breadth, the stock's sector average, its relative volume and the
// time). The Star pick's live-only checks (futures and option OI, order book, news) cannot be replayed.
export const STOCK_EXPIRY = { dow: 2, weekly: false }; // stock options expire on the month's last Tuesday
export const STOCK_COST = 0.015; // each side: stock option spreads are wider than index ones
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
// 20-day volatility (%) of daily closes before day d; daily bars from 5-minute ones (last close of each session).
const hvBefore = (daily, d) => A.histVol(daily.filter((x) => key(x[0]) < d).map((x) => x[4]), 20);
const dailyFrom = (c) => [...sessionBars(c).values()].map((b) => [b[0][0], b[0][1], 0, 0, b[b.length - 1][4], 0]);
const sessionBars = (c) => {
  const days = new Map();
  for (const x of c || []) {
    if (minute(x[0]) >= 15 * 60 + 30) continue;
    const d = key(x[0]);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(x);
  }
  return days;
};

// data = { nifty: 5-minute candles, niftyDaily: daily candles, vix: 5-minute candles, intra: {sym: 5-minute candles},
// daily: {sym: daily candles} }. Without niftyDaily, Nifty's daily closes come from its 5-minute candles.
export function prepareStocks(universe, data, fromKey, toKey = '9999') {
  const nifty = data.nifty, clock = sessionBars(nifty), days = [...clock.keys()].sort();
  const tested = days.filter((d) => d > days[0] && d >= fromKey && d <= toKey);
  const fnoSec = universe.sectors.find((s) => s.fno) || { stocks: [] };
  const stocks = {};
  for (const [sym, c] of Object.entries(data.intra || {})) {
    if (!c || !c.length) continue;
    stocks[sym] = { intra: c, days: sessionBars(c), daily: (data.daily && data.daily[sym]) || [] };
  }
  return {
    tested, days, clock, stocks,
    fno: fnoSec.stocks.filter((s) => stocks[s]),
    sectors: universe.sectors.map((s) => ({ name: s.name, syms: s.stocks.filter((x) => stocks[x]) })),
    primary: A.homeSectors(universe.sectors),
    expiries: expiryDates(STOCK_EXPIRY, days[0], new Set(days), 6),
    vixAt: seriesAt(data.vix), niftyHV: Object.fromEntries(tested.map((d) => [d, hvBefore(data.niftyDaily || dailyFrom(nifty), d)])),
  };
}

// Trades from replaying the Stock picks screen over the prepared sessions. rules: the pick rules (PICK_RULES and
// backtest flags), cost each side, and stock: overrides for STOCK_RULES (shortlist, minMove, max).
export function runStocks(prep, rules = {}) {
  const P = { ...DEFAULTS, cost: STOCK_COST, ...rules }, SR = { ...A.STOCK_RULES, ...(rules.stock || {}) };
  const trades = [];
  for (const d of prep.tested) {
    const pd = prep.days[prep.days.indexOf(d) - 1], st = {};
    for (const [sym, s] of Object.entries(prep.stocks)) {
      const bars = s.days.get(d), hist = s.daily.filter((x) => key(x[0]) < d).slice(-60);
      if (!bars || !bars.length || hist.length < 21) continue;
      const r = A.histVol(hist.map((x) => x[4]), 20) / prep.niftyHV[d];
      st[sym] = { bars, prev: s.days.get(pd) || [], hist, i: -1, today: null, ratio: Number.isFinite(r) ? clamp(r, 1, 3) : 1.8 };
    }
    const ivOf = (sym, t) => (prep.vixAt(t) / 100) * st[sym].ratio;
    const open = {};
    let prevOk = {};
    const nBars = prep.clock.get(d), nPrev = prep.clock.get(pd) || [];
    for (const [bi, bar] of nBars.entries()) {
      const bt = bar[0], t = bt + BAR, m = minute(t), snaps = {}, daily = {};
      for (const [sym, x] of Object.entries(st)) {
        while (x.i + 1 < x.bars.length && x.bars[x.i + 1][0] <= bt) {
          const b = x.bars[++x.i], y = x.today;
          x.today = y ? [y[0], y[1], Math.max(y[2], b[2]), Math.min(y[3], b[3]), b[4], y[5] + b[5]] : [b[0], b[1], b[2], b[3], b[4], b[5]];
        }
        if (!x.today) continue;
        daily[sym] = x.hist.concat([x.today]);
        const sn = A.snapshot(sym, daily[sym], t);
        if (sn) snaps[sym] = sn;
      }
      // exits first, on each open trade's own bar
      for (const [sym, tr] of Object.entries(open)) {
        const x = st[sym], b = x.bars[x.i];
        let ex = b && b[0] === bt ? exitCheck(tr, b, t, ivOf(sym, t), P) : null;
        if (!ex && m >= P.exitAt) ex = ['time', priceAt(tr, t, ivOf(sym, t), x.today[4])];
        if (ex) { closeTrade(trades, tr, t, ex[1], ex[0], P.cost); delete open[sym]; }
      }
      if (m > P.entryTo) { prevOk = {}; continue; }
      const sums = Object.fromEntries(prep.sectors.map((s) => [s.name, A.sectorSummary(s.name, s.syms, snaps)]));
      const sectorAvg = Object.fromEntries(Object.values(sums).map((x) => [x.name, x.avg]));
      const short = A.stockShortlist(daily, snaps, { fno: prep.fno, sectorOf: prep.primary, sectorAvg, n: SR.shortlist, minMove: SR.minMove });
      const cands = [];
      for (const q of short) {
        const x = st[q.sym], slice = x.prev.concat(x.bars.slice(0, x.i + 1)), sec = sums[prep.primary[q.sym]];
        if (slice.length < 30) continue;
        const opts = { breadth: sec ? { up: sec.up, down: sec.down } : null };
        const se = A.sentiment(slice, opts);
        const prevScores = Array.from({ length: Math.max(0, P.confirm - 1) }, (_, j) => A.sentiment(slice.slice(0, -(j + 1)), opts).score);
        const votes = Object.fromEntries(se.factors.map((f) => [f.key, f.vote]));
        const dir = A.pickDirection(se.score, prevScores, votes, P).dir;
        if (dir) cands.push({ sym: q.sym, dir, score: se.score, rank: q.score, slice });
      }
      cands.sort((a, b) => Math.abs(b.score) - Math.abs(a.score) || b.rank - a.rank);
      const ok = {};
      let market = null; // Nifty 50 at this bar, worked out once a new trade needs it
      const marketNow = () => {
        if (market) return market;
        const n50 = sums['Nifty 50'], br = n50 && n50.up + n50.down ? { up: n50.up, down: n50.down } : null;
        market = { score: A.sentiment(nPrev.concat(nBars.slice(0, bi + 1)), { breadth: br }).score, breadth: br ? (br.up - br.down) / (br.up + br.down) : NaN };
        return market;
      };
      for (const c of cands.slice(0, SR.max)) {
        ok[c.sym] = c.dir;
        if (prevOk[c.sym] === c.dir || open[c.sym] || m < P.entryFrom) continue; // not a new pick, or already in it
        const spot = st[c.sym].today[4], iv = ivOf(c.sym, t), mk = marketNow();
        const star = A.starChecks({ dir: c.dir, niftyScore: mk.score, niftyBreadth: mk.breadth, sectorAvg: sectorAvg[prep.primary[c.sym]], rvol: snaps[c.sym] ? snaps[c.sym].rvol : NaN, minute: m }, P.star || A.STAR_RULES);
        const tr = openTrade({ id: c.sym, day: d, score: c.score, sector: prep.primary[c.sym], star: star.pass, starPassed: star.passed }, c.slice, c.dir, spot, A.stockStrikeStep(spot), prep.expiries, t, iv, P);
        if (tr) open[c.sym] = tr;
      }
      prevOk = ok;
    }
    for (const [sym, tr] of Object.entries(open)) { // the day's data ended early
      const x = st[sym], t = x.bars[x.i][0] + BAR;
      closeTrade(trades, tr, t, priceAt(tr, t, ivOf(sym, t), x.today[4]), 'time', P.cost);
    }
  }
  return trades;
}
