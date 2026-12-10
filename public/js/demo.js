// Simulated market data with the same shapes as the live API, used when no live feed is reachable.
// Deterministic per day; a simulated session clock advances one market minute every 4 seconds so the page moves.
import { istParts, istDateKey, marketStatus, SESSION_OPEN, newsSummary, newsWindow, chainRow, bsPrice, stockStrikeStep, resample, atmStats, atmIndex, yearsLeft, optionsSummary, unusualOptions, RATE } from './analytics.js';

const DAY = 86400000, IST = 330 * 60000, SESSION_MIN = 375;
const loaded = Date.now();
export const simMinute = () => Math.min(SESSION_MIN, 150 + Math.floor((Date.now() - loaded) / 4000));

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gauss(r) { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }

// Trading days (weekdays) ending today, or the last weekday when today is a weekend. Returns 09:15 IST timestamps.
function tradingDays(n) {
  const out = [];
  let d = Date.now();
  while (out.length < n) {
    const p = istParts(d);
    if (p.dow >= 1 && p.dow <= 5) out.unshift(Date.UTC(p.y, p.m - 1, p.d) - IST + SESSION_OPEN * 60000);
    d -= DAY;
  }
  return out;
}

// Intraday minute path for one day: log-returns that drift to `target` over the session.
function minutePath(seed, target, vol) {
  const r = rng(seed), path = [0];
  const sd = (vol / Math.sqrt(SESSION_MIN)) * 0.9, drift = target / SESSION_MIN;
  for (let i = 1; i <= SESSION_MIN; i++) path.push(path[i - 1] + drift + sd * gauss(r));
  return path;
}
function candleFromPath(t, open, path, upto) {
  let hi = 0, lo = 0;
  for (let i = 0; i <= upto; i++) { hi = Math.max(hi, path[i]); lo = Math.min(lo, path[i]); }
  return [t, open, open * Math.exp(hi), open * Math.exp(lo), open * Math.exp(path[upto])];
}
// Pro-rate today's volume the same way snapshot() does, so the simulated RVol comes out as intended.
function volScale(t) {
  const st = marketStatus();
  return st.open && istDateKey(t) === istDateKey(Date.now()) ? Math.max(st.frac, 0.05) : 1;
}

let cache = null;
function build(universe) {
  const days = tradingDays(130), today = istDateKey(days[days.length - 1]);
  const key = today;
  if (cache && cache.key === key) return cache;
  const r0 = rng(hash('mkt' + today));
  const sectors = universe.sectors.map(s => s.name);
  const broad = new Set(universe.sectors.filter((s) => s.broad || s.fno || ['Nifty 50', 'Sensex', 'Mid Select'].includes(s.name)).map((s) => s.name));
  // Today's theme: one or two sectors run hard, one or two lag.
  const order = sectors.filter(s => !broad.has(s)).sort(() => r0() - 0.5);
  const theme = {}; order.forEach((s, i) => { theme[s] = i === 0 ? 0.026 : i === 1 ? 0.013 : i === order.length - 1 ? -0.017 : i === order.length - 2 ? -0.008 : (r0() - 0.45) * 0.01; });
  const mkt = days.map((_, i) => (i === days.length - 1 ? 0.0045 : 0.0003 + 0.008 * gauss(r0)));
  const secRet = {};
  for (const s of order) { const r = rng(hash('sec' + s + today)); const drift = (r() - 0.5) * 0.004; secRet[s] = days.map((_, i) => (i === days.length - 1 ? theme[s] : drift + 0.007 * gauss(r))); }
  const primary = {};
  for (const s of universe.sectors) for (const sym of s.stocks) if (!primary[sym] && !broad.has(s.name)) primary[sym] = s.name;

  const stocks = {};
  const all = [...new Set(universe.sectors.flatMap(s => s.stocks))];
  for (const sym of all) {
    const r = rng(hash(sym + today)), rs = rng(hash(sym));
    const base = Math.exp(Math.log(80) + rs() * Math.log(8000 / 80));
    const vol = 0.011 + rs() * 0.012, beta = 0.7 + rs() * 0.6, avgVol = Math.exp(Math.log(6e8) + rs() * Math.log(25)) / base;
    const sec = secRet[primary[sym]] || mkt.map(() => 0);
    const trend = (r() - 0.5) * 0.006; // a per-stock regime, so some names break out
    let close = base;
    const c = [];
    for (let i = 0; i < days.length - 1; i++) {
      const ret = beta * mkt[i] + sec[i] + trend + vol * gauss(r);
      const open = close * (1 + 0.003 * gauss(r));
      const nc = open * Math.exp(ret);
      const hi = Math.max(open, nc) * (1 + Math.abs(gauss(r)) * vol * 0.45), lo = Math.min(open, nc) * (1 - Math.abs(gauss(r)) * vol * 0.45);
      c.push([days[i], open, hi, lo, nc, Math.round(avgVol * Math.exp(0.35 * gauss(r)))]);
      close = nc;
    }
    const target = beta * mkt[days.length - 1] + sec[days.length - 1] + vol * 0.8 * gauss(r);
    const open = close * (1 + 0.004 * gauss(r));
    const rv = Math.exp(0.4 * gauss(r)) * (1 + (0.6 * Math.abs(target)) / vol);
    stocks[sym] = { c, open, path: minutePath(hash(sym + today + 'i'), target, vol), avgVol, rv, vol };
  }

  const indices = {};
  for (const ix of universe.indices) {
    const r = rng(hash(ix.id + today));
    const secOf = { BANKNIFTY: 'Bank', FINNIFTY: 'Fin Service' }[ix.id];
    const sret = secOf ? secRet[secOf] : null;
    const isVix = ix.id === 'VIX';
    const vol = isVix ? 0.04 : ix.id === 'BANKNIFTY' ? 0.009 : 0.007;
    // Older days by random walk backwards from the configured level; the last 3 days come from minute paths.
    const n = days.length;
    const rets = days.map((_, i) => (isVix ? -2.5 * mkt[i] + 0.02 * gauss(r) : mkt[i] + (sret ? 0.6 * sret[i] : 0) + 0.002 * gauss(r)));
    let lvl = ix.demo; for (let i = n - 1; i > 0; i--) lvl /= Math.exp(rets[i]);
    const c = [], paths = [];
    let close = lvl;
    for (let i = 0; i < n; i++) {
      const open = close * (1 + 0.002 * gauss(r));
      if (i >= n - 3) {
        const path = minutePath(hash(ix.id + days[i]), rets[i], vol);
        paths.push({ t: days[i], open, path });
        if (i < n - 1) { const k = candleFromPath(days[i], open, path, SESSION_MIN); c.push([...k, 0]); close = k[4]; }
        continue;
      }
      const nc = open * Math.exp(rets[i]);
      c.push([days[i], open, Math.max(open, nc) * (1 + Math.abs(gauss(r)) * vol * 0.4), Math.min(open, nc) * (1 - Math.abs(gauss(r)) * vol * 0.4), nc, 0]);
      close = nc;
    }
    indices[ix.id] = { c, paths };
  }
  cache = { key, days, stocks, indices };
  return cache;
}

export function market(universe) {
  const b = build(universe), m = simMinute(), tday = b.days[b.days.length - 1];
  const stocks = {}, indices = {};
  for (const [sym, s] of Object.entries(b.stocks)) {
    const k = candleFromPath(tday, s.open, s.path, m);
    const vol = Math.round(s.avgVol * s.rv * volScale(tday));
    stocks[sym] = [...s.c.slice(-89), [...k, vol]];
  }
  for (const [id, ix] of Object.entries(b.indices)) {
    const p = ix.paths[ix.paths.length - 1];
    indices[id] = [...ix.c.slice(-89), [...candleFromPath(p.t, p.open, p.path, m), 0]];
  }
  return { asOf: Date.now(), source: 'demo', sim: { minute: m, open: m < SESSION_MIN }, stocks, indices };
}

// Minute candles for an index over its last `sessions` days (today stops at the simulated minute).
export function indexCandles(universe, id, sessions = 1) {
  const b = build(universe), ix = b.indices[id];
  if (!ix) return [];
  const m = simMinute(), out = [];
  ix.paths.slice(-sessions).forEach((p, j, arr) => {
    const upto = j === arr.length - 1 ? m : SESSION_MIN;
    const r = rng(hash(id + p.t + 'v'));
    for (let i = 1; i <= upto; i++) {
      const o = p.open * Math.exp(p.path[i - 1]), c = p.open * Math.exp(p.path[i]);
      const wig = Math.abs(p.path[i] - p.path[i - 1]) * 0.6 + 0.00015 * r();
      const u = Math.min(i, SESSION_MIN - i) / SESSION_MIN; // U-shaped volume through the day
      out.push([p.t + (i - 1) * 60000, o, Math.max(o, c) * (1 + wig * r()), Math.min(o, c) * (1 - wig * r()), c, Math.round(4e4 * (1.6 - 2 * u) * (0.5 + r()))]);
    }
  });
  return out;
}

// 1-minute candles for a stock: the previous session walks from its daily open to close, today follows the path
// behind its daily bar up to the simulated minute.
export function stockCandles(universe, sym, sessions = 1) {
  const b = build(universe), s = b.stocks[sym];
  if (!s) return [];
  const m = simMinute(), out = [], prev = s.c[s.c.length - 1], tday = b.days[b.days.length - 1];
  const days = [{ t: prev[0], open: prev[1], path: minutePath(hash(sym + prev[0] + 'p'), Math.log(prev[4] / prev[1]), s.vol), upto: SESSION_MIN, v: prev[5] },
    { t: tday, open: s.open, path: s.path, upto: m, v: s.avgVol * s.rv }].slice(-sessions);
  for (const d of days) {
    const r = rng(hash(sym + d.t + 'v'));
    for (let i = 1; i <= d.upto; i++) {
      const o = d.open * Math.exp(d.path[i - 1]), c = d.open * Math.exp(d.path[i]), wig = Math.abs(d.path[i] - d.path[i - 1]) * 0.6 + 0.0002 * r();
      const u = Math.min(i, SESSION_MIN - i) / SESSION_MIN;
      out.push([d.t + (i - 1) * 60000, o, Math.max(o, c) * (1 + wig * r()), Math.min(o, c) * (1 - wig * r()), c, Math.round((d.v / SESSION_MIN) * (1.6 - 2 * u) * (0.5 + r()))]);
    }
  }
  return out;
}

// Order flow for the F&O stocks, shaped like the server's /api/flow: 5-minute candles for the previous session and
// today, simulated futures OI (most risers adding OI, some covering; the mirror for fallers) and bid and ask
// quantity leaning with the move. Recomputed once per simulated minute.
let flowCache = null;
export function flow(universe) {
  const b = build(universe), m = simMinute();
  if (flowCache && flowCache.key === b.key && flowCache.m === m) return flowCache.v;
  const fno = (universe.sectors.find((s) => s.fno) || { stocks: [] }).stocks, stocks = {};
  for (const sym of fno) {
    const s = b.stocks[sym];
    if (!s) continue;
    const r = rng(hash(sym + b.key + 'oi')), move = s.path[m], lean = Math.tanh(move / s.vol);
    const prevOi = Math.round(Math.exp(Math.log(2e6) + r() * Math.log(40)) / 100) * 100;
    const adds = r() < 0.68, oiChg = (adds ? 1 : -1) * (0.01 + r() * 0.07) * (0.25 + 0.75 * (m / SESSION_MIN));
    const q = prevOi * 0.004, tbq = Math.round(q * Math.max(0.2, 1 + 0.7 * lean + 0.35 * gauss(r))), tsq = Math.round(q * Math.max(0.2, 1 - 0.7 * lean + 0.35 * gauss(r)));
    stocks[sym] = { c: resample(stockCandles(universe, sym, 2), 5), oi: Math.round(prevOi * (1 + oiChg)), prevOi, tbq, tsq, atp: null, tick: null };
  }
  const v = { asOf: Date.now(), source: 'demo', feed: 'demo', total: fno.length, covered: Object.keys(stocks).length, stocks };
  flowCache = { key: b.key, m, v };
  return v;
}

// ---------- option chains (Black-Scholes prices on an IV smile) ----------
const bs = bsPrice;
const tick = (x) => Math.max(0.05, Math.round(x * 20) / 20);
// NSE expiries are Tuesdays: Nifty weekly, everything else on the last Tuesday of the month.
function expiries(weekly) {
  const now = Date.now(), today = istDateKey(now), out = [];
  if (weekly) {
    for (let d = 0; out.length < 4; d++) { const t = now + d * DAY; if (istParts(t).dow === 2 && istDateKey(t) >= today) out.push(istDateKey(t)); }
  }
  const p = istParts(now);
  for (let m = 0; m < 3; m++) {
    const y = p.y + Math.floor((p.m - 1 + m) / 12), mo = (p.m - 1 + m) % 12;
    const last = new Date(Date.UTC(y, mo + 1, 0)), back = (last.getUTCDay() - 2 + 7) % 7;
    const key = new Date(Date.UTC(y, mo + 1, -back)).toISOString().slice(0, 10);
    if (key >= today && !out.includes(key)) out.push(key);
  }
  if (out.length < 3) { // late in the month: add the month after
    const y = p.y + Math.floor((p.m + 2) / 12), mo = (p.m + 2) % 12, last = new Date(Date.UTC(y, mo + 1, 0)), back = (last.getUTCDay() - 2 + 7) % 7;
    out.push(new Date(Date.UTC(y, mo + 1, -back)).toISOString().slice(0, 10));
  }
  return out.sort();
}
const stepFor = stockStrikeStep;

// Simulated chain for an index with NSE options, or an F&O stock. Same shape as the live API.
export function optionChain(universe, id, expiry) {
  const ix = universe.indices.find(x => x.id === id);
  const fno = (universe.sectors.find(s => s.fno) || { stocks: [] }).stocks;
  if (ix ? !ix.nse || ix.tickerOnly : !fno.includes(id)) return null;
  let px, open;
  if (ix) { const c = indexCandles(universe, id, 1); px = c.length ? c[c.length - 1][4] : ix.demo; open = c.length ? c[0][1] : px; }
  else { const c = market(universe).stocks[id]; if (!c) return null; px = c[c.length - 1][4]; open = c[c.length - 2][4]; }
  const list = expiries(id === 'NIFTY'), exp = list.includes(expiry) ? expiry : list[0], far = list.indexOf(exp);
  const T = Math.max(0.5, (Date.parse(exp + 'T15:30:00+05:30') - Date.now()) / DAY) / 365;
  const rs = rng(hash(id)), r = rng(hash(id + exp + istDateKey(Date.now())));
  const base = (ix ? 0.11 + 0.04 * rs() : 0.22 + 0.2 * rs()) * (0.92 + 0.05 * Math.log1p((T * 365) / 7)); // IV rises gently with time
  const step = ix ? ix.step : stepFor(px), atm = Math.round(px / step) * step, up = px / open - 1;
  const scale = (ix ? 2.2e5 : 4e5 + 3e6 * rs()) * (far === 0 ? 1 : 0.5 / far);
  const strikes = [];
  for (let i = -20; i <= 20; i++) {
    const k = atm + i * step;
    if (k <= 0) continue;
    const m = Math.log(k / px), iv = base * (1 - 0.8 * m + 6 * m * m), round = k % (step * 10) === 0 ? 1.7 : k % (step * 2) === 0 ? 1.15 : 1;
    const ceW = Math.exp(-(((i - 3) / 7) ** 2)) * round * (0.6 + 0.8 * r()) * (1 - up * 25), peW = Math.exp(-(((i + 3) / 7) ** 2)) * round * (0.6 + 0.8 * r()) * (1 + up * 25);
    const side = (call, w) => {
      const ltp = tick(bs(px, k, T, iv, call)), prev = tick(bs(open, k, T + 1 / 365, iv, call)), oi = Math.max(0, Math.round(w * scale));
      return { oi, chg: Math.round(oi * (r() - 0.35) * 0.5), vol: Math.round(oi * (0.4 + 2 * r()) * Math.exp(-((i / 8) ** 2))), ltp, ltpChg: +(ltp - prev).toFixed(2), iv: +(iv * 100).toFixed(2) };
    };
    strikes.push(chainRow(k, side(true, ceW), side(false, peW)));
  }
  // NSE sets stock lots so one contract is worth at least ₹15 lakh; index lots come from Upstox only
  const lot = ix ? ix.lot || null : (15e5 / px >= 100 ? Math.round(15e5 / px / 25) * 25 : Math.max(1, Math.round(15e5 / px)));
  return { symbol: ix ? ix.nse : id, underlying: px, expiry: exp, expiries: list, lot, strikes, source: 'demo' };
}

// ---------- F&O desk (simulated) ----------
const fnoOf = (u) => (u.sectors.find((s) => s.fno) || { stocks: [] }).stocks;
const isIdx = (u, id) => u.indices.some((x) => x.id === id);
const minutes = (u, id, sessions = 1) => (isIdx(u, id) ? indexCandles(u, id, sessions) : stockCandles(u, id, sessions));
const nearestRow = (rows, k) => rows.reduce((b, r) => (Math.abs(r.k - k) < Math.abs(b.k - k) ? r : b), rows[0]);

// One strike's call and put through today, priced off the simulated price path at a slowly drifting IV.
export function straddle(universe, id, expiry, strike) {
  const ch = optionChain(universe, id, expiry);
  if (!ch) return { unavailable: true, reason: `${id} has no simulated options.` };
  const rows = [...ch.strikes].sort((a, b) => a.k - b.k), a = atmStats(ch), ai = atmIndex(rows, a.spot);
  const r = Number.isFinite(+strike) && strike !== '' && strike != null ? nearestRow(rows, +strike) : rows[ai];
  const ivc = (r.ceIV || a.iv) / 100, ivp = (r.peIV || a.iv) / 100, c = resample(minutes(universe, id, 1), 5);
  const pts = c.map((x, i) => {
    const t = x[0] + 300000, T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, t)), drift = 1 + 0.04 * Math.sin(i / 9) - 0.0004 * i;
    return [x[0], tick(bs(x[4], r.k, T, ivc * drift, true)), tick(bs(x[4], r.k, T, ivp * drift, false)), x[4]];
  });
  return { symbol: id, expiry: ch.expiry, expiries: ch.expiries, strike: r.k, atm: rows[ai].k, strikes: rows.slice(Math.max(0, ai - 10), ai + 11).map((x) => x.k), spot: a.spot, lot: ch.lot, pts, source: 'demo' };
}
export function term(universe, id) {
  const first = optionChain(universe, id);
  if (!first) return { unavailable: true, reason: `${id} has no simulated options.` };
  const points = first.expiries.slice(0, 6).map((e) => { const a = atmStats(optionChain(universe, id, e)); return a && { expiry: e, days: a.days, iv: a.iv, straddle: a.straddle, k: a.k, spot: a.spot }; }).filter(Boolean);
  return { symbol: id, source: 'demo', points };
}
// A recorded IV history (and India VIX for Nifty) ending near today's at-the-money IV.
export function vol(universe, id) {
  const ch = optionChain(universe, id), now = ch && atmStats(ch, Date.now());
  const days = tradingDays(250), r = rng(hash(id + 'ivh'));
  const end = now && now.iv > 0 ? now.iv : 15, hist = [];
  let v = end * (0.85 + 0.3 * r());
  const histDays = days.slice(-90, -1);
  for (const t of histDays) { v += (end * (0.9 + 0.25 * r()) - v) * 0.08 + end * 0.035 * gauss(r); hist.push([istDateKey(t), +Math.max(end * 0.5, v).toFixed(2)]); }
  const vixIx = universe.indices.find((x) => x.id === 'VIX'), rv = rng(hash('vix1y')), vix = [];
  let x = 14;
  for (const t of days) { x += (13.5 - x) * 0.05 + 0.6 * gauss(rv); x = Math.max(9.5, Math.min(28, x)); vix.push([istDateKey(t), +x.toFixed(2)]); }
  if (vixIx && vix.length) vix[vix.length - 1][1] = market(universe).indices.VIX.at(-1)[4];
  return { symbol: id, hist, vix: id === 'NIFTY' ? vix : [], session: istDateKey(days[days.length - 1]), source: 'demo' };
}
// Snapshots of an index chain every three simulated minutes: OI drifting from yesterday's level towards today's.
export function oiHistory(universe, id) {
  const ch = optionChain(universe, id);
  if (!ch) return { unavailable: true, reason: `${id} has no simulated options.` };
  const rows = [...ch.strikes].sort((a, b) => a.k - b.k), ai = atmIndex(rows, ch.underlying), keep = rows.slice(Math.max(0, ai - 15), ai + 16);
  const c = minutes(universe, id, 1), r = rng(hash(id + 'oih' + istDateKey(Date.now()))), snaps = [];
  const noise = keep.map(() => [0.6 + 0.8 * r(), 0.6 + 0.8 * r()]);
  for (let i = 2; i < c.length; i += 3) {
    const t = c[i][0], spot = c[i][4], g = Math.pow((i + 1) / SESSION_MIN, 0.7), T = Math.max(1 / (365 * 24), yearsLeft(ch.expiry, t));
    const at = (row, j, p) => Math.max(0, Math.round(row[p + 'OI'] - row[p + 'Chg'] + row[p + 'Chg'] * Math.min(1.15, g * noise[j][p === 'ce' ? 0 : 1])));
    const ceOI = keep.map((row, j) => at(row, j, 'ce')), peOI = keep.map((row, j) => at(row, j, 'pe'));
    const ceLtp = keep.map((row) => tick(bs(spot, row.k, T, (row.ceIV || 14) / 100, true))), peLtp = keep.map((row) => tick(bs(spot, row.k, T, (row.peIV || 14) / 100, false)));
    const snapChain = { underlying: spot, expiry: ch.expiry, strikes: keep.map((row, j) => ({ k: row.k, ceOI: ceOI[j], peOI: peOI[j], ceLtp: ceLtp[j], peLtp: peLtp[j], ceIV: row.ceIV, peIV: row.peIV })) };
    const os = optionsSummary(snapChain), a = atmStats(snapChain, t);
    snaps.push({ t, spot, exp: ch.expiry, pcr: +os.pcr.toFixed(2), ce: os.totalCE, pe: os.totalPE, mp: os.maxPain, atm: a.k, iv: +a.iv.toFixed(2), str: +a.straddle.toFixed(2), k: keep.map((x) => x.k), ceOI, peOI, ceLtp, peLtp });
  }
  return { symbol: id, day: istDateKey(Date.now()), every: 180, snaps, source: 'demo' };
}
// The option sweep: every F&O stock's chain, with a few contracts made to stand out.
let sweepCache = null;
export function sweep(universe) {
  const m = Math.floor(simMinute() / 5), key = istDateKey(Date.now()) + m;
  if (sweepCache && sweepCache.key === key) return sweepCache.v;
  const syms = [...universe.indices.filter((x) => x.nse && !x.tickerOnly).map((x) => x.id), ...fnoOf(universe)], atm = {}, unusual = [];
  for (const sym of syms) {
    const ch = optionChain(universe, sym);
    if (!ch) continue;
    const r = rng(hash(sym + 'uoa' + istDateKey(Date.now()))), a = atmStats(ch), os = optionsSummary(ch);
    if (!isIdx(universe, sym) && r() < 0.14) { // a burst of fresh positions in one near-the-money contract
      const rows = [...ch.strikes].sort((x, y) => x.k - y.k), i = atmIndex(rows, ch.underlying) + Math.round((r() - 0.5) * 6), row = rows[Math.max(0, Math.min(rows.length - 1, i))];
      const p = r() < 0.5 ? 'ce' : 'pe', extra = Math.round(row[p + 'OI'] * (0.3 + 1.2 * r()));
      row[p + 'OI'] += extra; row[p + 'Chg'] = Math.abs(row[p + 'Chg']) + extra; row[p + 'Vol'] = Math.round((row[p + 'Vol'] || 1000) * (2 + 6 * r()));
    }
    const rk = rng(hash(sym + 'rank')), rank = Math.round(100 * rk()), n = 40 + Math.round(30 * rk());
    atm[sym] = { iv: a.iv, straddle: a.straddle, spot: a.spot, expiry: ch.expiry, days: a.days, pcr: os.pcr, maxPain: os.maxPain, lot: ch.lot, at: Date.now(), rank, pct: Math.min(100, Math.max(0, rank + Math.round(10 * (rk() - 0.5)))), n };
    unusual.push(...unusualOptions(ch, { sym, lot: ch.lot || 1, units: 'qty' }).slice(0, 3).map((u) => ({ ...u, at: Date.now() })));
  }
  unusual.sort((a, b) => b.score - a.score || b.turnover - a.turnover);
  const v = { asOf: Date.now(), source: 'demo', total: syms.length, done: syms.length, atm, unusual: unusual.slice(0, 60) };
  sweepCache = { key, v };
  return v;
}
// Futures for the F&O stocks and NSE indices: the flow book's OI for the main contract, later months, basis.
export function futures(universe) {
  const f = flow(universe), mk = market(universe), rows = [], now = Date.now(), monthly = expiries(false).slice(0, 3);
  const add = (sym, kind, spot, oi, prevOi) => {
    const r = rng(hash(sym + 'fut' + istDateKey(now))), d0 = Math.max(0.1, (Date.parse(monthly[0] + 'T15:30:00+05:30') - now) / DAY);
    const roll = d0 <= 7 ? 0.35 + 0.9 * r() * (1 - d0 / 8) : 0.04 + 0.1 * r();
    const contracts = monthly.map((e, i) => {
      const T = Math.max(0, (Date.parse(e + 'T15:30:00+05:30') - now) / (365 * DAY)), carryAdj = 1 + (r() - 0.45) * 0.004;
      return { expiry: e, ltp: +(spot * Math.exp(RATE * T) * carryAdj).toFixed(2), oi: Math.round(i === 0 ? oi : i === 1 ? oi * roll : oi * roll * 0.08), main: i === 0 };
    });
    const g = 0.02 + 0.03 * r();
    rows.push({ sym, kind, spot, contracts, oi, prevOi, oi15: Math.round(oi * (1 - (oi - prevOi) / oi * g * 2)), oi60: Math.round(oi * (1 - (oi - prevOi) / oi * g * 6)),
      hist: kind === 'index' ? Array.from({ length: 40 }, (_, i) => [now - (40 - i) * 5 * 60000, Math.round(prevOi + (oi - prevOi) * ((i + 1) / 40) * (0.9 + 0.2 * r()))]) : undefined });
  };
  for (const ix of universe.indices.filter((x) => x.nse && !x.tickerOnly)) {
    const r = rng(hash(ix.id + 'ioi')), prev = Math.round(1.2e7 * (0.5 + r())), spot = mk.indices[ix.id].at(-1)[4];
    add(ix.id, 'index', spot, Math.round(prev * (1 + (r() - 0.45) * 0.06)), prev);
  }
  for (const [sym, st] of Object.entries(f.stocks)) add(sym, 'stock', mk.stocks[sym].at(-1)[4], st.oi, st.prevOi);
  return { asOf: now, connected: true, error: '', rows, source: 'demo' };
}
// NSE participant-wise index futures and options positions for the last few weeks.
export function participants() {
  const days = tradingDays(23).slice(0, -1), r = rng(hash('part' + istDateKey(days[days.length - 1]))), out = [];
  let fl = 0.22 + 0.15 * r(), cl = 0.6;
  for (const t of days) {
    fl = Math.max(0.1, Math.min(0.7, fl + 0.025 * gauss(r))); cl = Math.max(0.3, Math.min(0.75, 1.05 - fl - 0.2 + 0.02 * gauss(r)));
    const tot = 6e5 * (0.9 + 0.2 * r()), part = (L, share) => ({ futIdxLong: Math.round(tot * share * L), futIdxShort: Math.round(tot * share * (1 - L)),
      ceIdxLong: Math.round(9e5 * share * (0.8 + 0.4 * r())), ceIdxShort: Math.round(9e5 * share * (0.8 + 0.4 * r())), peIdxLong: Math.round(1e6 * share * (0.8 + 0.4 * r())), peIdxShort: Math.round(1e6 * share * (0.8 + 0.4 * r())),
      futStkLong: Math.round(2e6 * share * (0.9 + 0.2 * r())), futStkShort: Math.round(2e6 * share * (0.9 + 0.2 * r())) });
    out.push({ date: istDateKey(t), rows: { Client: part(cl, 0.32), DII: part(0.12 + 0.05 * r(), 0.16), FII: part(fl, 0.34), Pro: part(0.45 + 0.1 * gauss(r), 0.18) } });
  }
  return { days: out, error: '', checkedAt: Date.now(), source: 'demo' };
}
// A short Nifty strangle, a Bank Nifty call spread and a stock future, priced off the simulated chains.
export function positions(universe) {
  const out = [], spots = {}, now = Date.now(), r = rng(hash('pos' + istDateKey(now)));
  const opt = (id, k0, type, qty, lots) => {
    const ch = optionChain(universe, id);
    if (!ch) return;
    const rows = [...ch.strikes].sort((a, b) => a.k - b.k), row = nearestRow(rows, k0), p = type === 'CE' ? 'ce' : 'pe', ltp = row[p + 'Ltp'] || 1, avg = tick(ltp * (0.85 + 0.3 * r()));
    spots[id] = ch.underlying;
    out.push({ key: `DEMO|${id}${row.k}${type}`, symbol: `${id} ${row.k} ${type} ${ch.expiry}`, exchange: 'NFO', product: 'D', qty: qty * (lots || 1) * ch.lot, avg, ltp, close: avg, pnl: (ltp - avg) * qty * (lots || 1) * ch.lot, realised: 0, unrealised: (ltp - avg) * qty * (lots || 1) * ch.lot,
      meta: { kind: 'option', underlying: id, strike: row.k, type, expiry: ch.expiry, lot: ch.lot } });
  };
  const n = market(universe).indices.NIFTY.at(-1)[4], b = market(universe).indices.BANKNIFTY.at(-1)[4];
  opt('NIFTY', Math.round(n / 50) * 50 + 300, 'CE', -1, 2); opt('NIFTY', Math.round(n / 50) * 50 - 300, 'PE', -1, 2);
  opt('BANKNIFTY', Math.round(b / 100) * 100, 'CE', 1, 1); opt('BANKNIFTY', Math.round(b / 100) * 100 + 500, 'CE', -1, 1);
  const sym = fnoOf(universe).includes('RELIANCE') ? 'RELIANCE' : fnoOf(universe)[0], px = market(universe).stocks[sym].at(-1)[4], lot = Math.round(15e5 / px / 25) * 25 || 1, avg = +(px * (0.99 + 0.02 * r())).toFixed(2);
  spots[sym] = px;
  out.push({ key: `DEMO|${sym}FUT`, symbol: `${sym} FUT`, exchange: 'NFO', product: 'D', qty: lot, avg, ltp: px, close: avg, pnl: (px - avg) * lot, realised: 0, unrealised: (px - avg) * lot, meta: { kind: 'future', underlying: sym, expiry: expiries(false)[0], lot } });
  out.push({ key: 'DEMO|closed', symbol: `NIFTY ${Math.round(n / 50) * 50} CE (closed)`, exchange: 'NFO', product: 'I', qty: 0, avg: 0, ltp: 0, close: 0, pnl: 1820, realised: 1820, unrealised: 0, meta: { kind: 'option', underlying: 'NIFTY', strike: Math.round(n / 50) * 50, type: 'CE', expiry: expiries(true)[0], lot: 65 } });
  return { connected: true, at: now, positions: out, spots, source: 'demo' };
}
// A few sample trades so the journal screen has something to show without the server.
export function sampleJournal() {
  const days = tradingDays(16), r = rng(hash('journal')), setups = ['Index pick', 'Index pick', 'Breakout', 'Short strangle', 'Order block', 'Stock pick'], out = [];
  days.forEach((t, i) => {
    if (r() < 0.25) return;
    const setup = setups[Math.floor(r() * setups.length)], short = setup === 'Short strangle', entry = Math.round(80 + 140 * r()), win = r() < (setup === 'Breakout' ? 0.4 : 0.6);
    const exit = Math.max(0.05, Math.round(entry * (short ? (win ? 0.55 + 0.3 * r() : 1.25 + 0.4 * r()) : (win ? 1.2 + 0.4 * r() : 0.6 + 0.25 * r())) * 20) / 20);
    const mins = 9 * 60 + 25 + Math.floor(r() * 300);
    out.push({ id: 'sample' + i, date: istDateKey(t), time: `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`, sym: setup.startsWith('Stock') ? 'TATASTEEL 160 CE' : `NIFTY ${26000 + 50 * Math.round((r() - 0.5) * 8)} ${r() < 0.5 ? 'CE' : 'PE'}`,
      setup, side: short ? 'short' : 'long', qty: 65 * (1 + Math.floor(r() * 2)), entry, exit, fees: 60, notes: 'Sample trade (simulated)', src: 'sample' });
  });
  return out;
}

// ---------- news ----------
// Sample headlines with Claude-style readings for the day's simulated movers, so the News screen can be tried
// without the server. Each is marked as a sample and has no link.
const NEWS_T = {
  positive: [
    [3, '{n} wins its largest-ever order, worth about ₹{k} crore', 'A large order lifts revenue visibility.'],
    [2, '{n} quarterly profit beats estimates as margins widen', 'Profit above expectations on better margins.'],
    [2, 'Brokerage upgrades {n} to buy, raises target price', 'An upgrade can bring fresh buying.'],
    [1, '{n} board to consider a share buyback next week', 'A possible buyback supports the share price.'],
  ],
  negative: [
    [3, '{n} warns of a large one-time loss this quarter', 'A big one-off loss will dent this year\'s profit.'],
    [2, '{n} cuts its revenue outlook for the year', 'Lower guidance points to weaker earnings.'],
    [2, 'Promoter sells a 3% stake in {n} through a block deal', 'A large stake sale adds supply of shares.'],
    [1, 'Brokerage trims {n} target price after a soft update', 'A lower target can weigh on sentiment.'],
  ],
  neutral: [[1, '{n} schedules a board meeting to consider fund raising', 'Fund raising is planned; terms are not known yet.']],
};
const NEWS_MKT = [
  ['positive', 2, 'Foreign investors turn net buyers of Indian shares for a third session', 'Foreign buying supports the broad market.'],
  ['neutral', 1, 'Rupee steady against the dollar ahead of US inflation data', 'No clear effect on stocks yet.'],
  ['negative', 1, 'Crude oil climbs 2% on supply worries', 'Costlier oil weighs on importers and the rupee.'],
];
export function news(universe, names = {}) {
  const b = build(universe), today = istDateKey(Date.now()), r = rng(hash('news' + today)), now = Date.now();
  const fno = new Set((universe.sectors.find((s) => s.fno) || { stocks: [] }).stocks);
  const syms = Object.keys(b.stocks).filter((s) => fno.has(s));
  const target = (s) => b.stocks[s].path[SESSION_MIN];
  const ranked = [...syms].sort((x, y) => target(y) - target(x));
  const nm = (s) => String(names[s] || s).replace(/\s+(Limited|Ltd\.?)$/i, '');
  const items = [];
  let k = 0;
  const win = newsWindow(now), span = Math.max(60, Math.min(900, (now - win.since) / 60000 - 10));
  const add = (title, effects, mins) => items.push({ id: 'demo' + ++k, title: 'Sample: ' + title, link: '', source: 'Sample', at: now - Math.min(mins, span) * 60000, syms: effects.filter((e) => e.symbol !== 'MARKET').map((e) => e.symbol), read: effects });
  const story = (sym, tone, i, mins) => {
    const [strength, t, reason] = NEWS_T[tone][i % NEWS_T[tone].length];
    add(t.replace('{n}', nm(sym)).replace('{k}', String(1000 + Math.floor(r() * 9000))), [{ symbol: sym, tone, strength, reason }], mins);
  };
  ranked.slice(0, 4).forEach((s, i) => story(s, 'positive', i, 20 + Math.floor(r() * 600)));
  ranked.slice(-3).forEach((s, i) => story(s, 'negative', i, 20 + Math.floor(r() * 600)));
  const mid = ranked.slice(8, -8);
  const against = mid[Math.floor(r() * mid.length)] || ranked[5];
  story(ranked[4], 'negative', 3, 90); // news one way, price the other
  story(against, 'positive', 2, 140);
  const mixed = mid[Math.floor(r() * mid.length)] || ranked[6];
  story(mixed, 'positive', 1, 300); story(mixed, 'negative', 1, 45);
  story(mid[Math.floor(r() * mid.length)] || ranked[7], 'neutral', 0, 200);
  NEWS_MKT.forEach(([tone, strength, title, reason], i) => add(title, [{ symbol: 'MARKET', tone, strength, reason }], 30 + i * 170));
  items.sort((x, y) => y.at - x.at);
  return {
    source: 'demo', asOf: now, since: win.since, day: win.day, items, stocks: newsSummary(items),
    feeds: [{ name: 'Sample headlines', ok: true, n: items.length, error: '', at: now }],
    reader: { state: 'ready', model: '', note: '', demo: true, read: items.length, unread: 0, usage: null },
  };
}
