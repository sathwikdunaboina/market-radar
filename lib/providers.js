// Market data sources: Yahoo Finance (NSE stocks and indices) and NSE (option chain, F&O stock list).
import { chainRow } from '../public/js/analytics.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export async function getJSON(url, { headers = {}, timeout = 12000 } = {}) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*', ...headers }, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
    return await r.json();
  } finally { clearTimeout(tm); }
}

// Run fn over items with at most n in flight.
export async function mapLimit(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}

// ---------- Yahoo ----------
export function parseYahooChart(j) {
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'empty chart');
  const ts = res.timestamp || [], q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (![o, h, l, c].every(Number.isFinite)) continue;
    out.push([ts[i] * 1000, o, h, l, c, q.volume?.[i] || 0]);
  }
  return { meta: res.meta || {}, candles: out };
}

// Either a range ('5d', '6mo') or a period in epoch seconds (period1, period2): Yahoo keeps 5-minute bars for 60 days.
export async function yahooChart(symbol, { range, interval, period1, period2 }) {
  const q = `?${range ? `range=${range}` : `period1=${period1}&period2=${period2}`}&interval=${interval}&includePrePost=false`;
  let lastErr;
  for (const host of ['query1', 'query2']) {
    try { return parseYahooChart(await getJSON(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}${q}`)); }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ---------- NSE F&O stock list ----------
// NSE's market-lot file lists every F&O underlying: "UNDERLYING,SYMBOL,<month>,<month>,..." with index rows
// (NIFTY, BANKNIFTY, ...) mixed in. Keep the stock symbols only.
export const NSE_FNO_URL = 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv';
export function parseFnoLots(text) {
  const out = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const sym = (line.split(',')[1] || '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9&-]{1,19}$/.test(sym) || sym === 'SYMBOL' || sym.includes('NIFTY') || sym === 'SENSEX' || sym === 'BANKEX') continue;
    out.add(sym);
  }
  return [...out];
}
export async function nseFnoSymbols(url = NSE_FNO_URL) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/csv,text/plain,*/*' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return parseFnoLots(await r.text());
}

// ---------- NSE option chain (best effort: NSE often blocks scripted access) ----------
const NSE = 'https://www.nseindia.com';
let jar = { cookie: '', at: 0 };
async function nseCookies(force = false) {
  if (!force && jar.cookie && Date.now() - jar.at < 4 * 60000) return jar.cookie;
  const r = await fetch(`${NSE}/option-chain`, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(12000) });
  const set = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
  await r.arrayBuffer().catch(() => {});
  jar = { cookie: set.map((c) => c.split(';')[0]).join('; '), at: Date.now() };
  return jar.cookie;
}
async function nseGet(p) {
  const get = async (cookie) => getJSON(NSE + p, { headers: { Referer: `${NSE}/option-chain`, Cookie: cookie, 'Accept-Language': 'en-US,en;q=0.9' } });
  try { return await get(await nseCookies()); }
  catch { return get(await nseCookies(true)); }
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// NSE writes expiries as "30-Dec-2026"; everything else here uses "2026-12-30".
export function nseDateToIso(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s || '').trim());
  if (!m) return String(s || '');
  const mon = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()) + 1;
  return `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
const isoToNse = (iso) => { const [y, m, d] = iso.split('-'); return `${d}-${MONTHS[+m - 1]}-${y}`; };

export function normalizeChain(symbol, j, wanted) {
  const rec = (j && j.records) || {}, data = rec.data || (j && j.filtered && j.filtered.data) || [];
  const expOf = (d) => d.expiryDate || d.expiryDates;
  const expiry = wanted || (rec.expiryDates || [])[0] || (data[0] && expOf(data[0]));
  const side = (o) => (o ? { oi: o.openInterest, chg: o.changeinOpenInterest, vol: o.totalTradedVolume, ltp: o.lastPrice || null, ltpChg: o.lastPrice ? o.change : null, iv: o.impliedVolatility || null } : {});
  const byK = new Map();
  let underlying = rec.underlyingValue;
  for (const d of data) {
    if (expiry && expOf(d) && expOf(d) !== expiry) continue;
    byK.set(d.strikePrice, chainRow(d.strikePrice, side(d.CE), side(d.PE)));
    underlying ||= (d.CE && d.CE.underlyingValue) || (d.PE && d.PE.underlyingValue);
  }
  const expiries = (rec.expiryDates || []).map(nseDateToIso);
  return { symbol, expiry: nseDateToIso(expiry), expiries: expiries.length ? expiries : [nseDateToIso(expiry)], underlying, strikes: [...byK.values()].sort((a, b) => a.k - b.k) };
}
// Indices or stocks (equity: true), nearest expiry unless one is given as "2026-12-30".
export async function nseOptionChain(symbol, { equity = false, expiry } = {}) {
  const sym = encodeURIComponent(symbol);
  try { // current API: contract info (expiry list), then the chain for one expiry
    const info = await nseGet(`/api/option-chain-contract-info?symbol=${sym}`);
    const dates = info.expiryDates || [];
    const want = (expiry && dates.find((d) => nseDateToIso(d) === expiry)) || dates[0];
    if (want) {
      const c = normalizeChain(symbol, await nseGet(`/api/option-chain-v3?type=${equity ? 'Equity' : 'Indices'}&symbol=${sym}&expiry=${encodeURIComponent(want)}`), want);
      c.expiries = dates.map(nseDateToIso);
      if (c.strikes.length) return c;
    }
  } catch { /* fall back to the older endpoint */ }
  const c = normalizeChain(symbol, await nseGet(`/api/option-chain-${equity ? 'equities' : 'indices'}?symbol=${sym}`), expiry ? isoToNse(expiry) : undefined);
  if (!c.strikes.length) throw new Error('empty option chain');
  return c;
}
