// Simulated market data with the same shapes as the live API, used when no live feed is reachable.
// Deterministic per day; a simulated session clock advances one market minute every 4 seconds so the page moves.
import { istParts, istDateKey, marketStatus, SESSION_OPEN, chainRow, bsPrice, resample } from './analytics.js';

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
const stepFor = (p) => (p < 50 ? 1 : p < 100 ? 2 : p < 250 ? 5 : p < 1000 ? 10 : p < 2500 ? 20 : p < 5000 ? 50 : p < 10000 ? 100 : 250);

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
  const rs = rng(hash(id)), base = ix ? 0.11 + 0.04 * rs() : 0.22 + 0.2 * rs(), r = rng(hash(id + exp + istDateKey(Date.now())));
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
  const lot = ix ? null : (15e5 / px >= 100 ? Math.round(15e5 / px / 25) * 25 : Math.max(1, Math.round(15e5 / px)));
  return { symbol: ix ? ix.nse : id, underlying: px, expiry: exp, expiries: list, lot, strikes, source: 'demo' };
}
