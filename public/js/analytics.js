// Pure market analytics, shared by the browser app and the Node alert bot.
// A candle is [timeMs, open, high, low, close, volume].

export const T = 0, O = 1, H = 2, L = 3, C = 4, V = 5;
const IST = 330 * 60000;
export const SESSION_OPEN = 9 * 60 + 15;   // 09:15 IST, minutes after midnight
export const SESSION_CLOSE = 15 * 60 + 30; // 15:30 IST

const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

// ---------- time ----------
// These run for every candle, so the calendar date of each IST day is worked out once and kept.
const DAY = 864e5, days = new Map();
const istDayNo = (ms) => Math.floor((ms + IST) / DAY);
function dayOf(n) {
  let x = days.get(n);
  if (!x) {
    if (days.size > 2000) days.clear();
    const d = new Date(n * DAY), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
    x = { y, m, d: dd, dow: d.getUTCDay(), key: `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}` };
    days.set(n, x);
  }
  return x;
}
export function istParts(ms) {
  const n = istDayNo(ms), x = dayOf(n);
  return { y: x.y, m: x.m, d: x.d, dow: x.dow, min: Math.floor((ms + IST - n * DAY) / 60000) };
}
export const istDateKey = (ms) => dayOf(istDayNo(ms)).key;
// NSE cash session: open flag and fraction of the session elapsed (1 when closed). Exchange holidays are not modelled.
export function marketStatus(now = Date.now()) {
  const p = istParts(now);
  const weekday = p.dow >= 1 && p.dow <= 5;
  const open = weekday && p.min >= SESSION_OPEN && p.min < SESSION_CLOSE;
  const frac = open ? (p.min - SESSION_OPEN) / (SESSION_CLOSE - SESSION_OPEN) : 1;
  return { open, frac, preOpen: weekday && p.min < SESSION_OPEN };
}

// ---------- indicators ----------
export function sma(a, n) {
  const out = new Array(a.length).fill(NaN);
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i];
    if (i >= n) s -= a[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}
// EMA seeded with the SMA of the first n finite values; leading NaNs are skipped.
export function ema(a, n) {
  const out = new Array(a.length).fill(NaN);
  const k = 2 / (n + 1);
  let start = a.findIndex(Number.isFinite);
  if (start < 0 || a.length - start < n) return out;
  let prev = 0;
  for (let i = start; i < start + n; i++) prev += a[i];
  prev /= n;
  out[start + n - 1] = prev;
  for (let i = start + n; i < a.length; i++) {
    prev = a[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
// Wilder RSI
export function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(NaN);
  if (closes.length <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d; else l -= d;
  }
  g /= n; l /= n;
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
export function trueRange(c, i) {
  const x = c[i];
  if (i === 0) return x[H] - x[L];
  const pc = c[i - 1][C];
  return Math.max(x[H] - x[L], Math.abs(x[H] - pc), Math.abs(x[L] - pc));
}
// Wilder ATR
export function atr(c, n = 14) {
  const out = new Array(c.length).fill(NaN);
  if (c.length < n) return out;
  let prev = 0;
  for (let i = 0; i < n; i++) prev += trueRange(c, i);
  prev /= n;
  out[n - 1] = prev;
  for (let i = n; i < c.length; i++) {
    prev = (prev * (n - 1) + trueRange(c, i)) / n;
    out[i] = prev;
  }
  return out;
}
export function macd(closes, fast = 12, slow = 26, sig = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const signal = ema(line, sig);
  return { line, signal, hist: line.map((v, i) => v - signal[i]) };
}
// Session VWAP, reset each IST day. With no volume (Yahoo index data) it becomes a time-weighted average.
export function vwap(c) {
  let day = null, pv = 0, vv = 0, tw = 0, n = 0;
  const hasVol = c.some(x => x[V] > 0);
  return c.map(x => {
    const k = istDateKey(x[T]);
    if (k !== day) { day = k; pv = 0; vv = 0; tw = 0; n = 0; }
    const tp = (x[H] + x[L] + x[C]) / 3;
    if (hasVol) { pv += tp * x[V]; vv += x[V]; return vv > 0 ? pv / vv : tp; }
    tw += tp; n++; return tw / n;
  });
}
// Merge consecutive intraday bars into `mins`-minute bars aligned to the 09:15 open (or to UTC for 24h markets).
export function resample(c, mins, alignToSession = true) {
  const out = [];
  let key = null;
  for (const x of c) {
    const p = istParts(x[T]);
    const base = alignToSession ? p.min - SESSION_OPEN : Math.floor(x[T] / 60000);
    const k = istDateKey(x[T]) + ':' + Math.floor(base / mins);
    if (k !== key) { out.push([x[T], x[O], x[H], x[L], x[C], x[V]]); key = k; continue; }
    const b = out[out.length - 1];
    b[H] = Math.max(b[H], x[H]); b[L] = Math.min(b[L], x[L]); b[C] = x[C]; b[V] += x[V];
  }
  return out;
}
export function lastSession(c, sessions = 1) {
  const keep = new Set([...new Set(c.map((x) => istDayNo(x[T])))].slice(-sessions));
  return c.filter((x) => keep.has(istDayNo(x[T])));
}

// ---------- stock snapshot ----------
// RVol = today's volume / 20-day average volume, pro-rated by how much of the session has passed.
export function snapshot(sym, c, now = Date.now()) {
  if (!c || c.length < 2) return null;
  const last = c[c.length - 1], prev = c[c.length - 2];
  const price = last[C], pc = prev[C];
  const pct = pc ? (price / pc - 1) * 100 : 0;
  const rangePos = last[H] > last[L] ? (price - last[L]) / (last[H] - last[L]) : 0.5;
  const avgVol = mean(c.slice(-21, -1).map(x => x[V]).filter(v => v > 0));
  const st = marketStatus(now);
  const inProgress = st.open && istDateKey(last[T]) === istDateKey(now);
  const expected = avgVol * (inProgress ? Math.max(st.frac, 0.05) : 1);
  const rvol = expected > 0 ? last[V] / expected : 0;
  const signal = pct > 0 && rangePos >= 0.6 ? 1 : pct < 0 && rangePos <= 0.4 ? -1 : 0;
  return { sym, price, prevClose: pc, chg: price - pc, pct, open: last[O], high: last[H], low: last[L], vol: last[V], avgVol, rvol, turnover: price * last[V], rangePos, signal, t: last[T] };
}
export function snapshots(stocks, now = Date.now()) {
  const out = {};
  for (const [sym, c] of Object.entries(stocks || {})) {
    const s = snapshot(sym, c, now);
    if (s) out[sym] = s;
  }
  return out;
}
export function sectorSummary(name, syms, snaps) {
  const rows = syms.map(s => snaps[s]).filter(Boolean);
  const up = rows.filter(r => r.pct > 0).length, down = rows.filter(r => r.pct < 0).length;
  return { name, rows, n: rows.length, up, down, flat: rows.length - up - down, avg: mean(rows.map(r => r.pct)), turnover: rows.reduce((s, r) => s + r.turnover, 0) };
}

// ---------- swing scans on daily candles ----------
function breakoutAt(c, i, look) {
  if (i < look) return 0;
  let hh = -Infinity, ll = Infinity;
  for (let j = i - look; j < i; j++) { hh = Math.max(hh, c[j][H]); ll = Math.min(ll, c[j][L]); }
  return c[i][C] > hh ? hh : c[i][C] < ll ? -ll : 0; // signed level
}
// Latest fresh breakout (close beyond the prior `look`-bar high/low) within the last `within` bars.
// "Fresh" = the bar before it was not already a breakout in the same direction.
export function scanBreakout(c, look = 10, within = 5) {
  const n = c ? c.length : 0;
  if (n < look + 2) return null;
  let found = null;
  for (let i = Math.max(look + 1, n - within); i < n; i++) {
    const lv = breakoutAt(c, i, look);
    if (!lv) continue;
    const dir = Math.sign(lv), prevLv = breakoutAt(c, i - 1, look);
    if (Math.sign(prevLv) === dir) continue;
    found = { kind: `${look}d`, dir, idx: i, t: c[i][T], price: c[i][C], level: Math.abs(lv) };
  }
  if (found) { found.since = (c[n - 1][C] / found.price - 1) * 100; found.barsAgo = n - 1 - found.idx; }
  return found;
}
// Reversal: RSI was stretched (<32 or >68) in the 3 bars before, then a candle closes back through the prior bar's range.
export function scanReversal(c, within = 5) {
  const n = c ? c.length : 0;
  if (n < 20) return null;
  const r = rsi(c.map(x => x[C]), 14);
  let found = null;
  for (let i = Math.max(4, n - within); i < n; i++) {
    const w = r.slice(i - 3, i).filter(Number.isFinite);
    if (!w.length) continue;
    const x = c[i], p = c[i - 1];
    if (Math.min(...w) < 32 && x[C] > p[H] && x[C] > x[O]) found = { kind: 'rev', dir: 1, idx: i, t: x[T], price: x[C], rsi: Math.min(...w) };
    else if (Math.max(...w) > 68 && x[C] < p[L] && x[C] < x[O]) found = { kind: 'rev', dir: -1, idx: i, t: x[T], price: x[C], rsi: Math.max(...w) };
  }
  if (found) { found.since = (c[n - 1][C] / found.price - 1) * 100; found.barsAgo = n - 1 - found.idx; }
  return found;
}
export function swingScan(stocks, sectorOf = {}) {
  const res = { bo10: [], bo50: [], rev: [] };
  for (const [sym, c] of Object.entries(stocks || {})) {
    const add = (list, s) => s && list.push({ sym, sector: sectorOf[sym] || '', closes: c.slice(-30).map(x => x[C]), ...s });
    add(res.bo10, scanBreakout(c, 10, 5));
    add(res.bo50, scanBreakout(c, 50, 5));
    add(res.rev, scanReversal(c, 5));
  }
  for (const k in res) res[k].sort((a, b) => a.barsAgo - b.barsAgo || Math.abs(b.since) - Math.abs(a.since));
  return res;
}

// ---------- trend ribbon (one of the sentiment votes) ----------
// EMA basis with an ATR trailing stop. The trend flips when price closes through the stop; each flip is a signal.
export function trendRibbon(c, { len = 21, atrLen = 10, mult = 1.5 } = {}) {
  const n = c.length, cl = c.map(x => x[C]);
  const basis = ema(cl, len), a = atr(c, atrLen);
  const stop = new Array(n).fill(NaN), trend = new Array(n).fill(0), signals = [];
  let tr = 0, st = NaN;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(basis[i]) || !Number.isFinite(a[i])) continue;
    const up = basis[i] - mult * a[i], dn = basis[i] + mult * a[i];
    if (tr === 0) { tr = cl[i] >= basis[i] ? 1 : -1; st = tr === 1 ? up : dn; }
    else if (tr === 1) {
      st = Math.max(st, up);
      if (cl[i] < st) { tr = -1; st = dn; signals.push({ idx: i, dir: -1, t: c[i][T], price: cl[i] }); }
    } else {
      st = Math.min(st, dn);
      if (cl[i] > st) { tr = 1; st = up; signals.push({ idx: i, dir: 1, t: c[i][T], price: cl[i] }); }
    }
    stop[i] = st; trend[i] = tr;
  }
  // Hypothetical result of each signal, held until the next one (no fees, no slippage).
  signals.forEach((s, k) => {
    const exit = k + 1 < signals.length ? signals[k + 1].price : cl[n - 1];
    s.result = s.dir * (exit / s.price - 1) * 100;
    s.open = k + 1 >= signals.length;
  });
  const closed = signals.filter(s => !s.open);
  const stats = { trades: closed.length, winRate: closed.length ? closed.filter(s => s.result > 0).length / closed.length * 100 : 0, avg: mean(closed.map(s => s.result)) };
  return { basis, stop, trend, signals, stats };
}

// ---------- index sentiment ----------
export function sentimentLabel(score) {
  return score >= 60 ? 'Strong buy' : score >= 20 ? 'Buy' : score > -20 ? 'Neutral' : score > -60 ? 'Sell' : 'Strong sell';
}
// Each factor votes between -1 and +1; the score is the average vote x 100.
export function sentiment(c, { breadth = null, options = null } = {}) {
  const f = [];
  if (!c || c.length < 30) return { score: 0, label: 'Neutral', factors: f };
  const cl = c.map(x => x[C]), i = cl.length - 1, px = cl[i];
  const vw = vwap(c)[i];
  const hasVol = c.some(x => x[V] > 0);
  f.push({ key: 'vwap', name: hasVol ? 'Price vs VWAP' : 'Price vs session average', vote: clamp((px / vw - 1) / 0.002), detail: `${px >= vw ? 'above' : 'below'} ${fmt(vw)}` });
  const e9 = ema(cl, 9)[i], e21 = ema(cl, 21)[i];
  f.push({ key: 'ema', name: 'EMA 9 vs EMA 21', vote: clamp((e9 / e21 - 1) / 0.001), detail: e9 >= e21 ? 'fast above slow' : 'fast below slow' });
  const r = rsi(cl, 14)[i];
  f.push({ key: 'rsi', name: 'RSI 14', vote: clamp((r - 50) / 20), detail: r.toFixed(1) });
  const m = macd(cl), a = atr(c, 14)[i];
  f.push({ key: 'macd', name: 'MACD histogram', vote: clamp(m.hist[i] / (0.1 * a || 1)), detail: m.hist[i] >= 0 ? 'positive' : 'negative' });
  const rb = trendRibbon(c, { len: 21, atrLen: 10, mult: 2 });
  f.push({ key: 'ribbon', name: 'Trend ribbon', vote: rb.trend[i], detail: rb.trend[i] > 0 ? 'uptrend' : rb.trend[i] < 0 ? 'downtrend' : 'n/a' });
  const day = lastSession(c, 1), o = day[0][O];
  const sinceOpen = (px / o - 1) * 100;
  f.push({ key: 'open', name: 'Move since open', vote: clamp(sinceOpen / 0.5), detail: pctStr(sinceOpen) });
  if (breadth && breadth.up + breadth.down > 0) f.push({ key: 'breadth', name: 'Breadth of members', vote: (breadth.up - breadth.down) / (breadth.up + breadth.down), detail: `${breadth.up} up / ${breadth.down} down` });
  if (options && Number.isFinite(options.pcr)) f.push({ key: 'pcr', name: 'Put-call ratio (OI)', vote: clamp((options.pcr - 1) / 0.3), detail: options.pcr.toFixed(2) });
  for (const x of f) if (!Number.isFinite(x.vote)) { x.vote = null; x.detail = 'needs more bars'; }
  const score = Math.round(mean(f.filter(x => x.vote !== null).map(x => x.vote)) * 100);
  return { score, label: sentimentLabel(score), factors: f };
}

// ---------- options ----------
// chain.strikes: [{k, ceOI, peOI, ceChg, peChg}]
// One option-chain strike: open interest, change in OI, volume, last price, its change and implied volatility
// (in %) for the call (ce) and the put (pe), plus each contract's instrument key when the source gives one (Upstox).
// Missing numbers become null.
export function chainRow(k, ce = {}, pe = {}) {
  const n = (x) => (Number.isFinite(x) ? x : null);
  const side = (o, p) => ({ [p + 'OI']: n(o.oi) || 0, [p + 'Chg']: n(o.chg) || 0, [p + 'Vol']: n(o.vol), [p + 'Ltp']: n(o.ltp), [p + 'LtpChg']: n(o.ltpChg), [p + 'IV']: n(o.iv), ...(o.key ? { [p + 'Key']: o.key } : {}) });
  return { k, ...side(ce, 'ce'), ...side(pe, 'pe') };
}

export function optionsSummary(chain) {
  if (!chain || !chain.strikes || !chain.strikes.length) return null;
  const s = chain.strikes;
  const totalCE = s.reduce((a, x) => a + (x.ceOI || 0), 0), totalPE = s.reduce((a, x) => a + (x.peOI || 0), 0);
  let maxPain = s[0].k, best = Infinity;
  for (const cand of s) {
    let pain = 0;
    for (const x of s) pain += (x.ceOI || 0) * Math.max(0, cand.k - x.k) + (x.peOI || 0) * Math.max(0, x.k - cand.k);
    if (pain < best) { best = pain; maxPain = cand.k; }
  }
  const top = (key) => [...s].sort((a, b) => (b[key] || 0) - (a[key] || 0)).slice(0, 3).map(x => x.k);
  return { pcr: totalCE ? totalPE / totalCE : NaN, totalCE, totalPE, maxPain, resistance: top('ceOI'), support: top('peOI') };
}

// Standard normal CDF (Abramowitz-Stegun 26.2.17) and Black-Scholes delta. T in years, v as a fraction (0.14 = 14%).
export const RATE = 0.065;
export function ncdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
export function bsPrice(S, K, T, v, call) {
  if (!(T > 0 && v > 0)) return Math.max(0, call ? S - K : K - S);
  const sq = v * Math.sqrt(T), d1 = (Math.log(S / K) + (RATE + v * v / 2) * T) / sq, d2 = d1 - sq;
  return call ? S * ncdf(d1) - K * Math.exp(-RATE * T) * ncdf(d2) : K * Math.exp(-RATE * T) * ncdf(-d2) - S * ncdf(-d1);
}
export function bsDelta(S, K, T, v, call) {
  if (!(S > 0 && K > 0 && T > 0 && v > 0)) return call ? (S > K ? 1 : 0) : (S < K ? -1 : 0);
  const d1 = (Math.log(S / K) + (RATE + v * v / 2) * T) / (v * Math.sqrt(T));
  return call ? ncdf(d1) : ncdf(d1) - 1;
}

// ---------- index option picks ----------
// The Index picks rules, shared by the screen and the backtest (node backtest.js). Tuned on 19 Oct-6 Nov 2026 and
// checked on 9 Nov-7 Dec 2026 against the first version (threshold 20, no confirmation or agreement, entries until
// 14:45, no profit lock): every change here helped in both periods.
//   minScore: sentiment needed, either way      confirm: 5-minute bars in a row it must hold
//   agree: factors that must vote the same way (trend ribbon, price vs VWAP or session average, member breadth)
//   entryFrom / entryTo: IST minutes when a new pick may be taken; exitAt: when anything still open is closed
//   targetR: target in risks; lock: after `at` risks in favour, the stop moves to `to` risks in profit
//   rollDays: also skip a contract this many days or fewer from expiry
export const PICK_RULES = {
  minScore: 40, confirm: 2, agree: ['ribbon', 'vwap', 'breadth'], entryFrom: 9 * 60 + 45, entryTo: 13 * 60 + 30, exitAt: 15 * 60 + 15,
  targetR: 2, lock: { at: 0.75, to: 0.25 }, rollDays: 1,
};
const AGREE_TEXT = { ribbon: 'the trend ribbon', vwap: 'price against its session average', breadth: 'member breadth', ema: 'EMA 9 vs 21', rsi: 'RSI', macd: 'MACD', open: 'the move since open' };
// Whether an index has a pick and which way. score: sentiment now; prev: the scores of the bars before, newest
// first; votes: {factor key: vote}. Returns dir (1 calls, -1 puts, 0 none) and, for none, why.
export function pickDirection(score, prev, votes, rules = PICK_RULES) {
  const m = rules.minScore, dir = score >= m ? 1 : score <= -m ? -1 : 0;
  if (!dir) return { dir: 0, why: `Sentiment ${signed(score)} is inside ±${m}: no clear direction.` };
  let held = 1;
  for (const q of prev || []) { if (held >= rules.confirm || !(dir > 0 ? q >= m : q <= -m)) break; held++; }
  if (held < rules.confirm) return { dir: 0, why: `Sentiment ${signed(score)} needs to hold beyond ±${m} for ${rules.confirm} five-minute bars in a row.` };
  const off = rules.agree.filter((k) => !(votes && votes[k] != null && votes[k] * dir > 0));
  const list = off.map((k) => AGREE_TEXT[k] || k), and = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0];
  if (off.length) return { dir: 0, why: `${dir > 0 ? 'Bullish' : 'Bearish'} sentiment, but ${and} ${off.length > 1 ? 'do' : 'does'} not agree.` };
  return { dir, why: '' };
}
// The expiry to trade: the nearest one, unless it expires today (premiums can halve in minutes on expiry day).
// rollDays > 0 also skips an expiry that many calendar days away or nearer (1: the day before expiry too).
export function tradeExpiry(expiries, now = Date.now(), rollDays = 0) {
  const today = istDateKey(now), list = [...new Set(expiries || [])].filter(e => e >= today).sort();
  const left = (e) => Math.round((Date.parse(e + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  return list.find(e => left(e) > rollDays) || list.find(e => e > today) || list[0] || null;
}
export const roundTick = (x) => Math.max(0.05, Math.round(x * 20) / 20);
// Years from `now` to an expiry date's 15:30 IST close; at least an hour.
export const yearsTo = (expiry, now) => Math.max(1 / (365 * 24), (Date.parse(expiry + 'T15:30:00+05:30') - now) / (365 * 86400000));
// Index levels for a pick. Risk: distance from spot to the trend ribbon's trailing stop when the ribbon agrees with the
// trade, else 1.5 ATR; kept within 1-3 ATR. The stop is one risk against the trade, the target two risks with it.
export function pickLevels(c, dir, spot, targetR = 2) {
  const n = c.length, a = atr(c, 14)[n - 1] || spot * 0.002, rb = trendRibbon(c, { len: 21, atrLen: 10, mult: 2 });
  const rs = rb.trend[n - 1] === dir && Number.isFinite(rb.stop[n - 1]) ? Math.abs(spot - rb.stop[n - 1]) : 1.5 * a;
  const risk = Math.min(3 * a, Math.max(a, rs));
  return { risk, idxStop: spot - dir * risk, idxTarget: spot + dir * targetR * risk };
}
// The same levels carried to the premium by delta; the stop never takes more than half the premium.
export function premiumLevels(ltp, delta, risk, targetR = 2) {
  return { sl: roundTick(Math.max(ltp * 0.5, ltp - delta * risk)), target: roundTick(ltp + delta * targetR * risk) };
}
// What the option's own price and OI did today. Rising price on rising OI is fresh buying (long build-up).
function buildup(ltpChg, oiChg) {
  if (ltpChg == null || !Number.isFinite(ltpChg) || ltpChg === 0) return { fit: 0.5, text: '' };
  if (ltpChg > 0) return oiChg > 0 ? { fit: 1, text: 'long build-up (price and OI up)' } : { fit: 0.8, text: 'short covering (price up, OI down)' };
  return oiChg > 0 ? { fit: 0, text: 'short build-up (price down, OI up)' } : { fit: 0.3, text: 'long unwinding (price and OI down)' };
}

// Ranks index options to BUY in the direction each index's intraday sentiment points, and returns the best few.
// Each input: { id, name, candles (5-minute, today and the prior session), sentiment: {score, label}, chain }
// where chain is the option chain of the expiry to trade: {underlying, expiry, lot, strikes: [chainRow]}.
// An index whose sentiment sits between -minScore and +minScore gets no pick: there is no direction to trade.
// Each input may also carry prevScores (sentiment of the bars before, newest first) and asOf (time of the data).
export function optionPicks(inputs, { now = Date.now(), max = 4, perIndex = 2, rules = PICK_RULES } = {}) {
  const cands = [], indices = [];
  for (const x of inputs) {
    const ch = x.chain, score = x.sentiment ? x.sentiment.score : 0, c = x.candles || [];
    const row = { id: x.id, name: x.name, score, label: x.sentiment ? x.sentiment.label : 'Neutral', dir: 0, why: '' };
    indices.push(row);
    if (!ch || !ch.strikes || !ch.strikes.length) { row.why = x.reason || 'Option chain unavailable.'; continue; }
    if (c.length < 30) { row.why = 'Not enough intraday bars yet.'; continue; }
    const votes = x.sentiment && x.sentiment.factors ? Object.fromEntries(x.sentiment.factors.map((f) => [f.key, f.vote])) : {};
    const gate = pickDirection(score, x.prevScores, votes, rules);
    if (!gate.dir) { row.why = gate.why; continue; }
    const dir = gate.dir, call = dir > 0, p = call ? 'ce' : 'pe';
    row.dir = dir;
    const at = istParts(x.asOf || now).min, inWindow = at >= rules.entryFrom && at <= rules.entryTo;
    const st = [...ch.strikes].sort((a, b) => a.k - b.k);
    const spot = ch.underlying > 0 ? ch.underlying : c[c.length - 1][C];
    let ai = 0; st.forEach((r, i) => { if (Math.abs(r.k - spot) < Math.abs(st[ai].k - spot)) ai = i; });
    const T = yearsTo(ch.expiry, now), { risk, idxStop, idxTarget } = pickLevels(c, dir, spot, rules.targetR);
    // Open-interest shift near the money: put OI building faster than call OI is support (bullish), and vice versa.
    const near = st.slice(Math.max(0, ai - 5), ai + 6);
    const dPE = near.reduce((s, r) => s + (r.peChg || 0), 0), dCE = near.reduce((s, r) => s + (r.ceChg || 0), 0);
    const shift = Math.abs(dPE) + Math.abs(dCE) ? (dPE - dCE) / (Math.abs(dPE) + Math.abs(dCE)) : 0;
    const shiftFit = (1 + dir * shift) / 2;
    const shiftText = dir * shift > 0.2 ? `${call ? 'Put' : 'Call'} OI building faster than ${call ? 'call' : 'put'} OI near the money`
      : dir * shift < -0.2 ? `OI change near the money leans ${call ? 'bearish' : 'bullish'}` : 'OI change near the money is mixed';
    // The nearest heavy OI wall in the trade's direction (call OI above for calls, put OI below for puts).
    const ahead = st.filter(r => dir * (r.k - spot) > 0), wallMax = Math.max(0, ...ahead.map(r => r[p + 'OI'] || 0));
    const wall = wallMax > 0 ? ahead.filter(r => (r[p + 'OI'] || 0) >= 0.6 * wallMax).sort((u, v) => dir * (u.k - v.k))[0] : null;
    const roomFit = wall ? Math.min(1, Math.abs(wall.k - spot) / (2 * risk)) : 1;
    const atmIVs = [st[ai].ceIV, st[ai].peIV].filter(v => v > 0), atmIV = atmIVs.length ? atmIVs.reduce((s, v) => s + v, 0) / atmIVs.length : null;
    const maxVol = Math.max(0, ...st.map(r => r[p + 'Vol'] || 0)), maxOI = Math.max(0, ...st.map(r => r[p + 'OI'] || 0));
    const trendFit = Math.min(1, Math.abs(score) / 60);
    for (let j = -2; j <= 3; j++) { // two strikes in the money to three out of the money
      const r = st[ai + dir * j];
      const ltp = r && r[p + 'Ltp'];
      if (!r || !(ltp > 0)) continue;
      const vol = r[p + 'Vol'];
      if (vol === 0) continue; // no trades today: the last price is stale
      const ivPct = r[p + 'IV'] > 0 ? r[p + 'IV'] : atmIV, delta = Math.abs(bsDelta(spot, r.k, T, (ivPct || 15) / 100, call));
      const deltaFit = 1 - Math.min(1, Math.abs(delta - 0.5) / 0.3);
      const liq = vol != null && maxVol > 0 ? Math.log1p(vol) / Math.log1p(maxVol) : maxOI > 0 ? Math.log1p(r[p + 'OI'] || 0) / Math.log1p(maxOI) : 0.5;
      const flow = buildup(r[p + 'LtpChg'], r[p + 'Chg']);
      const ivFit = r[p + 'IV'] > 0 && atmIV ? Math.max(0, Math.min(1, 1 - (r[p + 'IV'] / atmIV - 1) / 0.25)) : 0.5;
      const pts = 0.35 * trendFit + 0.15 * shiftFit + 0.15 * flow.fit + 0.1 * liq + 0.1 * deltaFit + 0.1 * roomFit + 0.05 * ivFit;
      const { sl, target } = premiumLevels(ltp, delta, risk, rules.targetR);
      const lock = rules.lock ? { idx: spot + dir * rules.lock.at * risk, idxStop: spot + dir * rules.lock.to * risk, at: roundTick(ltp + delta * rules.lock.at * risk), sl: roundTick(ltp + delta * rules.lock.to * risk) } : null;
      const why = [
        `${x.name} sentiment ${row.label} (${signed(score)})`,
        shiftText,
        flow.text ? `This ${call ? 'call' : 'put'}: ${flow.text}` : '',
        wall ? `Next ${call ? 'resistance' : 'support'} ${fmt(wall.k, 0)} (${pctStr((wall.k / spot - 1) * 100)} away)` : `No large ${call ? 'call' : 'put'} OI ${call ? 'above' : 'below'} spot`,
        `Delta ${delta.toFixed(2)}${r[p + 'IV'] > 0 ? `, IV ${r[p + 'IV'].toFixed(1)}%` : ''}${atmIV && r[p + 'IV'] > 0 ? ` (ATM ${atmIV.toFixed(1)}%)` : ''}`,
      ].filter(Boolean);
      cands.push({
        id: x.id, name: x.name, symbol: ch.symbol || x.id, k: r.k, side: call ? 'CE' : 'PE', dir, expiry: ch.expiry, lot: ch.lot || null,
        ltp, ltpChg: r[p + 'LtpChg'], oi: r[p + 'OI'], oiChg: r[p + 'Chg'], vol: vol == null ? null : vol, iv: r[p + 'IV'] || null, delta,
        moneyness: j === 0 ? 'ATM' : j > 0 ? 'OTM' : 'ITM', spot, risk,
        sl, target, idxStop, idxTarget, lock, inWindow,
        score: Math.round(pts * 100), parts: { trendFit, shiftFit, flow: flow.fit, liq, deltaFit, roomFit, ivFit }, why,
      });
    }
    if (!cands.some(q => q.id === x.id)) row.why = 'No liquid strike near the money.';
  }
  cands.sort((u, v) => v.score - u.score || Math.abs(u.delta - 0.5) - Math.abs(v.delta - 0.5)); // ties: nearer 0.5 delta first
  const picks = [], per = {};
  for (const q of cands) {
    if (picks.length >= max) break;
    if ((per[q.id] || 0) >= perIndex) continue;
    per[q.id] = (per[q.id] || 0) + 1;
    picks.push(q);
  }
  for (const row of indices) {
    row.picks = per[row.id] || 0;
    if (row.dir && !row.picks && !row.why) row.why = `Its best option scored ${Math.max(...cands.filter(q => q.id === row.id).map(q => q.score))}, below the top ${max}.`;
  }
  return { picks, indices, candidates: cands.length };
}

// ---------- stock option picks ----------
// Stock picks use the index rules (PICK_RULES) on each stock's own 5-minute candles and option chain, with its sector's
// breadth in place of index member breadth. Checking every F&O stock each minute would take hundreds of requests, so a
// cheap first stage ranks them all on today's daily bar and only the strongest go on to the full check.
//   shortlist: stocks given the full check    minMove: % change needed to be considered at all
//   max: picks shown                            perStock: strikes per stock
//   entryTo: the last IST minute for a new stock pick. 11:00, earlier than the index rules' 13:30: replayed on every
//   F&O stock from 22 Oct to 9 Dec 2026 (node backtest.js --stocks), picks taken after 11:00 lost money in both halves
//   of the period, while earlier ones made money overall. The other thresholds were tuned on index candles only.
export const STOCK_RULES = { shortlist: 10, minMove: 0.5, max: 6, perStock: 1, entryTo: 11 * 60 };
// The pick rules for stocks: the index rules with the earlier entry cut-off.
export const STOCK_PICK_RULES = { ...PICK_RULES, entryTo: STOCK_RULES.entryTo };
// NSE's usual strike spacing for a stock option at this price (used where no option chain is at hand).
export const stockStrikeStep = (p) => (p < 50 ? 1 : p < 100 ? 2 : p < 250 ? 5 : p < 1000 ? 10 : p < 2500 ? 20 : p < 5000 ? 50 : p < 10000 ? 100 : 250);
// Each stock's home sector: its first sector that is not a broad list (Nifty 50, Sensex, F&O, Mid Select).
export const isBroadSector = (s) => !!(s && (s.broad || s.fno || ['Nifty 50', 'Sensex', 'Mid Select'].includes(s.name)));
export function homeSectors(sectors) {
  const lists = {}, out = {};
  for (const s of sectors) for (const sym of s.stocks) (lists[sym] ||= []).push(s);
  for (const [sym, list] of Object.entries(lists)) out[sym] = (list.find((s) => !isBroadSector(s)) || list[0]).name;
  return out;
}
// Rank F&O stocks for the first stage. stocks: {sym: daily candles}; snaps: snapshots of them; sectorOf: each stock's
// home sector; sectorAvg: {sector: average % change}. Score out of 100: the size of today's move (35, full at 3%),
// where the price sits in the day's range (25: near the high for a rise, the low for a fall), relative volume
// (20, full at 2x), the price on the right side of its 20-day EMA (10) and its sector moving the same way (10).
export function stockShortlist(stocks, snaps, { fno = [], sectorOf = {}, sectorAvg = {}, n = STOCK_RULES.shortlist, minMove = STOCK_RULES.minMove } = {}) {
  const out = [];
  for (const sym of fno) {
    const s = snaps[sym], c = stocks[sym];
    if (!s || !c || c.length < 21) continue;
    const dir = s.pct >= minMove ? 1 : s.pct <= -minMove ? -1 : 0;
    if (!dir) continue;
    const move = Math.min(1, Math.abs(s.pct) / 3), range = dir > 0 ? s.rangePos : 1 - s.rangePos, vol = Math.min(1, s.rvol / 2);
    const e20 = ema(c.map((x) => x[C]), 20)[c.length - 1], trend = dir * (s.price - e20) > 0 ? 1 : 0;
    const sa = sectorAvg[sectorOf[sym]], sector = !Number.isFinite(sa) || sa === 0 ? 0.5 : dir * sa > 0 ? 1 : 0;
    const score = Math.round(100 * (0.35 * move + 0.25 * range + 0.2 * vol + 0.1 * trend + 0.1 * sector));
    out.push({ sym, dir, score, pct: s.pct, price: s.price, rvol: s.rvol, rangePos: s.rangePos, trend: !!trend, ema20: e20, sector: sectorOf[sym] || '', sectorAvg: sa });
  }
  return out.sort((a, b) => b.score - a.score || Math.abs(b.pct) - Math.abs(a.pct)).slice(0, n);
}

// ---------- order flow ----------
// Volume at price from candles: each bar's volume is spread evenly over its high-low range, and the share of it bought
// is estimated from where the bar closed in that range (closing at the high counts as all bought, at the low all sold).
// That is an estimate from candles, not a tape of trades. Returns rows from the lowest price up, the point of control
// (busiest row), the value area (the rows around it holding `va` of the volume) and the share of volume bought.
export function volumeProfile(c, { bins = 24, va = 0.7 } = {}) {
  const bars = c.filter(x => x[V] > 0 && x[H] >= x[L] && Number.isFinite(x[C]));
  if (!bars.length) return null;
  let lo = Infinity, hi = -Infinity;
  for (const x of bars) { lo = Math.min(lo, x[L]); hi = Math.max(hi, x[H]); }
  if (!(hi > lo)) { const pad = Math.max(0.05, lo * 0.0005); lo -= pad; hi += pad; }
  const step = (hi - lo) / bins, rows = Array.from({ length: bins }, (_, i) => ({ lo: lo + i * step, hi: lo + (i + 1) * step, vol: 0, buy: 0 }));
  const at = (p) => Math.max(0, Math.min(bins - 1, Math.floor((p - lo) / step)));
  let total = 0, bought = 0;
  for (const x of bars) {
    const span = x[H] - x[L], share = span > 0 ? (x[C] - x[L]) / span : 0.5;
    total += x[V]; bought += x[V] * share;
    if (!(span > 0)) { const r = rows[at(x[C])]; r.vol += x[V]; r.buy += x[V] * share; continue; }
    for (let i = at(x[L]); i <= at(x[H]); i++) {
      const ov = Math.min(x[H], rows[i].hi) - Math.max(x[L], rows[i].lo);
      if (ov > 0) { const v = (x[V] * ov) / span; rows[i].vol += v; rows[i].buy += v * share; }
    }
  }
  let poc = 0;
  rows.forEach((r, i) => { r.sell = r.vol - r.buy; if (r.vol > rows[poc].vol) poc = i; });
  let a = poc, b = poc, sum = rows[poc].vol;
  while (sum < va * total && (a > 0 || b < bins - 1)) {
    const down = a > 0 ? rows[a - 1].vol : -1, up = b < bins - 1 ? rows[b + 1].vol : -1;
    if (up >= down) sum += rows[++b].vol; else sum += rows[--a].vol;
  }
  return { lo, hi, step, rows, pocI: poc, poc: (rows[poc].lo + rows[poc].hi) / 2, vaI: [a, b], vaLo: rows[a].lo, vaHi: rows[b].hi, total, buyPct: (bought / total) * 100 };
}

// Order blocks on intraday bars. A bullish block is the last down bar before a burst that, within `within` bars,
// closes above the highest high of the `look` bars up to it, at least `impulse` ATRs above that down bar's close,
// with every bar of the burst closing up.
// The block is the down bar's full range. It is broken once a later bar closes below it, and tested each time
// price trades back into it. Bearish blocks are the mirror image. Bars still forming should be left out.
export const OB_RULES = { look: 8, within: 3, impulse: 1.5, atrLen: 14, near: 0.5 };
export function orderBlocks(c, rules = OB_RULES) {
  const a = atr(c, rules.atrLen), out = [];
  for (let i = rules.look; i < c.length - 1; i++) {
    const bar = c[i], dir = bar[C] < bar[O] ? 1 : bar[C] > bar[O] ? -1 : 0, nx = c[i + 1];
    if (!dir || !(a[i] > 0) || !(dir > 0 ? nx[C] > nx[O] : nx[C] < nx[O])) continue; // the burst starts on the next bar
    let ref = dir > 0 ? -Infinity : Infinity;
    for (let k = i - rules.look; k <= i; k++) ref = dir > 0 ? Math.max(ref, c[k][H]) : Math.min(ref, c[k][L]);
    let j = -1;
    for (let k = i + 1; k <= Math.min(c.length - 1, i + rules.within); k++) {
      if (dir * (c[k][C] - c[k][O]) <= 0) break; // every bar of the burst moves the same way
      if (dir * (c[k][C] - ref) > 0 && dir * (c[k][C] - bar[C]) >= rules.impulse * a[i]) { j = k; break; }
      if (dir * (c[k][C] - (dir > 0 ? bar[L] : bar[H])) < 0) break;
    }
    if (j < 0) continue;
    const ob = { dir, top: bar[H], bot: bar[L], t: bar[T], i, confirm: j, tests: 0, broken: false };
    let inside = false;
    for (let k = j + 1; k < c.length; k++) {
      if (dir > 0 ? c[k][C] < ob.bot : c[k][C] > ob.top) { ob.broken = true; ob.brokenAt = k; break; }
      const touch = dir > 0 ? c[k][L] <= ob.top : c[k][H] >= ob.bot;
      if (touch && !inside) ob.tests++;
      inside = touch;
    }
    out.push(ob);
  }
  return out;
}
// The unbroken block on the side of `dir` nearest the price: status 'in' (price inside it), 'near' (within
// rules.near %) or 'away', with the distance in % (0 when inside).
export function nearestBlock(blocks, price, dir, rules = OB_RULES) {
  let best = null;
  for (const b of blocks) {
    if (b.broken || b.dir !== dir) continue;
    const dist = price >= b.bot && price <= b.top ? 0 : (dir > 0 ? (price - b.top) / price : (b.bot - price) / price) * 100;
    if (dist < 0) continue; // price is already through the block's far side but has not closed there yet
    if (!best || dist < best.dist) best = { ...b, dist };
  }
  if (best) best.status = best.dist === 0 ? 'in' : best.dist <= rules.near ? 'near' : 'away';
  return best;
}

// Support and resistance around the price for the flow board, and a plan for trading the day's direction.
// x: {dir, price, day (today's 5-minute bars), prev (the previous session's bars), prof (volumeProfile of today),
// vwap, blocks (orderBlocks), atrD (average daily range, optional)}.
// Levels come from today's session (high, low, open, VWAP, busiest price, value area), the previous session (high,
// low, close) and unbroken order blocks; where the price is beyond all of them, from the average daily range measured
// from today's low (up) or high (down), at 1, 1.5 and 2 ranges. Two are kept each side, nearest first, skipping any
// within `gap`% of the price or of a level already kept. For a rise the stop is the first support and the target
// the first resistance, and the reverse for a fall. zone: the order block on the trade's side when the price is in
// it or near it.
export const LEVEL_RULES = { gap: 0.15 };
export function flowLevels(x, rules = LEVEL_RULES) {
  const p = x.price, day = x.day || [], prev = x.prev || [];
  if (!(p > 0) || !day.length) return null;
  const hi = Math.max(...day.map((b) => b[H])), lo = Math.min(...day.map((b) => b[L]));
  const cand = [['Day high', hi], ['Day low', lo], ['Open', day[0][O]], ['VWAP', x.vwap]];
  if (x.prof) cand.push(['Busiest price', x.prof.poc], ['Value area high', x.prof.vaHi], ['Value area low', x.prof.vaLo]);
  if (prev.length) cand.push(['Previous high', Math.max(...prev.map((b) => b[H]))], ['Previous low', Math.min(...prev.map((b) => b[L]))], ['Previous close', prev[prev.length - 1][C]]);
  for (const b of x.blocks || []) if (!b.broken) cand.push([`${b.dir > 0 ? 'Bullish' : 'Bearish'} block`, b.dir > 0 ? b.top : b.bot], [`${b.dir > 0 ? 'Bullish' : 'Bearish'} block`, b.dir > 0 ? b.bot : b.top]);
  if (x.atrD > 0) for (const k of [1, 1.5, 2]) cand.push([`Low + ${k} day range`, lo + k * x.atrD], [`High − ${k} day range`, hi - k * x.atrD]);
  const near = (a, b) => (Math.abs(a - b) / p) * 100 < rules.gap;
  const side = (s) => {
    const out = [];
    for (const [name, v] of cand.filter(([, v]) => Number.isFinite(v) && v > 0 && s * (v - p) > 0 && !near(v, p)).sort((a, b) => s * (a[1] - b[1]))) {
      if (!out.some((o) => near(o.price, v))) out.push({ name, price: v });
    }
    return out.slice(0, 2);
  };
  const sup = side(-1), res = side(1), d = x.dir;
  const stop = d > 0 ? sup[0] : d < 0 ? res[0] : null, target = d > 0 ? res[0] : d < 0 ? sup[0] : null;
  const rr = stop && target ? Math.abs(target.price - p) / Math.abs(p - stop.price) : NaN;
  const ob = d ? nearestBlock(x.blocks || [], p, d) : null;
  return { sup, res, stop, target, rr, risk: stop ? (Math.abs(p - stop.price) / p) * 100 : NaN, zone: ob && ob.status !== 'away' ? ob : null };
}

// Futures open interest against the price move: the classic four readings.
export function oiBuildup(pct, oiChgPct) {
  if (!Number.isFinite(pct) || !Number.isFinite(oiChgPct) || !pct || !oiChgPct) return null;
  return pct > 0 ? (oiChgPct > 0 ? { key: 'long', label: 'Long build-up', dir: 1 } : { key: 'cover', label: 'Short covering', dir: 1 })
    : (oiChgPct > 0 ? { key: 'short', label: 'Short build-up', dir: -1 } : { key: 'unwind', label: 'Long unwinding', dir: -1 });
}

// Order-flow read for one F&O stock. x: {sym, candles (5-minute, may include earlier sessions), price, pct, rvol,
// oi, prevOi (futures), tbq, tsq (bid and ask quantity waiting), atp (average traded price today)}.
// Five signals vote up (+1), down (−1) or neither (0); a missing input is left out rather than counted against:
//   vwap: price against today's VWAP     poc: price against today's busiest price
//   buy: estimated share bought ≥ buyLean% (or ≤ 100 − buyLean%)
//   oi: futures OI build-up, when OI moved at least minOi%    book: bid quantity ≥ book × ask quantity, or the reverse
// Score out of 100 for the direction of today's move: signals agreeing (50, as a share of those available), the size
// of the move (20, full at 3%), relative volume (15, full at 2x) and an order block on that side (15 inside it,
// 10 within OB_RULES.near %).
export const FLOW_RULES = { buyLean: 55, minOi: 0.5, book: 1.2, minMove: 0.05 };
export function flowRead(x, rules = FLOW_RULES, obRules = OB_RULES) {
  const day = lastSession(x.candles || []), price = x.price, pct = x.pct;
  const prof = volumeProfile(day), vw = x.atp > 0 ? x.atp : day.length ? vwap(day).at(-1) : NaN;
  const oiChg = x.prevOi > 0 && Number.isFinite(x.oi) ? (x.oi / x.prevOi - 1) * 100 : NaN, bu = oiBuildup(pct, oiChg);
  const sgn = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const sig = {
    vwap: Number.isFinite(vw) && Number.isFinite(price) ? { vote: sgn(price - vw), value: vw } : null,
    poc: prof ? { vote: sgn(price - prof.poc), value: prof.poc } : null,
    buy: prof ? { vote: prof.buyPct >= rules.buyLean ? 1 : prof.buyPct <= 100 - rules.buyLean ? -1 : 0, value: prof.buyPct } : null,
    oi: Number.isFinite(oiChg) ? { vote: bu && Math.abs(oiChg) >= rules.minOi ? bu.dir : 0, value: oiChg } : null,
    book: x.tbq > 0 && x.tsq > 0 ? { vote: x.tbq >= rules.book * x.tsq ? 1 : x.tsq >= rules.book * x.tbq ? -1 : 0, value: x.tbq / x.tsq } : null,
  };
  const dir = Math.abs(pct) >= rules.minMove ? sgn(pct) : 0, avail = Object.values(sig).filter(Boolean).length;
  const agree = dir ? Object.values(sig).filter(s => s && s.vote === dir).length : 0;
  const closed = day.length > 1 ? x.candles.slice(0, -1) : x.candles || []; // leave out the bar still forming
  const blocks = orderBlocks(closed, obRules), ob = dir ? nearestBlock(blocks, price, dir, obRules) : null;
  const obFit = ob ? (ob.status === 'in' ? 1 : ob.status === 'near' ? 2 / 3 : 0) : 0;
  const score = dir ? Math.round(100 * (0.5 * (avail ? agree / avail : 0) + 0.2 * Math.min(1, Math.abs(pct) / 3) + 0.15 * Math.min(1, (x.rvol || 0) / 2) + 0.15 * obFit)) : 0;
  return { sym: x.sym, dir, pct, price, score, agree, avail, sig, prof, vwap: vw, oiChg, buildup: bu, blocks, ob };
}

// ---------- options desk: Greeks, implied volatility, strategies, volatility, futures ----------
const npdf = (x) => Math.exp(-x * x / 2) / 2.5066282746310002;
const YEAR = 365 * 86400000;
// Close of trading on an expiry date ("2026-12-29"), and years left to it from t (zero or less once it has passed).
export const expiryTime = (expiry) => Date.parse(expiry + 'T15:30:00+05:30');
export const yearsLeft = (expiry, t) => (expiryTime(expiry) - t) / YEAR;
// Black-Scholes value and Greeks of one option, per unit of the underlying. T in years, v a fraction (0.14 = 14%).
// theta is the change in value per calendar day; vega the change for one point of IV (14% to 15%).
export function bsGreeks(S, K, T, v, call) {
  if (!(S > 0 && K > 0 && T > 0 && v > 0)) {
    const itm = call ? S > K : S < K;
    return { price: Math.max(0, call ? S - K : K - S), delta: itm ? (call ? 1 : -1) : 0, gamma: 0, theta: 0, vega: 0 };
  }
  const rt = Math.sqrt(T), sq = v * rt, d1 = (Math.log(S / K) + (RATE + v * v / 2) * T) / sq, d2 = d1 - sq, df = Math.exp(-RATE * T), pd = npdf(d1);
  const price = call ? S * ncdf(d1) - K * df * ncdf(d2) : K * df * ncdf(-d2) - S * ncdf(-d1);
  const thetaY = -S * pd * v / (2 * rt) + (call ? -RATE * K * df * ncdf(d2) : RATE * K * df * ncdf(-d2));
  return { price, delta: call ? ncdf(d1) : ncdf(d1) - 1, gamma: pd / (S * sq), theta: thetaY / 365, vega: S * pd * rt / 100 };
}
// The volatility (a fraction) at which Black-Scholes gives `price`; NaN when the price is at or below what the
// option is worth with no time value, or the inputs are missing.
export function impliedVol(price, S, K, T, call) {
  if (!(price > 0 && S > 0 && K > 0 && T > 0)) return NaN;
  const df = Math.exp(-RATE * T), floor = Math.max(0, call ? S - K * df : K * df - S);
  if (price <= floor + 1e-9 || bsPrice(S, K, T, 5, call) < price) return NaN;
  let lo = 0.001, hi = 5;
  for (let i = 0; i < 100 && hi - lo > 1e-7; i++) { const mid = (lo + hi) / 2; if (bsPrice(S, K, T, mid, call) > price) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

// ---- chain helpers ----
// Index of the strike nearest `spot` in rows sorted by strike.
export function atmIndex(rows, spot) {
  let ai = 0;
  rows.forEach((r, i) => { if (Math.abs(r.k - spot) < Math.abs(rows[ai].k - spot)) ai = i; });
  return ai;
}
const chainSpot = (ch) => (ch && ch.underlying > 0 ? ch.underlying : NaN);
const sortedRows = (ch) => [...((ch && ch.strikes) || [])].sort((a, b) => a.k - b.k);
// One side's IV in %: the chain's own figure, else implied from its last price.
export function sideIv(r, side, spot, T) {
  const iv = r[side + 'IV'];
  if (iv > 0) return iv;
  const v = impliedVol(r[side + 'Ltp'], spot, r.k, T, side === 'ce');
  return Number.isFinite(v) ? v * 100 : NaN;
}
// At-the-money straddle and IV of a chain: the strike nearest spot, its call and put prices, and their average IV in %.
export function atmStats(ch, now = Date.now()) {
  const rows = sortedRows(ch), spot = chainSpot(ch);
  if (!rows.length || !(spot > 0)) return null;
  const r = rows[atmIndex(rows, spot)], T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, now));
  const ivs = [sideIv(r, 'ce', spot, T), sideIv(r, 'pe', spot, T)].filter((x) => x > 0);
  const ce = r.ceLtp > 0 ? r.ceLtp : NaN, pe = r.peLtp > 0 ? r.peLtp : NaN;
  return { k: r.k, spot, ce, pe, straddle: ce + pe, iv: ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : NaN, days: T * 365, expiry: ch.expiry };
}
// One standard deviation of the underlying's move over `days` calendar days at `ivPct` (about a 68% chance of
// finishing inside, under the model).
export const expectedMove = (spot, ivPct, days) => spot * (ivPct / 100) * Math.sqrt(Math.max(0, days) / 365);
// IV across strikes. calls and puts: [[strike, IV %]]; otm: the out-of-the-money side at each strike (puts below spot,
// calls above), which is where the skew shows. rr25: IV of the 25-delta put minus the 25-delta call, in points
// (positive: downside protection costs more than upside).
export function ivSmile(ch, now = Date.now()) {
  const rows = sortedRows(ch), spot = chainSpot(ch);
  if (!rows.length || !(spot > 0)) return null;
  const T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, now)), calls = [], puts = [], otm = [];
  let p25 = null, c25 = null;
  for (const r of rows) {
    const ci = sideIv(r, 'ce', spot, T), pi = sideIv(r, 'pe', spot, T);
    if (ci > 0) calls.push([r.k, ci]);
    if (pi > 0) puts.push([r.k, pi]);
    const o = r.k < spot ? pi : ci;
    if (o > 0) otm.push([r.k, o]);
    if (r.k < spot && pi > 0) { const d = Math.abs(bsDelta(spot, r.k, T, pi / 100, false) + 0.25); if (!p25 || d < p25.d) p25 = { d, k: r.k, iv: pi }; }
    if (r.k > spot && ci > 0) { const d = Math.abs(bsDelta(spot, r.k, T, ci / 100, true) - 0.25); if (!c25 || d < c25.d) c25 = { d, k: r.k, iv: ci }; }
  }
  return { spot, calls, puts, otm, p25, c25, rr25: p25 && c25 ? p25.iv - c25.iv : NaN };
}
// Where a value sits in its own history: rank (0 at the lowest, 100 at the highest) and percentile (% of past values
// below it). values: the history, without the current value.
export function ivRank(values, now) {
  const v = (values || []).filter((x) => Number.isFinite(x) && x > 0);
  if (v.length < 2 || !(now > 0)) return null;
  const lo = Math.min(...v, now), hi = Math.max(...v, now);
  return { rank: hi > lo ? ((now - lo) / (hi - lo)) * 100 : 50, pct: (v.filter((x) => x < now).length / v.length) * 100, lo, hi, n: v.length };
}
// Annualised volatility (%) of daily closes over the last n returns; series: the same at every day with n behind it.
export function histVol(closes, n = 20) {
  const s = hvSeries(closes, n);
  return s.length ? s[s.length - 1] : NaN;
}
export function hvSeries(closes, n = 20) {
  const r = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  const out = [];
  for (let i = n; i <= r.length; i++) {
    const w = r.slice(i - n, i), m = mean(w), varc = w.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1);
    out.push(Math.sqrt(varc * 252) * 100);
  }
  return out;
}

// ---- strategies ----
// A leg: {type: 'CE' | 'PE' | 'FUT', side: 1 (buy) or -1 (sell), k: strike, expiry, lots, lot: units per lot,
// price: entry price per unit, iv: % used to price the option before expiry}. Quantities are lots × lot.
export const legQty = (l) => l.side * (l.lots || 0) * (l.lot || 1);
// Value per unit if the underlying were at S at time t; ivShift moves every leg's IV by that many points.
export function legValue(l, S, t, ivShift = 0) {
  const T = yearsLeft(l.expiry, t);
  if (l.type === 'FUT') return S * Math.exp(RATE * Math.max(0, T));
  const call = l.type === 'CE';
  if (!(T > 0)) return Math.max(0, call ? S - l.k : l.k - S);
  return bsPrice(S, l.k, T, Math.max(0.5, (l.iv || 15) + ivShift) / 100, call);
}
export const strategyPnl = (legs, S, t, ivShift = 0) => legs.reduce((a, l) => a + legQty(l) * (legValue(l, S, t, ivShift) - l.price), 0);
// The earliest expiry among the legs: the payoff "at expiry" is taken then (later legs still carry time value).
export const firstExpiry = (legs) => legs.map((l) => l.expiry).filter(Boolean).sort()[0] || null;
// Net Greeks in money: delta in units of the underlying, gamma per unit move, theta in ₹ per day, vega in ₹ per IV point.
export function strategyGreeks(legs, S, t, ivShift = 0) {
  const g = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const l of legs) {
    const q = legQty(l);
    if (l.type === 'FUT') { g.delta += q; continue; }
    const x = bsGreeks(S, l.k, Math.max(0, yearsLeft(l.expiry, t)), Math.max(0.5, (l.iv || 15) + ivShift) / 100, l.type === 'CE');
    g.delta += q * x.delta; g.gamma += q * x.gamma; g.theta += q * x.theta; g.vega += q * x.vega;
  }
  return g;
}
// P&L across underlying prices from lo to hi: at the first expiry, and at time t (now or a chosen later date).
export function payoffCurve(legs, { lo, hi, n = 200, t, ivShift = 0 }) {
  const tE = expiryTime(firstExpiry(legs)), xs = [], atExp = [], atT = [];
  for (let i = 0; i <= n; i++) {
    const S = lo + ((hi - lo) * i) / n;
    xs.push(S); atExp.push(strategyPnl(legs, S, tE)); atT.push(strategyPnl(legs, S, Math.min(t, tE), ivShift));
  }
  return { xs, atExp, atT };
}
// What a strategy can make or lose at the first expiry, where it breaks even, its chance of profit and its Greeks now.
// iv: the volatility (%) for the chance of profit, usually the at-the-money IV; the underlying is taken as lognormal.
export function strategyStats(legs, { spot, now = Date.now(), iv = 15 }) {
  const live = legs.filter((l) => l.lots > 0 && l.lot > 0 && Number.isFinite(l.price));
  if (!live.length || !(spot > 0)) return null;
  const exp = firstExpiry(live), tE = expiryTime(exp), f = (S) => strategyPnl(live, S, tE);
  const pts = new Set([0, spot]);
  for (const l of live) if (l.k > 0) pts.add(l.k);
  for (let i = 0; i <= 800; i++) pts.add(spot * (0.5 + i / 800));
  for (let i = 0; i <= 200; i++) pts.add(spot * 3 * (i / 200));
  const xs = [...pts].sort((a, b) => a - b), ys = xs.map(f);
  let maxP = -Infinity, maxL = Infinity;
  for (const y of ys) { maxP = Math.max(maxP, y); maxL = Math.min(maxL, y); }
  const slope = f(spot * 5) - f(spot * 4), eps = 1e-6 * Math.max(1, Math.abs(maxP), Math.abs(maxL));
  const breakevens = [];
  for (let i = 1; i < xs.length; i++) {
    const a = ys[i - 1], b = ys[i];
    if (a === 0 && i === 1) continue;
    if ((a < 0 && b >= 0) || (a > 0 && b <= 0)) {
      const x = b === 0 ? xs[i] : xs[i - 1] + ((xs[i] - xs[i - 1]) * a) / (a - b);
      if (!breakevens.length || x - breakevens[breakevens.length - 1] > spot * 1e-4) breakevens.push(x);
    }
  }
  // Chance of profit: probability mass of the price ranges between breakevens where the payoff is positive.
  const T = Math.max(1 / (365 * 24), yearsLeft(exp, now)), v = Math.max(0.5, iv) / 100, sd = v * Math.sqrt(T);
  const cdf = (x) => (x <= 0 ? 0 : x === Infinity ? 1 : ncdf((Math.log(x / spot) - (RATE - v * v / 2) * T) / sd));
  const bounds = [0, ...breakevens, Infinity];
  let pop = 0;
  for (let i = 1; i < bounds.length; i++) {
    const a = bounds[i - 1], b = bounds[i], mid = b === Infinity ? Math.max(a * 1.5, spot * 3) : (a + b) / 2;
    if (f(mid) > 0) pop += cdf(b) - cdf(a);
  }
  const net = live.filter((l) => l.type !== 'FUT').reduce((a, l) => a + legQty(l) * l.price, 0);
  return {
    expiry: exp, net, debit: net > 0, maxProfit: maxP, maxLoss: maxL, profitUnlimited: slope > eps, lossUnlimited: slope < -eps,
    breakevens, pop: pop * 100, greeks: strategyGreeks(live, spot, now), rr: maxL < 0 && slope >= -eps && slope <= eps ? maxP / -maxL : NaN,
  };
}
// Lots to trade: as many as the risk budget (capital × riskPct %) allows at the loss per lot, and as the capital
// allows at the margin per lot; the smaller wins.
export function sizeLots({ capital, riskPct, lossPerLot, marginPerLot }) {
  const budget = (capital * riskPct) / 100;
  const byRisk = lossPerLot > 0 ? Math.floor(budget / lossPerLot) : Infinity, byMargin = marginPerLot > 0 ? Math.floor(capital / marginPerLot) : Infinity;
  const lots = Math.min(byRisk, byMargin);
  return { budget, byRisk, byMargin, lots: Number.isFinite(lots) ? Math.max(0, lots) : 0, limit: !Number.isFinite(lots) ? '' : byRisk <= byMargin ? 'risk' : 'margin' };
}
// Ready-made strategies. Each leg: [side, type, offset], the offset in steps of w strikes from the money, where w
// follows the at-the-money straddle so wings sit a sensible distance away on any underlying.
export const STRATEGIES = [
  { id: 'long-call', name: 'Long call', view: 'Bullish', legs: [[1, 'CE', 0]] },
  { id: 'bull-call', name: 'Bull call spread', view: 'Bullish', legs: [[1, 'CE', 0], [-1, 'CE', 1]] },
  { id: 'bull-put', name: 'Bull put spread', view: 'Bullish', legs: [[-1, 'PE', 0], [1, 'PE', -1]] },
  { id: 'short-put', name: 'Short put', view: 'Bullish', legs: [[-1, 'PE', -1]] },
  { id: 'long-put', name: 'Long put', view: 'Bearish', legs: [[1, 'PE', 0]] },
  { id: 'bear-put', name: 'Bear put spread', view: 'Bearish', legs: [[1, 'PE', 0], [-1, 'PE', -1]] },
  { id: 'bear-call', name: 'Bear call spread', view: 'Bearish', legs: [[-1, 'CE', 0], [1, 'CE', 1]] },
  { id: 'short-call', name: 'Short call', view: 'Bearish', legs: [[-1, 'CE', 1]] },
  { id: 'short-straddle', name: 'Short straddle', view: 'Range-bound', legs: [[-1, 'CE', 0], [-1, 'PE', 0]] },
  { id: 'short-strangle', name: 'Short strangle', view: 'Range-bound', legs: [[-1, 'CE', 1], [-1, 'PE', -1]] },
  { id: 'iron-condor', name: 'Iron condor', view: 'Range-bound', legs: [[-1, 'CE', 1], [1, 'CE', 2], [-1, 'PE', -1], [1, 'PE', -2]] },
  { id: 'iron-fly', name: 'Iron butterfly', view: 'Range-bound', legs: [[-1, 'CE', 0], [-1, 'PE', 0], [1, 'CE', 1], [1, 'PE', -1]] },
  { id: 'long-straddle', name: 'Long straddle', view: 'Big move', legs: [[1, 'CE', 0], [1, 'PE', 0]] },
  { id: 'long-strangle', name: 'Long strangle', view: 'Big move', legs: [[1, 'CE', 1], [1, 'PE', -1]] },
];
// A leg at strike k from a chain, priced at its last price and IV (implied when the chain gives none).
export function chainLeg(ch, k, type, side, { lots = 1, lot = 1, now = Date.now() } = {}) {
  const rows = sortedRows(ch), spot = chainSpot(ch), r = rows.find((x) => x.k === k);
  if (type === 'FUT') return { type, side, k: null, expiry: ch.expiry, lots, lot, price: +(spot * Math.exp(RATE * Math.max(0, yearsLeft(ch.expiry, now)))).toFixed(2), iv: null };
  if (!r) return null;
  const p = type === 'CE' ? 'ce' : 'pe', T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, now)), iv = sideIv(r, p, spot, T);
  const price = r[p + 'Ltp'] > 0 ? r[p + 'Ltp'] : roundTick(bsPrice(spot, k, T, (iv > 0 ? iv : 15) / 100, type === 'CE'));
  return { type, side, k, expiry: ch.expiry, lots, lot, price, iv: iv > 0 ? +iv.toFixed(2) : null, key: r[p + 'Key'] || null };
}
// The legs of a ready-made strategy on a chain.
export function buildStrategy(id, ch, { lots = 1, lot = 1, now = Date.now() } = {}) {
  const st = STRATEGIES.find((s) => s.id === id), rows = sortedRows(ch), a = atmStats(ch, now);
  if (!st || !a) return [];
  const ai = atmIndex(rows, a.spot), gap = rows.length > 1 ? (rows[rows.length - 1].k - rows[0].k) / (rows.length - 1) : 1;
  const w = Math.max(1, Math.min(10, Math.round((Number.isFinite(a.straddle) ? a.straddle : a.spot * 0.01) / gap / 1.5)));
  return st.legs.map(([side, type, off]) => chainLeg(ch, rows[Math.max(0, Math.min(rows.length - 1, ai + off * w))].k, type, side, { lots, lot, now })).filter(Boolean);
}

// ---- gamma exposure (an estimate) ----
// Gamma by strike in ₹ per 1% move of the underlying, taking call OI as adding gamma and put OI as removing it: the
// usual convention, which assumes option sellers hold the other side of buyers. Positioning in India is not public by
// strike, so treat the levels as rough. mult turns the chain's OI into units (the lot size when OI is in contracts).
// flip: the price nearest spot where the total changes sign.
export function gammaExposure(ch, { now = Date.now(), mult = 1, span = 0.06 } = {}) {
  const rows = sortedRows(ch), spot = chainSpot(ch);
  if (!rows.length || !(spot > 0)) return null;
  const T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, now));
  const ivs = rows.map((r) => [sideIv(r, 'ce', spot, T), sideIv(r, 'pe', spot, T)]);
  const fill = (x, i) => (x > 0 ? x : ivs[i].find((y) => y > 0) || 15);
  const at = (S, r, i) => {
    const gc = bsGreeks(S, r.k, T, fill(ivs[i][0], i) / 100, true).gamma, gp = bsGreeks(S, r.k, T, fill(ivs[i][1], i) / 100, false).gamma;
    const m = S * S * 0.01 * mult;
    return [gc * (r.ceOI || 0) * m, -gp * (r.peOI || 0) * m];
  };
  const out = rows.map((r, i) => { const [c, p] = at(spot, r, i); return { k: r.k, call: c, put: p, net: c + p }; });
  const total = (S) => rows.reduce((a, r, i) => { const [c, p] = at(S, r, i); return a + c + p; }, 0);
  let flip = null, prev = null;
  for (let j = 0; j <= 240; j++) {
    const S = spot * (1 - span + (2 * span * j) / 240), g = total(S);
    if (prev && Math.sign(g) !== Math.sign(prev.g) && g !== 0) {
      const x = prev.S + ((S - prev.S) * prev.g) / (prev.g - g);
      if (!flip || Math.abs(x - spot) < Math.abs(flip - spot)) flip = x;
    }
    prev = { S, g };
  }
  // walls: the strike with the most call gamma at or above spot, and the most put gamma at or below it
  const byMax = (key, sgn, keep) => out.filter(keep).reduce((b, r) => (sgn * r[key] > sgn * (b ? b[key] : 0) ? r : b), null);
  const cw = byMax('call', 1, (r) => r.k >= spot), pw = byMax('put', -1, (r) => r.k <= spot);
  return { rows: out, net: out.reduce((a, r) => a + r.net, 0), flip, callWall: cw && cw.k, putWall: pw && pw.k, spot };
}

// ---- unusual options activity ----
// Contracts trading far out of line with the rest of their chain today. A contract counts when enough money changed
// hands (turnover ≥ minTurnover) and either its OI jumped (added ≥ oiJump × yesterday's OI, and at least 5% of the
// biggest OI on its side) or its volume is ≥ volX times the median of the ten strikes around it.
// Score out of 100: the OI jump (45, full at +150%), the volume multiple (35, full at 10x) and turnover (20, full at
// ₹10 crore). units: 'qty' when the chain reports OI and volume in units (Upstox), 'contracts' when in lots (NSE).
export const UOA_RULES = { oiJump: 0.5, volX: 4, minTurnover: 2e6, minScore: 40 };
export function unusualOptions(ch, { sym = '', lot = 1, units = 'qty', rules = UOA_RULES } = {}) {
  const rows = sortedRows(ch), spot = chainSpot(ch), mul = units === 'contracts' ? lot || 1 : 1, out = [];
  if (!rows.length) return out;
  for (const p of ['ce', 'pe']) {
    const maxOi = Math.max(0, ...rows.map((r) => r[p + 'OI'] || 0));
    rows.forEach((r, i) => {
      const vol = r[p + 'Vol'] || 0, ltp = r[p + 'Ltp'] || 0, oi = r[p + 'OI'] || 0, chg = r[p + 'Chg'] || 0;
      if (!(vol > 0 && ltp > 0)) return;
      const turnover = vol * ltp * mul;
      if (turnover < rules.minTurnover) return;
      const near = rows.slice(Math.max(0, i - 5), i + 6).filter((x) => x !== r).map((x) => x[p + 'Vol'] || 0).sort((a, b) => a - b);
      const med = near.length ? near[Math.floor(near.length / 2)] : 0, volX = med > 0 ? vol / med : 10;
      const prior = oi - chg, oiPct = prior > 0 ? chg / prior : chg > 0 ? 10 : 0;
      const jump = oiPct >= rules.oiJump && chg >= 0.05 * maxOi, spike = volX >= rules.volX;
      if (!jump && !spike) return;
      const score = Math.round(45 * Math.min(1, Math.max(0, oiPct) / 1.5) + 35 * Math.min(1, Math.log(Math.max(1, volX)) / Math.log(10)) + 20 * Math.min(1, Math.log10(Math.max(1, turnover / 1e6)) / 2));
      if (score < rules.minScore) return;
      const bu = oiBuildup(r[p + 'LtpChg'], chg);
      out.push({ sym: sym || ch.symbol, k: r.k, side: p === 'ce' ? 'CE' : 'PE', expiry: ch.expiry, ltp, ltpChg: r[p + 'LtpChg'], oi, chg, oiPct: oiPct * 100, vol, volX, turnover, score, jump, spike,
        buildup: bu ? bu.label : '', moneyness: spot > 0 ? ((r.k / spot) - 1) * 100 : NaN, spot });
    });
  }
  return out.sort((a, b) => b.score - a.score || b.turnover - a.turnover);
}

// ---- futures ----
// Basis (futures minus spot), the same in %, and annualised cost of carry over `days` to expiry.
export function carry(fut, spot, days) {
  if (!(fut > 0 && spot > 0)) return null;
  const basis = fut - spot, basisPct = (fut / spot - 1) * 100;
  return { basis, basisPct, annual: days > 0.5 ? (basisPct * 365) / days : NaN };
}
// Share of futures open interest already in later contracts: (next + far) / all, in %.
export const rolloverPct = (near, next, far = 0) => { const all = (near || 0) + (next || 0) + (far || 0); return all > 0 ? (((next || 0) + (far || 0)) / all) * 100 : NaN; };
// NSE participant-wise open interest, one day: {date, rows: {FII: {futIdxLong, futIdxShort, ...}, ...}}. Per participant:
// index futures long, short, long share (%) and net; index call and put positions net of writing.
export function participantView(day) {
  const out = {};
  for (const [who, r] of Object.entries((day && day.rows) || {})) {
    const L = r.futIdxLong || 0, Sh = r.futIdxShort || 0;
    out[who] = { long: L, short: Sh, longPct: L + Sh ? (L / (L + Sh)) * 100 : NaN, net: L - Sh, callNet: (r.ceIdxLong || 0) - (r.ceIdxShort || 0), putNet: (r.peIdxLong || 0) - (r.peIdxShort || 0), stkNet: (r.futStkLong || 0) - (r.futStkShort || 0) };
  }
  return out;
}

// ---- trade journal ----
// A trade: {id, date: '2026-12-10', time: '10:42', sym, setup, side: 'long' | 'short', qty, entry, exit, fees, pnl?, notes}.
// P&L is (exit − entry) × qty for a long, the reverse for a short, less fees; a pnl given on the trade wins.
export function tradePnl(t) {
  if (Number.isFinite(t.pnl)) return t.pnl;
  if (!Number.isFinite(t.entry) || !Number.isFinite(t.exit) || !(t.qty > 0)) return NaN;
  return (t.exit - t.entry) * t.qty * (t.side === 'short' ? -1 : 1) - (t.fees || 0);
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function journalStats(trades) {
  const done = trades.map((t) => ({ ...t, net: tradePnl(t) })).filter((t) => Number.isFinite(t.net)).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  const wins = done.filter((t) => t.net > 0), losses = done.filter((t) => t.net <= 0);
  const gw = wins.reduce((a, t) => a + t.net, 0), gl = -losses.reduce((a, t) => a + t.net, 0);
  let cum = 0, peak = 0, dd = 0;
  const curve = done.map((t) => { cum += t.net; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); return [t.date, cum, t]; });
  const group = (keyOf, order) => {
    const m = new Map();
    for (const t of done) { const k = keyOf(t); if (k == null || k === '') continue; const g = m.get(k) || { key: k, n: 0, wins: 0, net: 0 }; g.n++; g.net += t.net; if (t.net > 0) g.wins++; m.set(k, g); }
    const list = [...m.values()].map((g) => ({ ...g, winRate: (g.wins / g.n) * 100 }));
    return order ? list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : list.sort((a, b) => b.n - a.n || b.net - a.net);
  };
  const dow = (t) => WEEKDAYS[new Date(t.date + 'T00:00:00Z').getUTCDay()];
  const hour = (t) => (/^\d{1,2}:/.test(t.time || '') ? String(t.time).padStart(5, '0').slice(0, 2) + ':00' : null);
  return {
    n: done.length, wins: wins.length, losses: losses.length, winRate: done.length ? (wins.length / done.length) * 100 : NaN, net: gw - gl,
    avgWin: wins.length ? gw / wins.length : NaN, avgLoss: losses.length ? -gl / losses.length : NaN,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? Infinity : NaN, expectancy: done.length ? (gw - gl) / done.length : NaN, maxDrawdown: dd, curve,
    bySetup: group((t) => t.setup || 'No setup'), byDay: group(dow, WEEKDAYS), byHour: group(hour, null).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

// ---------- treemap ----------
// Squarified treemap. items: [{value, ...}] -> same items with x, y, w, h.
export function squarify(items, x, y, w, h) {
  const total = items.reduce((s, i) => s + Math.max(i.value, 0), 0);
  if (!total || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const nodes = items.map(i => ({ ...i, area: Math.max(i.value, 0) * scale })).filter(i => i.area > 0).sort((a, b) => b.area - a.area);
  const out = [];
  let rect = { x, y, w, h }, row = [], k = 0;
  const worst = (r, side) => {
    const s = r.reduce((a, n) => a + n.area, 0);
    let mx = 0, mn = Infinity;
    for (const n of r) { mx = Math.max(mx, n.area); mn = Math.min(mn, n.area); }
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const place = (r) => {
    const s = r.reduce((a, n) => a + n.area, 0);
    if (rect.w >= rect.h) {
      const cw = s / rect.h; let yy = rect.y;
      for (const n of r) { const hh = n.area / cw; out.push({ ...n, x: rect.x, y: yy, w: cw, h: hh }); yy += hh; }
      rect = { x: rect.x + cw, y: rect.y, w: rect.w - cw, h: rect.h };
    } else {
      const rh = s / rect.w; let xx = rect.x;
      for (const n of r) { const ww = n.area / rh; out.push({ ...n, x: xx, y: rect.y, w: ww, h: rh }); xx += ww; }
      rect = { x: rect.x, y: rect.y + rh, w: rect.w, h: rect.h - rh };
    }
  };
  while (k < nodes.length) {
    const side = Math.min(rect.w, rect.h), n = nodes[k];
    if (!row.length || worst([...row, n], side) <= worst(row, side)) { row.push(n); k++; }
    else { place(row); row = []; }
  }
  if (row.length) place(row);
  return out;
}

// ---------- formatting helpers (also used by the alert bot) ----------
// Indian digit grouping with min to max decimals. Making a number formatter is slow, so each one is made once.
const NF = new Map();
export function nf(min, max = min) {
  const k = min * 32 + max;
  let f = NF.get(k);
  if (!f) NF.set(k, (f = new Intl.NumberFormat('en-IN', { minimumFractionDigits: min, maximumFractionDigits: max })));
  return f;
}
export function fmt(x, d = 2) {
  if (!Number.isFinite(x)) return '–';
  const ax = Math.abs(x);
  const dd = ax >= 1000 ? Math.min(d, 2) : ax >= 1 ? d : ax >= 0.01 ? 4 : 6;
  return nf(dd).format(x);
}
// A whole score with its sign: +42, −17, 0.
export const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
export function pctStr(x, d = 2) {
  if (!Number.isFinite(x)) return '–';
  return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%';
}

// ---------- index movers ----------
// Index points each member adds today: previous index close x weight x the member's % move. NSE's free-float weights
// are not in the free data, so the weights listed in universe.json (in %) are refitted to the last `sessions` daily
// moves: least squares with no negative weights, pulled towards the listed ones. The fit leaves out the latest bar
// (today's, while the market is open) and is used only when it explains the index well (R² of 0.97 or more).
export function fitIndexWeights(indexCandles, memberCandles, listed, { sessions = 90, pull = 0.1 } = {}) {
  const syms = Object.keys(listed || {}).filter((s) => (memberCandles[s] || []).length > 2);
  const ix = indexCandles || [];
  if (!syms.length || ix.length < 32) return null;
  const close = (c) => new Map(c.map((x) => [istDateKey(x[T]), x[C]]));
  const im = close(ix), mm = syms.map((s) => close(memberCandles[s]));
  const days = ix.slice(0, -1).map((x) => istDateKey(x[T]));
  const X = [], y = [];
  for (let i = days.length - 1; i > 0 && X.length < sessions; i--) {
    const d = days[i], p = days[i - 1], row = [];
    let ok = true;
    for (const m of mm) { const a = m.get(d), b = m.get(p); if (!(a > 0 && b > 0)) { ok = false; break; } row.push(a / b - 1); }
    if (ok) { X.push(row); y.push(im.get(d) / im.get(p) - 1); }
  }
  const n = syms.length, tot = syms.reduce((s, k) => s + listed[k], 0) || 1, w0 = syms.map((k) => listed[k] / tot);
  if (X.length < Math.max(30, Math.min(n, 60))) return null;
  const G = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n);
  for (let t = 0; t < X.length; t++) for (let i = 0; i < n; i++) { const xi = X[t][i]; b[i] += xi * y[t]; for (let j = 0; j < n; j++) G[i][j] += xi * X[t][j]; }
  const md = G.reduce((s, r, i) => s + r[i], 0) / n;
  for (let i = 0; i < n; i++) { G[i][i] += pull * md; b[i] += pull * md * w0[i]; }
  const w = Float64Array.from(w0);
  for (let s = 0; s < 300; s++) for (let i = 0; i < n; i++) { let g = b[i]; for (let j = 0; j < n; j++) g -= G[i][j] * w[j]; w[i] = Math.max(0, w[i] + g / G[i][i]); }
  let se = 0, sa = 0;
  for (let t = 0; t < X.length; t++) { let e = 0; for (let j = 0; j < n; j++) e += X[t][j] * w[j]; se += (e - y[t]) ** 2; sa += y[t] ** 2; }
  return { weights: Object.fromEntries(syms.map((k, j) => [k, w[j]])), r2: sa ? 1 - se / sa : 0, n: X.length };
}
// The listed weights as fractions, or the fitted ones when the fit is good.
export function indexWeights(indexCandles, memberCandles, listed, opts) {
  const fit = fitIndexWeights(indexCandles, memberCandles, listed, opts);
  if (fit && fit.r2 >= 0.97) return { weights: fit.weights, fitted: true, r2: fit.r2, n: fit.n };
  const tot = Object.values(listed || {}).reduce((s, x) => s + x, 0) || 1;
  return { weights: Object.fromEntries(Object.entries(listed || {}).map(([k, v]) => [k, v / tot])), fitted: false, r2: fit ? fit.r2 : null, n: fit ? fit.n : 0 };
}
// rows: one per member with a price, highest points first; est: their total, against the index's actual change.
export function indexMovers(indexCandles, snaps, weights) {
  const ix = snapshot('index', indexCandles);
  if (!ix) return null;
  const rows = [];
  for (const [sym, w] of Object.entries(weights || {})) {
    const s = snaps[sym];
    if (s && Number.isFinite(s.pct)) rows.push({ sym, w, pct: s.pct, pts: ix.prevClose * w * s.pct / 100 });
  }
  rows.sort((a, b) => b.pts - a.pts);
  return { prev: ix.prevClose, close: ix.price, chg: ix.chg, pct: ix.pct, t: ix.t, est: rows.reduce((s, r) => s + r.pts, 0), rows, members: Object.keys(weights || {}).length };
}

// ---------- a stock's price trend from daily candles ----------
// Today's move, 5- and 20-session changes, position against the 20-day average and volume against usual.
export function stockTrend(c, now = Date.now()) {
  const s = snapshot('', c, now);
  if (!s) return null;
  const n = c.length, back = (k) => (n > k ? (c[n - 1][C] / c[n - 1 - k][C] - 1) * 100 : NaN);
  const last20 = c.slice(-20).map((x) => x[C]), sma20 = n >= 20 ? mean(last20) : NaN;
  return { price: s.price, pct: s.pct, p5: back(5), p20: back(20), vsSma20: Number.isFinite(sma20) ? (s.price / sma20 - 1) * 100 : NaN, rvol: s.rvol, closes: last20, t: s.t };
}

// ---------- market news (lib/news.js collects it) ----------
// From 08:00 IST on a weekday the day's news is everything since the previous session's close (15:30 the weekday
// before); before that, and at weekends, it is still the last weekday's. Holidays are not modelled.
export function newsWindow(now = Date.now()) {
  const DAY = 86400000;
  const p = istParts(now), wd = (ms) => new Date(ms).getUTCDay(), weekday = (ms) => wd(ms) >= 1 && wd(ms) <= 5;
  let day = Date.UTC(p.y, p.m - 1, p.d);
  if (!(weekday(day) && p.min >= 8 * 60)) do day -= DAY; while (!weekday(day));
  let prev = day;
  do prev -= DAY; while (!weekday(prev));
  return { day: new Date(day).toISOString().slice(0, 10), since: prev - IST + (15 * 60 + 30) * 60000 };
}
// Effects are the headline readings (public/js/headlines.js): [{symbol, tone, strength, reason}]. A stock's score adds
// +strength for each positive reading and -strength for each negative one; its tone and reason come from its strongest
// reading on that side (or, for a neutral stock, its latest neutral reading with a reason).
export function newsSummary(items) {
  const by = new Map();
  for (const it of items) {
    const effects = it.read ? it.read : (it.syms || []).map((s) => ({ symbol: s, tone: null, strength: 0, reason: '' }));
    for (const e of effects) {
      if (e.symbol === 'MARKET') continue;
      let s = by.get(e.symbol);
      if (!s) by.set(e.symbol, s = { sym: e.symbol, items: [], pos: 0, neg: 0, neutral: 0, read: 0, at: 0, best: { 1: null, '-1': null } });
      if (!s.items.includes(it.id)) s.items.push(it.id);
      s.at = Math.max(s.at, it.at || 0);
      if (!e.tone) continue;
      s.read++;
      const sign = e.tone === 'positive' ? 1 : e.tone === 'negative' ? -1 : 0;
      if (!sign) { s.neutral++; if (e.reason && (!s.note || (it.at || 0) > s.note.at)) s.note = { reason: e.reason, at: it.at || 0 }; continue; }
      if (sign > 0) s.pos += e.strength; else s.neg += e.strength;
      const b = s.best[sign];
      if (!b || e.strength > b.strength || (e.strength === b.strength && (it.at || 0) > b.at)) s.best[sign] = { strength: e.strength, reason: e.reason, at: it.at || 0, id: it.id };
    }
  }
  return [...by.values()].map((s) => {
    const score = s.pos - s.neg, side = score > 0 ? 1 : score < 0 ? -1 : 0;
    const tone = !s.read ? null : side > 0 ? 'positive' : side < 0 ? 'negative' : s.pos ? 'mixed' : 'neutral';
    const both = !side && s.best[1] && s.best[-1];
    const best = side ? s.best[side] : both ? (s.best[1].strength >= s.best[-1].strength ? s.best[1] : s.best[-1]) : null;
    const lc = (x) => x.charAt(0).toLowerCase() + x.slice(1);
    const reason = both && s.best[1].reason && s.best[-1].reason ? `${s.best[1].reason}, but ${lc(s.best[-1].reason)}` : best ? best.reason : s.note ? s.note.reason : '';
    return { sym: s.sym, n: s.items.length, items: s.items, score, pos: s.pos, neg: s.neg, tone, strength: best ? best.strength : 0, reason, at: s.at };
  }).sort((a, b) => Math.abs(b.score) - Math.abs(a.score) || b.n - a.n || b.at - a.at);
}


// ---------- star pick ----------
// A Stock pick becomes a star pick when the market around it agrees too. Each check was chosen by replaying every Stock
// pick from 22 Oct to 9 Dec 2026 (node backtest.js --stocks) and keeping the ones that separated winners from losers
// in both halves of the period; see README. None of this makes a trade safe: star picks lost about four times in ten.
//   nifty: Nifty 50's sentiment at least this far the trade's way      breadth: Nifty 50 members up minus down, as a
//   share of those moving, at least this far the trade's way (0.3: about 65% moving with the trade)
//   sector: the stock's sector average % move at least this far the trade's way
//   rvol: the stock's volume against usual for the time of day           entryTo: the last IST minute for a star
export const STAR_RULES = { nifty: 20, breadth: 0.3, sector: 0.5, rvol: 1.5, entryTo: 10 * 60 + 30 };
const hhmmOf = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// The checks the backtest can replay. x: {dir, niftyScore, niftyBreadth (−1..1), sectorAvg (%), rvol, minute (IST)}.
// A missing number fails its check.
export function starChecks(x, rules = STAR_RULES) {
  const d = x.dir, ok = (v, min) => Number.isFinite(v) && v >= min;
  const share = Number.isFinite(x.niftyBreadth) ? Math.round(((1 + d * x.niftyBreadth) / 2) * 100) : NaN;
  const checks = [
    { key: 'nifty', label: `Nifty 50 sentiment ${d > 0 ? '+' : '−'}${rules.nifty} or more ${d > 0 ? 'up' : 'down'}`, ok: ok(d * x.niftyScore, rules.nifty), detail: Number.isFinite(x.niftyScore) ? signed(x.niftyScore) : 'n/a' },
    { key: 'breadth', label: `${Math.round(((1 + rules.breadth) / 2) * 100)}%+ of Nifty 50 stocks ${d > 0 ? 'rising' : 'falling'}`, ok: ok(d * x.niftyBreadth, rules.breadth), detail: Number.isFinite(share) ? `${share}%` : 'n/a' },
    { key: 'sector', label: `Its sector ${d > 0 ? 'up' : 'down'} ${rules.sector}% or more`, ok: ok(d * x.sectorAvg, rules.sector), detail: Number.isFinite(x.sectorAvg) ? pctStr(x.sectorAvg) : 'n/a' },
    { key: 'rvol', label: `Volume ${rules.rvol}× usual or more`, ok: ok(x.rvol, rules.rvol), detail: Number.isFinite(x.rvol) ? `${x.rvol.toFixed(1)}×` : 'n/a' },
    { key: 'time', label: `Entry by ${hhmmOf(rules.entryTo)} IST`, ok: Number.isFinite(x.minute) && x.minute <= rules.entryTo, detail: Number.isFinite(x.minute) ? hhmmOf(x.minute) : 'n/a' },
  ];
  return { checks, pass: checks.every((c) => c.ok), passed: checks.filter((c) => c.ok).length };
}
// Live checks the backtest cannot replay (past OI, order books and news are not freely available), so a star needs
// none of them against it; one that is unknown does not count. x: {dir, fut: futures build-up {dir, label} or null,
// optFlow: the option's own build-up fit (optionPicks parts.flow: 1 long build-up ... 0 short build-up, 0.5 unknown),
// shift: OI shift near the money (parts.shiftFit, 0..1), news: the stock's news tone or null, book: bids ÷ offers}.
export function starConfirms(x) {
  const d = x.dir, st = (v) => (v == null ? 'na' : v ? 'ok' : 'no');
  const fut = x.fut ? x.fut.dir === d : null;
  const opt = Number.isFinite(x.optFlow) && x.optFlow !== 0.5 ? x.optFlow >= 0.8 ? true : x.optFlow <= 0.3 ? false : null : null;
  const shift = Number.isFinite(x.shift) ? (x.shift >= 0.6 ? true : x.shift <= 0.4 ? false : null) : null;
  const news = x.news === 'positive' ? d > 0 : x.news === 'negative' ? d < 0 : null;
  const book = Number.isFinite(x.book) && x.book > 0 ? (d * Math.log(x.book) >= Math.log(1.2) ? true : d * Math.log(x.book) <= -Math.log(1.2) ? false : null) : null;
  const list = [
    { key: 'fut', label: 'Futures build-up', state: st(fut), detail: x.fut ? x.fut.label : 'flat or not loaded' },
    { key: 'opt', label: "The option's own build-up", state: st(opt), detail: opt == null ? 'flat or unknown' : opt ? 'premium rising' : 'premium falling' },
    { key: 'shift', label: 'OI shift near the money', state: st(shift), detail: shift == null ? 'mixed or unknown' : shift === (d > 0) ? 'put OI building faster' : 'call OI building faster' },
    { key: 'news', label: "Today's news", state: st(news), detail: x.news ? `${x.news} reading` : 'no headline' },
    { key: 'book', label: 'Bids against offers', state: st(book), detail: Number.isFinite(x.book) && x.book > 0 ? (x.book >= 1 ? `bids ${x.book.toFixed(2)}×` : `offers ${(1 / x.book).toFixed(2)}×`) : 'not loaded' },
  ];
  return { list, against: list.filter((c) => c.state === 'no').length, agree: list.filter((c) => c.state === 'ok').length, known: list.filter((c) => c.state !== 'na').length };
}
// Ranks star picks (it decides the order, not whether a pick is a star): half the option's own pick score, the rest
// from how strongly the market, sector, volume and the live checks lean the trade's way. Out of 100.
export function starScore(q, x, conf) {
  const d = q.dir, f = (v, full) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v / full)) : 0);
  const live = conf && conf.known ? conf.agree / conf.known : 0.5;
  return Math.round(0.5 * q.score + 15 * f(d * x.niftyScore, 60) + 10 * f(d * x.niftyBreadth, 0.6) + 10 * f(d * x.sectorAvg, 1.5) + 5 * f(x.rvol, 3) + 10 * live);
}

// ---------- Book picks: setups taken from well-known trading books ----------
// Each setup is a plain rule built on an idea a book teaches (the idea, not the book's text), run on the same candles
// as the rest of the app, so the live screen and its backtest (node backtest.js --books) share this code.
//   pullback  Murphy, Technical Analysis of the Financial Markets: trade with the trend. In an uptrend (price and the
//             20-day EMA above a rising 50-day EMA) buy a dip to the 20-day EMA once it turns back up; mirror in a
//             downtrend.
//   breakout  Murphy; Schwager, Market Wizards: a close beyond the 20-day high or low, on volume at least 1.5 times
//             the 20-day average, in the half of the day's range the break points to.
//   range     Natenberg, Option Volatility and Pricing; McMillan, Options as a Strategic Investment: volatility
//             returns to its average, so a quiet, flat 20-day range tends to end in a bigger move. Traded by buying a
//             straddle, and only when options are not already priced for that move. (Selling options in a quiet
//             range is the trade it rules out: in the backtest such stocks left their usual range more often.)
//   value80   Dalton, Mind Over Markets: an open outside the previous session's value area that is accepted back
//             inside for two straight half-hours tends to cross to the other side of it (the "80% rule").
// Stops, targets and sizing follow the risk chapters of Zerodha Varsity and Douglas, Trading in the Zone: the stop
// is set before entry, the target is twice the risk, and a full loss is a fixed share of capital.
// The option structure follows McMillan and Natenberg (buy options when they are cheap against the stock's own
// volatility, sell them when they are rich, spread them in between; a squeeze is a bet on volatility itself) and the expiry Passarelli, Trading Options
// Greeks (buyers stay clear of the last three weeks, when time decay is fastest).
//   look: bars for the 20-day high, low, range and average volume   volX: breakout volume against that average
//   touch: how near the 20-day EMA a dip must reach, in ATRs        stretch: how far past it the close may be, in ATRs
//   slope: bars over which the 50-day EMA must rise (or fall)       minRisk / maxRisk: the stop's distance, in ATRs
//   targetR: target in risks                                         hold: sessions a swing trade is held at most
//   rangeAtr: the widest 20-day range that counts as quiet, in ATRs  rangeMid: share of the range around its middle
//   flat: how far the 20-day EMA may drift over `slope` bars, in ATRs, for a range
//   chase: how far price may be from the signal close at entry, in ATRs (further: the trade is missed)
//   vaPeriods: half-hours price must close back inside value        vaEntryTo: last IST minute for a value80 entry
//   minRR: the least reward to risk for a value80 trade
//   rich / cheap: IV against 20-day historical volatility for "rich" or "cheap" options; rankRich / rankCheap: the
//   same from the IV rank when enough IV history is kept
//   buyDays / sellDays / dayDays: least calendar days to expiry when buying, selling, or trading within the day
export const BOOK_RULES = {
  look: 20, volX: 1.5, touch: 0.25, stretch: 1, slope: 10, minRisk: 1, maxRisk: 3, targetR: 2, hold: 10,
  rangeAtr: 4.5, rangeMid: 0.6, flat: 0.5, chase: 0.5, vaPeriods: 2, vaEntryTo: 13 * 60 + 15, minRR: 1,
  rich: 1.25, cheap: 0.9, rankRich: 70, rankCheap: 25, buyDays: 21, sellDays: 7, dayDays: 2,
};
export const BOOK_SETUPS = {
  pullback: { name: 'Trend pullback', book: 'Technical Analysis of the Financial Markets', author: 'John Murphy', kind: 'swing' },
  breakout: { name: 'Volume breakout', book: 'Market Wizards; Technical Analysis of the Financial Markets', author: 'Jack Schwager; John Murphy', kind: 'swing' },
  range: { name: 'Quiet range squeeze', book: 'Option Volatility and Pricing; Options as a Strategic Investment', author: 'Sheldon Natenberg; Lawrence McMillan', kind: 'swing' },
  value80: { name: 'Value area 80% rule', book: 'Mind Over Markets', author: 'James Dalton', kind: 'intraday' },
};
// The trend of an index or stock from its daily candles: 1 up (close and 20-day EMA above the 50-day), −1 down, 0 neither.
export function dailyTrend(c) {
  const n = c ? c.length : 0;
  if (n < 50) return 0;
  const cl = c.map((x) => x[C]), e20 = ema(cl, 20)[n - 1], e50 = ema(cl, 50)[n - 1], x = cl[n - 1];
  return x > e50 && e20 > e50 ? 1 : x < e50 && e20 < e50 ? -1 : 0;
}
// The daily setups on the last bar of c (daily candles, oldest first, the last one complete). Each:
// {id, dir (1, −1, or 0 for a range), entry (that close), stop, target, risk, atr, strength (0..1), why}; a range has
// lo and hi in place of stop and target.
export function bookDaily(c, r = BOOK_RULES) {
  const n = c ? c.length : 0, out = [];
  if (n < 50 + r.slope) return out;
  const cl = c.map((x) => x[C]), e20 = ema(cl, 20), e50 = ema(cl, 50), a14 = atr(c, 14);
  const i = n - 1, x = c[i], a = a14[i];
  if (!(a > 0) || !Number.isFinite(e50[i - r.slope]) || !Number.isFinite(e20[i - r.slope])) return out;
  const levels = (dir, stopAt) => {
    const risk = Math.min(r.maxRisk * a, Math.max(r.minRisk * a, dir * (x[C] - stopAt)));
    return { entry: x[C], stop: x[C] - dir * risk, target: x[C] + dir * r.targetR * risk, risk, atr: a };
  };
  for (const dir of [1, -1]) {
    // pullback
    if (dir * (e20[i] - e50[i]) > 0 && dir * (x[C] - e50[i]) > 0 && dir * (e50[i] - e50[i - r.slope]) > 0) {
      let touched = false, ext = dir > 0 ? Infinity : -Infinity;
      for (let j = i - 2; j <= i; j++) {
        if (dir > 0 ? c[j][L] <= e20[j] + r.touch * a14[j] : c[j][H] >= e20[j] - r.touch * a14[j]) touched = true;
        ext = dir > 0 ? Math.min(ext, c[j][L]) : Math.max(ext, c[j][H]);
      }
      if (touched && dir * (x[C] - c[i - 1][C]) > 0 && dir * (x[C] - x[O]) > 0 && dir * (x[C] - e20[i]) > 0 && Math.abs(x[C] - e20[i]) <= r.stretch * a) {
        out.push({ id: 'pullback', dir, ...levels(dir, ext - dir * 0.5 * a), strength: clamp(Math.abs(e20[i] - e50[i]) / (2 * a), 0, 1),
          why: `${dir > 0 ? 'Up' : 'Down'}trend: 20-day EMA ${fmt(e20[i])} ${dir > 0 ? 'above' : 'below'} the 50-day ${fmt(e50[i])}; dipped to the 20-day and closed back ${dir > 0 ? 'up' : 'down'}` });
      }
    }
  }
  // breakout
  let hi = -Infinity, lo = Infinity, vol = 0;
  for (let j = i - r.look; j < i; j++) { hi = Math.max(hi, c[j][H]); lo = Math.min(lo, c[j][L]); vol += c[j][V]; }
  const avgVol = vol / r.look, volX = avgVol > 0 ? x[V] / avgVol : NaN, pos = x[H] > x[L] ? (x[C] - x[L]) / (x[H] - x[L]) : 0.5;
  for (const dir of [1, -1]) {
    const level = dir > 0 ? hi : lo;
    if (dir * (x[C] - level) > 0 && volX >= r.volX && (dir > 0 ? pos >= 0.5 : pos <= 0.5)) {
      out.push({ id: 'breakout', dir, ...levels(dir, level - dir * 0.5 * a), strength: clamp((volX - 1) / 2, 0, 1), level, volX,
        why: `Closed ${dir > 0 ? 'above the 20-day high' : 'below the 20-day low'} of ${fmt(level)} on ${volX.toFixed(1)}× its usual volume` });
    }
  }
  // range
  let rh = -Infinity, rl = Infinity;
  for (let j = i - r.look + 1; j <= i; j++) { rh = Math.max(rh, c[j][H]); rl = Math.min(rl, c[j][L]); }
  const width = rh - rl, mid = (rh + rl) / 2;
  if (width <= r.rangeAtr * a && Math.abs(x[C] - mid) <= (r.rangeMid * width) / 2 && Math.abs(e20[i] - e20[i - r.slope]) <= r.flat * a) {
    out.push({ id: 'range', dir: 0, entry: x[C], lo: rl, hi: rh, risk: NaN, atr: a, strength: clamp(1.3 - width / (r.rangeAtr * a), 0, 1),
      why: `20-day range ${fmt(rl)} to ${fmt(rh)}, only ${(width / a).toFixed(1)} times the daily ATR, with a flat 20-day EMA` });
  }
  return out;
}
// Dalton's 80% rule on 5-minute bars: prev, the previous session's bars; today, today's complete bars so far.
// Half-hours run from 09:15. Returns the first entry today, or null:
// {id: 'value80', dir, entry, at (time of entry), stop (the day's extreme outside value so far), target (the far
// edge of value), risk, rr, vaLo, vaHi, poc, opened: 'above' | 'below', strength}.
export function valueArea80(prev, today, r = BOOK_RULES) {
  if (!prev || !today || prev.length < 12 || today.length < 6 * r.vaPeriods) return null;
  const vp = volumeProfile(prev);
  if (!vp) return null;
  const open = today[0][O], above = open > vp.vaHi, below = open < vp.vaLo;
  if (!above && !below) return null;
  const halves = [];
  for (const x of today) {
    const m = istParts(x[T]).min;
    if (m < SESSION_OPEN || m >= SESSION_CLOSE) continue;
    const k = Math.floor((m - SESSION_OPEN) / 30);
    (halves[k] ||= []).push(x);
  }
  let run = 0, ext = above ? -Infinity : Infinity;
  for (let k = 0; k < halves.length; k++) {
    const h = halves[k];
    if (!h || h.length < 6) break; // a gap, or the half-hour still forming
    for (const x of h) ext = above ? Math.max(ext, x[H]) : Math.min(ext, x[L]);
    const close = h[h.length - 1][C], endMin = SESSION_OPEN + (k + 1) * 30;
    run = close >= vp.vaLo && close <= vp.vaHi ? run + 1 : 0;
    if (run < r.vaPeriods) continue;
    if (endMin > r.vaEntryTo) return null;
    const dir = above ? -1 : 1, target = above ? vp.vaLo : vp.vaHi, risk = Math.abs(ext - close), reward = Math.abs(target - close), rr = risk > 0 ? reward / risk : NaN;
    if (!(rr >= r.minRR)) return null;
    return { id: 'value80', dir, entry: close, at: h[h.length - 1][T] + 300000, stop: ext, target, risk, rr, vaLo: vp.vaLo, vaHi: vp.vaHi, poc: vp.poc, opened: above ? 'above' : 'below', strength: clamp(rr / 3, 0, 1),
      why: `Opened ${above ? 'above' : 'below'} yesterday's value area (${fmt(vp.vaLo)} to ${fmt(vp.vaHi)}) and closed back inside it for ${r.vaPeriods} half-hours` };
  }
  return null;
}
// Options rich or cheap: IV against the stock's 20-day historical volatility, and the IV rank when one is known.
export function volRegime(iv, hv, rank = null, r = BOOK_RULES) {
  if (!(iv > 0) || !(hv > 0)) return { key: 'unknown', ratio: NaN, rank: null };
  const ratio = iv / hv, rk = Number.isFinite(rank) ? rank : null;
  const key = ratio >= r.rich || (rk != null && rk >= r.rankRich && ratio >= 1.05) ? 'rich'
    : ratio <= r.cheap || (rk != null && rk <= r.rankCheap && ratio <= 1.1) ? 'cheap' : 'fair';
  return { key, ratio, rank: rk };
}
// The option structure for a setup: an id from STRATEGIES, or null for no trade (a squeeze when options are rich:
// the move is already in the price). Within the day only the move matters, so value80 buys the at-the-money option.
export const CREDIT = ['bull-put', 'bear-call', 'iron-condor'];
export function bookStructure(setup, vol) {
  const k = vol ? vol.key : 'unknown';
  if (setup.id === 'value80') return setup.dir > 0 ? 'long-call' : 'long-put';
  if (!setup.dir) return k === 'rich' ? null : 'long-straddle';
  const bull = setup.dir > 0;
  if (k === 'cheap') return bull ? 'long-call' : 'long-put';
  if (k === 'rich') return bull ? 'bull-put' : 'bear-call';
  return bull ? 'bull-call' : 'bear-put';
}
// The expiry to trade: the nearest with at least buyDays (buying), sellDays (selling) or dayDays (within the day) left.
export function bookExpiry(expiries, structure, setup, now = Date.now(), r = BOOK_RULES) {
  const need = setup.id === 'value80' ? r.dayDays : CREDIT.includes(structure) ? r.sellDays : r.buyDays;
  const list = [...new Set(expiries || [])].filter((e) => expiryTime(e) > now).sort();
  return list.find((e) => (expiryTime(e) - now) / 86400000 >= need) || list[list.length - 1] || null;
}
// The legs of a book structure on a chain (one lot each). Spreads put their sold strike where the setup says the move
// should stop: a debit spread sells at the target, a credit spread at the stop; an iron condor sells just outside one
// expected move (from the chain's IV) each way. Wings sit a straddle-sized step further out. A straddle buys the
// at-the-money call and put.
export function bookLegs(structure, ch, setup, { lot = 1, now = Date.now() } = {}) {
  const rows = sortedRows(ch), a = atmStats(ch, now);
  if (!a || rows.length < 3) return [];
  const ks = rows.map((x) => x.k), spot = a.spot, atmI = atmIndex(rows, spot);
  const gap = (ks[ks.length - 1] - ks[0]) / (ks.length - 1);
  const w = Math.max(1, Math.min(10, Math.round((Number.isFinite(a.straddle) ? a.straddle : spot * 0.04) / gap / 1.5)));
  const at = (i) => ks[Math.max(0, Math.min(ks.length - 1, i))];
  const above = (p) => { const i = ks.findIndex((k) => k >= p); return i < 0 ? ks.length - 1 : i; };
  const below = (p) => { for (let i = ks.length - 1; i >= 0; i--) if (ks[i] <= p) return i; return 0; };
  const leg = (i, type, side) => chainLeg(ch, at(i), type, side, { lots: 1, lot, now });
  let legs;
  switch (structure) {
    case 'long-call': legs = [leg(atmI, 'CE', 1)]; break;
    case 'long-put': legs = [leg(atmI, 'PE', 1)]; break;
    case 'long-straddle': legs = [leg(atmI, 'CE', 1), leg(atmI, 'PE', 1)]; break;
    case 'bull-call': legs = [leg(atmI, 'CE', 1), leg(Math.max(above(setup.target), atmI + 1), 'CE', -1)]; break;
    case 'bear-put': legs = [leg(atmI, 'PE', 1), leg(Math.min(below(setup.target), atmI - 1), 'PE', -1)]; break;
    case 'bull-put': { const s = Math.min(below(setup.stop), atmI - 1); legs = [leg(s, 'PE', -1), leg(s - w, 'PE', 1)]; break; }
    case 'bear-call': { const s = Math.max(above(setup.stop), atmI + 1); legs = [leg(s, 'CE', -1), leg(s + w, 'CE', 1)]; break; }
    case 'iron-condor': {
      const em = expectedMove(spot, a.iv > 0 ? a.iv : 30, a.days), sc = Math.max(above(spot + em), atmI + 1), sp = Math.min(below(spot - em), atmI - 1);
      legs = [leg(sc, 'CE', -1), leg(sc + w, 'CE', 1), leg(sp, 'PE', -1), leg(sp - w, 'PE', 1)];
      break;
    }
    default: return [];
  }
  if (legs.some((l) => !l)) return [];
  if (new Set(legs.map((l) => l.type + l.k)).size < legs.length) return []; // the chain is too short for the wings
  return legs;
}
// How the market around a trade fits it: 1 with it, 0 neutral, −1 against. A range wants a flat Nifty.
export const marketFit = (dir, trend) => (dir ? (trend === dir ? 1 : trend === 0 ? 0 : -1) : trend === 0 ? 1 : 0);
// Ranks book picks, out of 100: the setup's own strength, the market, futures OI, reward to risk and whether the
// option prices are known. x: {strength, market (1, 0, −1), oi (1, 0 unknown, −1), rr, volKnown}.
export function bookScore(x) {
  return Math.round(40 * clamp(x.strength || 0, 0, 1) + (x.market > 0 ? 20 : x.market === 0 ? 10 : 0) + (x.oi > 0 ? 15 : x.oi === 0 ? 7 : 0)
    + 15 * Math.min(1, (Number.isFinite(x.rr) ? x.rr : 0) / 3) + (x.volKnown ? 10 : 5));
}
// The loss per lot (legs of one lot each) when a book trade is closed by its rule: the stock at the stop, the same day
// for the 80% rule and on the worst day of the holding period for a swing (late for a bought option, which loses time
// value; early for a sold spread, which gains it); for a straddle, the stock not moving for the whole holding period.
// Never more than the structure's full loss (maxLoss, negative). A gap through the stop can lose more, up to that.
export function bookRisk(legs, setup, { now = Date.now(), maxLoss = -Infinity, sessions = 15, r = BOOK_RULES } = {}) {
  if (!legs || !legs.length) return NaN;
  const days = setup.id === 'value80' ? 0 : ((setup.dir ? r.hold : sessions) * 7) / 5, end = expiryTime(firstExpiry(legs));
  const S = setup.dir ? setup.stop : setup.entry, at = setup.dir ? [0, 0.25, 0.5, 0.75, 1] : [1];
  const worst = Math.min(...at.map((f) => strategyPnl(legs, S, Math.min(now + f * days * 86400000, end))));
  return Math.min(-maxLoss, Math.max(0, -worst));
}
