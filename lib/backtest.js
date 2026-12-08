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
  const close = (tr, s, px, how) => {
    const net = px * (1 - P.cost) - tr.ltp * (1 + P.cost);
    trades.push({ ...tr, exitT: s.end, exitPx: px, how, pnl: px - tr.ltp, pct: (px / tr.ltp - 1) * 100, netPct: (net / tr.ltp) * 100, win: px > tr.ltp, netWin: net > 0 });
  };
  for (const s of signals) {
    if (s.d !== day) {
      if (open && last) close(open, last, priceAt(open, last, last.x[4]), 'time'); // the day's data ended early
      day = s.d; prevOk = 0; scores = []; took = false; open = null;
    }
    last = s;
    const m = minute(s.end);
    if (open) {
      const x = s.x, dir = open.dir, adv = dir > 0 ? x[3] : x[2], fav = dir > 0 ? x[2] : x[3], px = (S) => priceAt(open, s, S);
      const stop = Math.max(open.sl, px(open.idxStop)), target = Math.min(open.target, px(open.idxTarget)), atOpen = px(x[1]);
      const how = atOpen <= stop ? ['stop', atOpen] : atOpen >= target ? ['target', atOpen] : px(adv) <= stop ? ['stop', stop]
        : px(fav) >= target ? ['target', target] : m >= P.exitAt ? ['time', px(x[4])] : null;
      if (how) { close(open, s, how[1], open.locked && how[0] === 'stop' ? 'lock' : how[0]); open = null; }
      else if (P.lock && !open.locked && dir * (fav - open.spot) >= P.lock.at * open.risk) {
        open.idxStop = open.spot + dir * P.lock.to * open.risk; open.locked = true;
      }
    }
    const ok = A.pickDirection(s.score, scores, s.votes, P).dir; // the screen's own rule; scores: earlier bars today, newest first
    scores.unshift(s.score);
    const fresh = policy === 'every' || (policy === 'fresh' && ok !== prevOk) || (policy === 'first' && !took);
    if (!open && ok && fresh && m >= P.entryFrom && m <= P.entryTo) {
      const spot = s.x[4], call = ok > 0, k = Math.round(spot / step) * step;
      const expiry = A.tradeExpiry(expiries, s.end, P.rollDays);
      if (expiry) {
        const T = A.yearsTo(expiry, s.end), ltp = A.roundTick(A.bsPrice(spot, k, T, s.iv, call));
        const delta = Math.abs(A.bsDelta(spot, k, T, s.iv, call)), lv = A.pickLevels(s.slice, ok, spot, P.targetR);
        open = { id, day, entryT: s.end, score: s.score, dir: ok, side: call ? 'CE' : 'PE', k, expiry, spot, iv: s.iv, ltp, delta, ...lv, ...A.premiumLevels(ltp, delta, lv.risk, P.targetR) };
        took = true;
      }
    }
    prevOk = ok;
  }
  if (open && last) close(open, last, priceAt(open, last, last.x[4]), 'time');
  return trades;
}
// The option's model price at the close of signal bar s, if the index were at S.
function priceAt(tr, s, S) { return A.bsPrice(S, tr.k, A.yearsTo(tr.expiry, s.end), s.iv, tr.dir > 0); }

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
