// Pure market analytics, shared by the browser app and the Node alert bot.
// A candle is [timeMs, open, high, low, close, volume].

export const T = 0, O = 1, H = 2, L = 3, C = 4, V = 5;
const IST = 330 * 60000;
export const SESSION_OPEN = 9 * 60 + 15;   // 09:15 IST, minutes after midnight
export const SESSION_CLOSE = 15 * 60 + 30; // 15:30 IST

const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

// ---------- time ----------
export function istParts(ms) {
  const d = new Date(ms + IST);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
export function istDateKey(ms) {
  const p = istParts(ms);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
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
  const keys = [...new Set(c.map(x => istDateKey(x[T])))].slice(-sessions);
  return c.filter(x => keys.includes(istDateKey(x[T])));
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
  f.push({ name: hasVol ? 'Price vs VWAP' : 'Price vs session average', vote: clamp((px / vw - 1) / 0.002), detail: `${px >= vw ? 'above' : 'below'} ${fmt(vw)}` });
  const e9 = ema(cl, 9)[i], e21 = ema(cl, 21)[i];
  f.push({ name: 'EMA 9 vs EMA 21', vote: clamp((e9 / e21 - 1) / 0.001), detail: e9 >= e21 ? 'fast above slow' : 'fast below slow' });
  const r = rsi(cl, 14)[i];
  f.push({ name: 'RSI 14', vote: clamp((r - 50) / 20), detail: r.toFixed(1) });
  const m = macd(cl), a = atr(c, 14)[i];
  f.push({ name: 'MACD histogram', vote: clamp(m.hist[i] / (0.1 * a || 1)), detail: m.hist[i] >= 0 ? 'positive' : 'negative' });
  const rb = trendRibbon(c, { len: 21, atrLen: 10, mult: 2 });
  f.push({ name: 'Trend ribbon', vote: rb.trend[i], detail: rb.trend[i] > 0 ? 'uptrend' : rb.trend[i] < 0 ? 'downtrend' : 'n/a' });
  const day = lastSession(c, 1), o = day[0][O];
  const sinceOpen = (px / o - 1) * 100;
  f.push({ name: 'Move since open', vote: clamp(sinceOpen / 0.5), detail: pctStr(sinceOpen) });
  if (breadth && breadth.up + breadth.down > 0) f.push({ name: 'Breadth of members', vote: (breadth.up - breadth.down) / (breadth.up + breadth.down), detail: `${breadth.up} up / ${breadth.down} down` });
  if (options && Number.isFinite(options.pcr)) f.push({ name: 'Put-call ratio (OI)', vote: clamp((options.pcr - 1) / 0.3), detail: options.pcr.toFixed(2) });
  for (const x of f) if (!Number.isFinite(x.vote)) { x.vote = null; x.detail = 'needs more bars'; }
  const score = Math.round(mean(f.filter(x => x.vote !== null).map(x => x.vote)) * 100);
  return { score, label: sentimentLabel(score), factors: f };
}

// ---------- options ----------
// chain.strikes: [{k, ceOI, peOI, ceChg, peChg}]
// One option-chain strike: open interest, change in OI, volume, last price, its change and implied volatility
// (in %) for the call (ce) and the put (pe). Missing numbers become null.
export function chainRow(k, ce = {}, pe = {}) {
  const n = (x) => (Number.isFinite(x) ? x : null);
  const side = (o, p) => ({ [p + 'OI']: n(o.oi) || 0, [p + 'Chg']: n(o.chg) || 0, [p + 'Vol']: n(o.vol), [p + 'Ltp']: n(o.ltp), [p + 'LtpChg']: n(o.ltpChg), [p + 'IV']: n(o.iv) });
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
export function fmt(x, d = 2) {
  if (!Number.isFinite(x)) return '–';
  const ax = Math.abs(x);
  const dd = ax >= 1000 ? Math.min(d, 2) : ax >= 1 ? d : ax >= 0.01 ? 4 : 6;
  return x.toLocaleString('en-IN', { minimumFractionDigits: dd, maximumFractionDigits: dd });
}
export function pctStr(x, d = 2) {
  if (!Number.isFinite(x)) return '–';
  return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%';
}
