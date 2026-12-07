// Simulated market data with the same shapes as the live API, used when no live feed is reachable.
// Deterministic per day; a simulated session clock advances one market minute every 4 seconds so the page moves.
import { istParts, istDateKey, marketStatus, SESSION_OPEN } from './analytics.js';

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
  const broad = new Set(['Nifty 50', 'Sensex', 'Mid Select']);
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
    stocks[sym] = { c, open, path: minutePath(hash(sym + today + 'i'), target, vol), avgVol, rv };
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

export function optionChain(universe, id) {
  const ix = universe.indices.find(x => x.id === id);
  if (!ix || !ix.nse) return null;
  const c = indexCandles(universe, id, 1), px = c.length ? c[c.length - 1][4] : ix.demo;
  const step = ix.step, atm = Math.round(px / step) * step, r = rng(hash(id + istDateKey(Date.now())));
  const up = c.length ? px / c[0][1] - 1 : 0;
  const strikes = [];
  for (let i = -15; i <= 15; i++) {
    const k = atm + i * step, round = k % (step * 10) === 0 ? 1.7 : k % (step * 2) === 0 ? 1.15 : 1;
    const ce = Math.exp(-(((i - 3) / 7) ** 2)) * round * (0.6 + 0.8 * r()) * (1 - up * 25);
    const pe = Math.exp(-(((i + 3) / 7) ** 2)) * round * (0.6 + 0.8 * r()) * (1 + up * 25);
    strikes.push({ k, ceOI: Math.round(ce * 2.2e5), peOI: Math.round(pe * 2.2e5), ceChg: Math.round(ce * 2.2e5 * (r() - 0.35) * 0.5), peChg: Math.round(pe * 2.2e5 * (r() - 0.35) * 0.5) });
  }
  const exp = new Date(Date.now() + ((4 - istParts(Date.now()).dow + 7) % 7) * DAY + IST);
  return { symbol: ix.nse, underlying: px, expiry: exp.toISOString().slice(0, 10), strikes, source: 'demo' };
}

// ---------- crypto ----------
const MIN = { '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 };
const DVOL = { BTCUSDT: 0.025, ETHUSDT: 0.035, SOLUSDT: 0.045, BNBUSDT: 0.025, XRPUSDT: 0.04, DOGEUSDT: 0.05 };
function vnoise(x, seed) {
  const i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f);
  const a = rng(hash(seed + ':' + i))() * 2 - 1, b = rng(hash(seed + ':' + (i + 1)))() * 2 - 1;
  return a + (b - a) * s;
}
// Price as layered value noise of absolute bar index: stable history, trending regimes, any time range.
export function cryptoKlines(universe, symbol, interval = '15m', limit = 300) {
  const coin = universe.crypto.find(x => x.id === symbol) || universe.crypto[0];
  const bar = (MIN[interval] || 15) * 60000, now = Date.now(), last = Math.floor(now / bar);
  const sigma = (DVOL[coin.id] || 0.03) * Math.sqrt((MIN[interval] || 15) / 1440);
  const seed = coin.id + interval;
  const P = [240, 80, 26, 9, 3];
  const lvl = (i) => P.reduce((s, p, k) => s + sigma * Math.sqrt(p) * 0.9 * vnoise(i / p, seed + k), 0);
  const anchor = lvl(last);
  const px = (i) => coin.demo * Math.exp(lvl(i) - anchor);
  const out = [];
  for (let i = last - limit + 1; i <= last; i++) {
    const r = rng(hash(seed + 'b' + i));
    let o = px(i - 1), c = px(i);
    if (i === last) { const f = (now % bar) / bar; c = o + (c - o) * f + o * sigma * 0.2 * Math.sin(now / 7000); }
    const hi = Math.max(o, c) * (1 + Math.abs(gauss(r)) * sigma * 0.5), lo = Math.min(o, c) * (1 - Math.abs(gauss(r)) * sigma * 0.5);
    out.push([i * bar, o, hi, lo, c, Math.round((1 + Math.abs(c / o - 1) / sigma) * (500 + 900 * r()) * 1e6 / coin.demo)]);
  }
  return out;
}
