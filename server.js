#!/usr/bin/env node
// Market Radar server: fetches market data, caches it, serves the web app and runs the alert bot.
// Sources: Upstox (real-time, after you log in) or Yahoo Finance (delayed) for NSE and BSE.
// No dependencies; needs Node.js 18+ (22+ for Upstox tick streaming).
import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { yahooChart, nseOptionChain, nseFnoSymbols, NSE_FNO_URL, mapLimit, nseParticipantOi, NSE_PARTICIPANT_URL, getText } from './lib/providers.js';
import { Upstox } from './lib/upstox.js';
import { onMarket, alertsSince, notify } from './lib/bot.js';
import { FlowBook } from './lib/flow.js';
import { ChainRecorder, IvHistory, OptionSweep, FuturesBook, Participants, RiskWatch, Journal, RISK_KINDS, sessionDate } from './lib/desk.js';
import { NewsDesk, parseFeedList, DEFAULT_FEEDS, DEFAULT_SEARCH } from './lib/news.js';
import { istDateKey, istParts, marketStatus, resample, atmStats, atmIndex, yearsLeft } from './public/js/analytics.js';
import { makeAuth, safeNext, loginPage, COOKIE } from './lib/auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const env = process.env;
const PORT = +env.PORT || 8080;
const HOST = env.HOST || '127.0.0.1';
// PIN login (APP_PIN) for a server others can reach; TRUST_PROXY=1 behind a host's proxy (Render and the like) so the
// visitor's address and https are read from its X-Forwarded headers.
const auth = makeAuth({ pin: env.APP_PIN || '', secret: env.SESSION_SECRET || '' });
const TRUST_PROXY = env.TRUST_PROXY === '1';
const CONCURRENCY = +env.CONCURRENCY || 8;
const OPEN_REFRESH = (+env.REFRESH_SECONDS || 60) * 1000;
const CLOSED_REFRESH = (+env.CLOSED_REFRESH_SECONDS || 900) * 1000;
const universe = JSON.parse(readFileSync(env.UNIVERSE_FILE || path.join(PUB, 'universe.json'), 'utf8'));
// Broad lists (Nifty 50, F&O, ...) overlap the industry sectors; a stock's home sector is its first industry one.
const isBroad = (s) => !!(s.broad || s.fno) || ['Nifty 50', 'Sensex', 'Mid Select'].includes(s.name);
const fnoGroup = universe.sectors.find((s) => s.fno);
let STOCKS = [];
const primary = {};
function applyUniverse() {
  STOCKS = [...new Set(universe.sectors.flatMap((s) => s.stocks))];
  const keep = new Set(STOCKS);
  for (const k of Object.keys(primary)) delete primary[k];
  const home = {};
  for (const s of universe.sectors) for (const sym of s.stocks) if (!home[sym] || (isBroad(home[sym]) && !isBroad(s))) home[sym] = s;
  for (const [sym, s] of Object.entries(home)) primary[sym] = s.name;
  // Forget stocks that left the list (for example, dropped from F&O).
  for (const sym of Object.keys(market.stocks)) if (!keep.has(sym)) delete market.stocks[sym];
  for (const k of Object.keys(keyOf)) if (k.startsWith('stocks:') && !keep.has(k.slice(7))) { delete idOf[keyOf[k]]; delete idOf['NSE_EQ:' + k.slice(7)]; delete keyOf[k]; }
  market.body = null;
}

const up = new Upstox({
  apiKey: env.UPSTOX_API_KEY, apiSecret: env.UPSTOX_API_SECRET, accessToken: env.UPSTOX_ACCESS_TOKEN,
  redirectUri: env.UPSTOX_REDIRECT_URI || `http://localhost:${PORT}/upstox/callback`,
  base: env.UPSTOX_API_BASE, instrumentsUrl: env.UPSTOX_INSTRUMENTS_URL,
  tokenFile: env.UPSTOX_TOKEN_FILE || path.join(ROOT, '.upstox-token.json'),
  cacheFile: env.UPSTOX_INSTRUMENTS_CACHE || path.join(ROOT, '.upstox-instruments.json'),
});

// ---------- daily market data ----------
const market = { asOf: 0, source: 'yahoo', stocks: {}, indices: {}, failed: [], fullAt: {}, histDay: {}, body: null };
const keyOf = {}; // "stocks:RELIANCE" -> Upstox instrument key
const idOf = {};  // instrument key (and "NSE_EQ:RELIANCE" alias) -> {kind, id}
applyUniverse();

// ---------- F&O stock list: NSE's lot file, else Upstox's instruments file, else the list in universe.json ----------
const fno = { source: 'built-in', count: fnoGroup ? fnoGroup.stocks.length : 0, day: '' };
async function loadFno() {
  if (!fnoGroup) return false;
  fno.day = istDateKey(Date.now());
  const sources = [];
  if (env.NSE_FNO_URL !== 'off') sources.push(['NSE', () => nseFnoSymbols(env.NSE_FNO_URL || NSE_FNO_URL)]);
  if (env.UPSTOX_INSTRUMENTS_URL !== 'off') sources.push(['Upstox', () => up.fnoSymbols()]);
  for (const [name, get] of sources) {
    try {
      const list = await get();
      if (list.length < (+env.FNO_MIN || 100)) throw new Error(`only ${list.length} symbols, which looks wrong`);
      const next = [...new Set(list)].sort(), prev = fnoGroup.stocks.join(',');
      fnoGroup.stocks = next; fno.source = name; fno.count = next.length;
      const changed = prev !== next.join(',');
      console.log(`[f&o] ${next.length} stocks from ${name}${changed ? '' : ', unchanged'}`);
      if (changed) applyUniverse();
      return changed;
    } catch (e) { console.warn(`[f&o] ${name} list unavailable: ${e.message}`); }
  }
  console.warn(`[f&o] using the ${fnoGroup.stocks.length} stocks in universe.json`);
  return false;
}

// Company names for the news screen: public/stock-names.json, then Yahoo's name for any stock it does not list.
const yahooNames = {};
let fileNames = {};
try { fileNames = JSON.parse(readFileSync(env.NAMES_FILE || path.join(PUB, 'stock-names.json'), 'utf8')); } catch (e) { console.warn(`[news] no stock names file: ${e.message}`); }
function stockNames() {
  const out = {};
  for (const sym of STOCKS) { const n = fileNames[sym] || yahooNames[sym + '.NS']; if (n) out[sym] = n; }
  return out;
}

function mergeDaily(old = [], fresh = []) {
  const m = new Map(old.map((c) => [istDateKey(c[0]), c]));
  for (const c of fresh) m.set(istDateKey(c[0]), c);
  return [...m.values()].sort((a, b) => a[0] - b[0]).slice(-130);
}

// Yahoo: full 6-month history every 6 hours, otherwise the last 5 days.
async function fetchYahooDaily(ysym, old) {
  const full = !old || !old.length || Date.now() - (market.fullAt[ysym] || 0) > 6 * 3600e3;
  const { meta, candles } = await yahooChart(ysym, { range: full ? '6mo' : '5d', interval: '1d' });
  if (!candles.length) throw new Error('no candles');
  if (meta.longName || meta.shortName) yahooNames[ysym] = meta.longName || meta.shortName;
  if (full) market.fullAt[ysym] = Date.now();
  const merged = mergeDaily(full ? [] : old, candles);
  const last = merged[merged.length - 1], px = meta.regularMarketPrice;
  if (Number.isFinite(px) && meta.regularMarketTime && istDateKey(meta.regularMarketTime * 1000) === istDateKey(last[0])) {
    last[4] = px; last[2] = Math.max(last[2], px, meta.regularMarketDayHigh || 0); last[3] = Math.min(last[3], px, meta.regularMarketDayLow || Infinity);
    if (meta.regularMarketVolume) last[5] = Math.max(last[5], meta.regularMarketVolume);
  }
  return merged;
}
async function refreshFromYahoo(failed) {
  if (env.YAHOO === 'off') return 0;
  const jobs = [...STOCKS.map((id) => ({ kind: 'stocks', id, y: id + '.NS' })), ...universe.indices.map((ix) => ({ kind: 'indices', id: ix.id, y: ix.yahoo }))];
  if (market.source !== 'yahoo') { market.fullAt = {}; market.source = 'yahoo'; }
  await mapLimit(jobs, CONCURRENCY, async (j) => {
    try { market[j.kind][j.id] = await fetchYahooDaily(j.y, market[j.kind][j.id]); }
    catch (e) { failed.push(j.id); if (!market.failed.includes(j.id)) console.warn(`[yahoo] ${j.y}: ${e.message}`); }
  });
  return jobs.length;
}

// Upstox: instrument keys and daily history once a day, then live quotes on top.
async function resolveUpstoxKeys(failed) {
  const map = await up.instruments();
  for (const sym of STOCKS) {
    const key = map.get(sym);
    if (!key) { failed.push(sym); continue; }
    keyOf['stocks:' + sym] = key; idOf[key] = idOf['NSE_EQ:' + sym] = { kind: 'stocks', id: sym };
  }
  for (const ix of universe.indices) {
    if (!ix.upstox) continue;
    keyOf['indices:' + ix.id] = ix.upstox;
    idOf[ix.upstox] = idOf[ix.upstox.replace('|', ':')] = { kind: 'indices', id: ix.id };
  }
}
const upstoxKeys = () => Object.values(keyOf);
async function refreshFromUpstox(failed) {
  await resolveUpstoxKeys(failed);
  const today = istDateKey(Date.now()), entries = Object.entries(keyOf);
  if (market.source !== 'upstox') { market.histDay = {}; market.source = 'upstox'; }
  await mapLimit(entries.filter(([k]) => market.histDay[k] !== today), 4, async ([k, key]) => {
    const [kind, id] = k.split(':');
    try {
      const c = await up.daily(key);
      if (!c.length) throw new Error('no candles');
      const old = market[kind][id] || [];
      market[kind][id] = mergeDaily(c, old.filter((x) => istDateKey(x[0]) === today));
      market.histDay[k] = today;
    } catch (e) { failed.push(id); console.warn(`[upstox] ${id}: ${e.message}`); }
  });
  applyQuotes(await up.quotes(upstoxKeys()));
  return STOCKS.length + universe.indices.filter((ix) => ix.upstox).length;
}

// Put a live quote into the symbol's daily candles: update today's bar, or open a new one.
function applyQuote(kind, id, q) {
  const c = market[kind][id];
  if (!c || !c.length || !Number.isFinite(q.ltp)) return;
  const t = q.t || Date.now(), last = c[c.length - 1];
  const bar = (base) => {
    const b = base ? [...base] : [t, q.open || q.ltp, q.ltp, q.ltp, q.ltp, 0];
    if (Number.isFinite(q.open) && q.open > 0) b[1] = q.open;
    b[2] = Math.max(b[2], q.ltp, Number.isFinite(q.high) ? q.high : 0);
    b[3] = Math.min(b[3], q.ltp, Number.isFinite(q.low) && q.low > 0 ? q.low : Infinity);
    b[4] = q.ltp;
    if (Number.isFinite(q.vol) && q.vol > 0) b[5] = q.vol;
    return b;
  };
  if (istDateKey(last[0]) === istDateKey(t)) c[c.length - 1] = bar(last);
  else if (t > last[0]) { c.push(bar(null)); if (c.length > 130) c.shift(); }
  market.body = null;
}
function applyQuotes(map) {
  const seen = new Set(); // each quote is in the map twice, under its instrument key and its symbol alias
  for (const [key, q] of map) {
    const ref = idOf[key];
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    applyQuote(ref.kind, ref.id, q);
    if (ref.kind === 'stocks') flow.onTick(ref.id, { ltp: q.ltp, vtt: q.vol, t: q.t || Date.now(), tbq: q.tbq, tsq: q.tsq, atp: q.atp });
  }
  market.asOf = Date.now();
}
function onFeed(key, f) {
  const ref = idOf[key];
  if (!ref) return;
  const d = f.day || {};
  applyQuote(ref.kind, ref.id, { ltp: f.ltp, open: d.open, high: d.high, low: d.low, vol: f.vtt || d.vol, t: f.ltt || Date.now() });
  if (ref.kind === 'stocks') flow.onTick(ref.id, { ltp: f.ltp, vtt: f.vtt || d.vol, t: f.ltt || Date.now(), tbq: f.tbq, tsq: f.tsq, atp: f.atp });
  market.asOf = Date.now();
}

// ---------- order flow (F&O stocks): 5-minute candles in turn, ticks in between, futures open interest ----------
// Upstox allows about 2,000 candle requests per 30 minutes, so each stock is re-fetched every 6 minutes in session
// (about 36 a minute for 213 stocks); ticks keep the forming bar current meanwhile. Yahoo: every 5 minutes.
const flow = new FlowBook({
  fetchCandles: async (sym) => {
    if (flow.source === 'upstox') {
      const key = keyOf['stocks:' + sym];
      if (!key) throw new Error('no Upstox instrument key');
      return up.flowCandles(key);
    }
    return (await yahooChart(sym + '.NS', { range: '5d', interval: '5m' })).candles;
  },
  every: () => (!tradingHours() ? 30 * 60000 : flow.source === 'upstox' ? 6 * 60000 : 5 * 60000),
  rate: +env.FLOW_RATE || 4, parallel: +env.FLOW_PARALLEL || 4,
});
const flowSyms = () => (fnoGroup ? fnoGroup.stocks.filter((s) => STOCKS.includes(s)) : []);
function syncFlow() {
  sweep.setSource(up.ready ? 'upstox' : 'nse');
  if (market.source === 'yahoo' && env.YAHOO === 'off') return;
  flow.setSource(market.source); flow.setSymbols(flowSyms()); flow.start();
}
// Futures: every contract of each F&O stock and index quoted about once a minute (also the order-flow book's OI).
const futures = new FuturesBook({
  up, stocks: flowSyms, indices: () => universe.indices.filter((ix) => ix.upstox && ix.nse).map((ix) => ({ id: ix.id, key: ix.upstox })),
  every: () => (tradingHours() ? 60000 : 15 * 60000), onOi: (sym, oi, prev) => flow.setOi(sym, oi, prev),
});
const lastClose = (kind, id) => { const c = market[kind][id]; return c && c.length ? c[c.length - 1][4] : NaN; };
const spotOf = (sym) => (universe.indices.some((ix) => ix.id === sym) ? lastClose('indices', sym) : lastClose('stocks', sym));

// ---------- F&O desk: option recorder, IV history, option sweep, participant OI, risk alerts, journal ----------
const dataFile = (name, envName) => env[envName] || path.join(ROOT, name);
const ivHist = new IvHistory(dataFile('.iv-history.json', 'IV_HISTORY_FILE'));
const optionIndices = () => universe.indices.filter((ix) => !ix.tickerOnly && (ix.nse || up.ready)).map((ix) => ix.id);
const recorder = new ChainRecorder({ getChain: (id) => optionChain(id), ids: optionIndices, every: () => (up.ready ? 60000 : 180000), file: dataFile('.oi-history.json', 'OI_HISTORY_FILE') });
const sweep = new OptionSweep({
  getChain: (sym, expiry) => optionChain(sym, expiry), syms: () => (env.SWEEP === 'off' ? [] : [...optionIndices(), ...flowSyms()]), ivHist,
  gap: () => (+env.SWEEP_SECONDS > 0 ? +env.SWEEP_SECONDS * 1000 : !tradingHours() ? 60000 : up.ready ? 3000 : 20000),
});
const participants = new Participants({ fetchDay: (d) => nseParticipantOi(d, env.NSE_PARTICIPANT_URL || NSE_PARTICIPANT_URL), file: dataFile('.participants.json', 'PARTICIPANTS_FILE') });
const risk = new RiskWatch({ file: dataFile('.risk-alerts.json', 'RISK_ALERTS_FILE'), getPositions: () => (up.ready ? up.positions() : null), spotOf, notify });
const journal = new Journal(dataFile('.journal.json', 'JOURNAL_FILE'));

// ---------- market news: RSS headlines matched to stocks and read with word rules ----------
// Every 10 minutes from 08:00 to 16:00 IST on weekdays, hourly otherwise. The day's big movers (2% or more) that no
// feed has covered get a news search of their own.
function bigMovers() {
  const rows = [];
  for (const sym of STOCKS) {
    const c = market.stocks[sym];
    if (c && c.length >= 2) { const p = (c[c.length - 1][4] / c[c.length - 2][4] - 1) * 100; if (Math.abs(p) >= 2) rows.push([sym, Math.abs(p)]); }
  }
  return rows.sort((a, b) => b[1] - a[1]).map((r) => r[0]);
}
const newsHours = (now = Date.now()) => { const p = istParts(now); return p.dow >= 1 && p.dow <= 5 && p.min >= 8 * 60 && p.min < 16 * 60; };
const news = new NewsDesk({
  fetchText: (url) => getText(url),
  feeds: parseFeedList(env.NEWS_FEEDS || DEFAULT_FEEDS.join('\n')),
  names: stockNames, movers: bigMovers,
  file: dataFile('.news.json', 'NEWS_FILE'),
  searchUrl: DEFAULT_SEARCH, searchMax: env.NEWS_SEARCH === 'off' ? 0 : 8,
  every: () => (newsHours() ? (+env.NEWS_MINUTES > 0 ? +env.NEWS_MINUTES : 10) : 60) * 60000,
});

// ---------- warm start: prices and today's order-flow candles are kept on disk ----------
// Saved every 5 minutes and when the server stops, and read back when it starts, so a restart shows data at once
// instead of waiting for every stock to be fetched again. Upstox's daily history is then fetched only once a day.
// The order-flow book comes back only on the day it was saved: an older one would mix days on the board.
const CACHE_FILE = env.MARKET_CACHE_FILE === 'off' ? '' : env.MARKET_CACHE_FILE || path.join(ROOT, '.market-cache.json');
let savedAsOf = 0;
function cacheBody() {
  const pick = (o) => Object.fromEntries(Object.entries(o).map(([k, c]) => [k, round(c)]));
  return JSON.stringify({
    v: 1, savedAt: Date.now(),
    market: { asOf: market.asOf, source: market.source, stocks: pick(market.stocks), indices: pick(market.indices), fullAt: market.fullAt, histDay: market.histDay },
    flow: flow.snapshot(),
  });
}
async function saveCache() {
  if (!CACHE_FILE || !Object.keys(market.stocks).length || market.asOf === savedAsOf) return;
  try {
    const asOf = market.asOf;
    await fs.writeFile(CACHE_FILE + '.tmp', cacheBody());
    await fs.rename(CACHE_FILE + '.tmp', CACHE_FILE);
    savedAsOf = asOf;
  } catch (e) { console.warn(`[cache] not saved: ${e.message}`); }
}
function saveCacheNow() {
  if (!CACHE_FILE || !Object.keys(market.stocks).length) return;
  try { writeFileSync(CACHE_FILE + '.tmp', cacheBody()); renameSync(CACHE_FILE + '.tmp', CACHE_FILE); } catch (e) { console.warn(`[cache] not saved: ${e.message}`); }
}
function loadCache(now = Date.now()) {
  if (!CACHE_FILE) return;
  let j;
  try { j = JSON.parse(readFileSync(CACHE_FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.warn(`[cache] unreadable, starting afresh: ${e.message}`); return; }
  if (!j || j.v !== 1 || !j.market || !(now - j.savedAt < 4 * 86400e3)) return; // older than a long weekend: start afresh
  const ok = (c) => Array.isArray(c) && c.length && c.every((x) => Array.isArray(x) && x.length === 6);
  const ids = new Set(universe.indices.map((ix) => ix.id)), keep = new Set(STOCKS);
  for (const [sym, c] of Object.entries(j.market.stocks || {})) if (keep.has(sym) && ok(c)) market.stocks[sym] = c;
  for (const [id, c] of Object.entries(j.market.indices || {})) if (ids.has(id) && ok(c)) market.indices[id] = c;
  if (!Object.keys(market.stocks).length) return;
  Object.assign(market, { asOf: +j.market.asOf || j.savedAt, source: j.market.source === 'upstox' ? 'upstox' : 'yahoo', fullAt: j.market.fullAt || {}, histDay: j.market.histDay || {}, body: null });
  savedAsOf = market.asOf;
  const book = istDateKey(j.savedAt) === istDateKey(now) && j.flow && j.flow.source === market.source ? flow.restore(j.flow) : 0;
  const when = new Date(j.savedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  console.log(`[cache] ${Object.keys(market.stocks).length} stocks' prices${book ? ` and order flow for ${book}` : ''} from ${when} IST, until the first fetch`);
}

let refreshing = null;
function refreshMarket() {
  refreshing ||= (async () => {
    const t0 = Date.now(), failed = [];
    let total;
    if (up.ready) {
      try { total = await refreshFromUpstox(failed); }
      catch (e) { console.warn(`[upstox] ${e.message}; using Yahoo this round`); failed.length = 0; total = await refreshFromYahoo(failed); }
    } else total = await refreshFromYahoo(failed);
    market.failed = [...new Set(failed)]; market.asOf = Date.now(); market.body = null;
    const ok = Object.keys(market.stocks).length;
    console.log(`[market] ${market.source}: ${total - market.failed.length}/${total} symbols in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (ok) { onMarket(market.stocks, primary); syncFlow(); }
  })().catch((e) => console.error('[market]', e)).finally(() => { refreshing = null; });
  return refreshing;
}
// Every minute from the 09:00 pre-open to 16:00 (closing prices settle after 15:30); overnight and at weekends nothing changes.
function tradingHours(now = Date.now()) {
  const p = istParts(now);
  return p.dow >= 1 && p.dow <= 5 && p.min >= 9 * 60 && p.min < 16 * 60;
}
async function marketLoop() {
  const t0 = Date.now();
  // Each morning, pick up changes to the F&O list; once prices for any new stocks are in, restart the tick stream to cover them.
  const fnoChanged = fnoGroup && fno.day !== istDateKey(t0) && istParts(t0).min >= 8 * 60 && await loadFno();
  await refreshMarket();
  if (fnoChanged && up.ws) { up.stopStream(); streamRetryAt = 0; }
  const every = tradingHours() ? OPEN_REFRESH : CLOSED_REFRESH;
  setTimeout(marketLoop, Math.max(5000, every - (Date.now() - t0))); // start to start, so a slow fetch does not stretch the cycle
}

// Real-time loop for Upstox: keep the tick stream up; poll quotes when it is down or silent.
let streamRetryAt = 0, lastPoll = 0;
async function liveLoop() {
  try {
    if (up.ready && upstoxKeys().length && market.source === 'upstox') {
      const st = marketStatus(), now = Date.now();
      if (!up.ws && now > streamRetryAt) {
        streamRetryAt = now + 60000;
        up.startStream(upstoxKeys(), onFeed).catch((e) => { up.feed = 'poll'; console.warn(`[upstox] stream: ${e.message}`); });
      }
      if (up.ws && up.feed === 'stream' && st.open && now - Math.max(up.lastTick, up.streamStartedAt) > 60000) {
        console.warn('[upstox] no ticks for 60s, polling quotes instead');
        up.stopStream(); up.feed = 'poll'; streamRetryAt = now + 5 * 60000;
      }
      if (up.feed !== 'stream' && now - lastPoll > (st.open ? 3000 : 60000)) {
        lastPoll = now;
        applyQuotes(await up.quotes(upstoxKeys()));
      }
    } else if (!up.ready && up.ws) up.stopStream();
  } catch (e) { console.warn(`[upstox] ${e.message}`); }
  setTimeout(liveLoop, 3000);
}

// ---------- small TTL cache for on-demand endpoints ----------
const cache = new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return value;
}
const round = (c) => c.map((x) => [x[0], +x[1].toFixed(4), +x[2].toFixed(4), +x[3].toFixed(4), +x[4].toFixed(4), Math.round(x[5])]);

async function intradayCandles(id, interval) {
  const mins = { '1m': 1, '3m': 3, '5m': 5, '15m': 15 }[interval];
  const ix = universe.indices.find((x) => x.id === id);
  const key = ix ? ix.upstox : keyOf['stocks:' + id];
  if (up.ready && key) {
    try { return { candles: await cached(`u:${key}:${mins}`, 5000, () => up.intraday(key, mins)), source: 'upstox' }; }
    catch (e) { console.warn(`[upstox] candles ${id}: ${e.message}`); }
  }
  const ysym = ix ? ix.yahoo : STOCKS.includes(id) ? id + '.NS' : null;
  if (!ysym) throw Object.assign(new Error('unknown symbol'), { status: 404 });
  const yi = interval === '3m' ? '1m' : interval;
  const { candles } = await cached(`y:${ysym}:${yi}`, 20000, () => yahooChart(ysym, { range: '5d', interval: yi }));
  return { candles: interval === '3m' ? resample(candles, 3) : candles, source: 'yahoo' };
}
// Option chain for an index (NIFTY, ...) or an F&O stock (RELIANCE, ...): Upstox when logged in, else NSE.
async function optionChain(id, expiry) {
  const ix = universe.indices.find((x) => x.id === id && !x.tickerOnly);
  const stock = !ix && fnoGroup && fnoGroup.stocks.includes(id) ? id : null;
  const no = (msg) => Object.assign(new Error(msg), { status: 404 });
  if (!ix && !stock) throw no(STOCKS.includes(id) ? `${id} is not in F&O, so it has no options.` : 'No option chain for this symbol.');
  const name = ix ? ix.nse || ix.id : stock, key = ix ? ix.upstox : keyOf['stocks:' + stock];
  if (up.ready && key) {
    try { return { ...(await cached(`uo:${key}:${expiry || ''}`, 15000, () => up.optionChain(key, name, expiry))), source: 'upstox' }; }
    catch (e) { console.warn(`[upstox] options ${id}: ${e.message}`); }
  }
  if (ix && !ix.nse) throw no(`${ix.name} options trade on BSE. Log in to Upstox to see them.`);
  return { ...(await cached(`o:${name}:${expiry || ''}`, 60000, () => nseOptionChain(name, { equity: !!stock, expiry }))), source: 'nse' };
}

// ATM straddle of one strike through today: Upstox candles of the call and the put, else the recorder's snapshots.
async function straddleSeries(id, expiry, strike) {
  const ch = await optionChain(id, expiry), rows = [...ch.strikes].sort((a, b) => a.k - b.k), a = atmStats(ch);
  if (!a) throw Object.assign(new Error('No at-the-money strike in this chain.'), { status: 404 });
  const ai = atmIndex(rows, a.spot), want = Number.isFinite(strike) ? rows.reduce((b, r) => (Math.abs(r.k - strike) < Math.abs(b.k - strike) ? r : b), rows[ai]) : rows[ai];
  const strikes = rows.slice(Math.max(0, ai - 10), ai + 11).map((r) => r.k);
  let pts = [], source = 'recorded';
  if (ch.source === 'upstox' && want.ceKey && want.peKey) {
    const [c, p] = await Promise.all([want.ceKey, want.peKey].map((k) => cached(`sc:${k}`, 30000, () => up.intradayToday(k, 5))));
    const pe = new Map(p.map((x) => [x[0], x[4]]));
    pts = c.filter((x) => pe.has(x[0])).map((x) => [x[0], x[4], pe.get(x[0]), null]);
    source = 'upstox';
    try { const sp = new Map((await intradayCandles(id, '5m')).candles.map((x) => [x[0], x[4]])); for (const q of pts) q[3] = sp.get(q[0]) ?? null; } catch { /* spot is optional */ }
  }
  if (!pts.length) {
    for (const sn of recorder.series(id)) {
      const i = sn.exp === ch.expiry ? sn.k.indexOf(want.k) : -1;
      if (i >= 0 && sn.ceLtp[i] > 0 && sn.peLtp[i] > 0) pts.push([sn.t, sn.ceLtp[i], sn.peLtp[i], sn.spot]);
    }
    source = 'recorded';
  }
  return { symbol: id, expiry: ch.expiry, expiries: ch.expiries, strike: want.k, atm: rows[ai].k, strikes, spot: a.spot, lot: ch.lot || null, pts, source: pts.length ? source : ch.source };
}
// ATM IV and straddle for each upcoming expiry (at most eight; four from NSE, which limits scripted requests).
async function termStructure(id) {
  const first = await optionChain(id), now = Date.now();
  const exps = [...new Set(first.expiries && first.expiries.length ? first.expiries : [first.expiry])].sort().filter((e) => yearsLeft(e, now) > 0).slice(0, first.source === 'nse' ? 4 : 8);
  const points = [];
  for (const e of exps) {
    try {
      const ch = e === first.expiry ? first : await optionChain(id, e), a = atmStats(ch, now);
      if (a) points.push({ expiry: e, days: a.days, iv: a.iv, straddle: a.straddle, k: a.k, spot: a.spot });
    } catch { /* skip an expiry that will not load */ }
  }
  return { symbol: id, source: first.source, points };
}
// India VIX daily closes for a year: [[date, close]].
async function vixYear() {
  return cached('vix1y:' + istDateKey(Date.now()), 6 * 3600e3, async () => {
    const ix = universe.indices.find((x) => x.id === 'VIX');
    let c = [];
    if (up.ready && ix && ix.upstox) try { c = await up.daily(ix.upstox, 380); } catch (e) { console.warn(`[upstox] VIX history: ${e.message}`); }
    if (!c.length && env.YAHOO !== 'off') c = (await yahooChart(ix ? ix.yahoo : '^INDIAVIX', { range: '1y', interval: '1d' })).candles;
    return c.map((x) => [istDateKey(x[0]), x[4]]);
  });
}
// Today's positions from Upstox with what each contract is (option, future or share) and the underlying's price.
async function positionsData() {
  if (!up.ready) return { connected: false, canLogin: up.canLogin, positions: [], spots: {} };
  const list = await cached('positions', 3000, () => up.positions()), spots = {};
  const ixOfKey = Object.fromEntries(universe.indices.filter((ix) => ix.upstox).map((ix) => [ix.upstox, ix.id]));
  const out = [];
  for (const p of list) {
    let meta = null;
    if (String(p.key).startsWith('NSE_FO')) {
      const o = await up.optionMeta(p.key);
      if (o) meta = { kind: 'option', ...o };
      else { const f = await up.futureMeta(p.key); if (f) meta = { kind: 'future', underlying: ixOfKey[f.underlying] || f.underlying, expiry: f.expiry, lot: null }; }
    } else if (String(p.key).startsWith('NSE_EQ')) meta = { kind: 'equity', underlying: (idOf[p.key] || {}).id || p.symbol };
    if (meta && meta.underlying && !(meta.underlying in spots)) spots[meta.underlying] = spotOf(meta.underlying);
    out.push({ ...p, meta });
  }
  return { connected: true, at: Date.now(), positions: out, spots };
}
// JSON bodies for the few write endpoints (journal, risk alerts, margin). The custom header keeps other websites
// from posting here: a browser asks this server first, and it never agrees.
async function readJson(req) {
  if (!/json/.test(req.headers['content-type'] || '') || req.headers['x-market-radar'] !== '1') throw Object.assign(new Error('JSON requests from this app only'), { status: 403 });
  let n = 0; const parts = [];
  for await (const c of req) { n += c.length; if (n > 65536) throw Object.assign(new Error('request too large'), { status: 413 }); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('bad JSON'), { status: 400 }); }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

// A body that many requests share (the market, order flow) is packed once, and its gzip made once, by pack().
const pack = (obj) => ({ raw: Buffer.from(JSON.stringify(obj)), gz: null });
const wantsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
function send(req, res, status, obj) {
  const packed = obj && Buffer.isBuffer(obj.raw) ? obj : null;
  const body = packed ? packed.raw : Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj));
  const gz = wantsGzip(req) && body.length > 1024;
  const out = !gz ? body : packed ? (packed.gz ||= zlib.gzipSync(body)) : zlib.gzipSync(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': out.length, Vary: 'Accept-Encoding', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(out);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function page(res, status, title, text) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;background:#0e1116;color:#e8edf3;max-width:640px;margin:10vh auto;padding:0 20px"><h1 style="font-size:26px">${esc(title)}</h1><p>${esc(text)}</p><p><a style="color:#4c8dff" href="/">Back to Market Radar</a></p>`);
}

let flowBody = null;
async function api(req, res, url) {
  const q = url.searchParams;
  switch (url.pathname) {
    case '/api/health':
      return send(req, res, 200, { ok: true, asOf: market.asOf, source: market.source, symbols: Object.keys(market.stocks).length, failed: market.failed.length, fno: { count: fno.count, source: fno.source }, upstox: up.status() });
    case '/api/market': {
      if (!Object.keys(market.stocks).length) return send(req, res, 503, { error: 'Market data not loaded yet.' });
      if (!market.body) {
        const pick = (o) => Object.fromEntries(Object.entries(o).map(([k, c]) => [k, round(c.slice(-90))]));
        market.body = pack({ asOf: market.asOf, source: market.source, failed: market.failed, stocks: pick(market.stocks), indices: pick(market.indices) });
      }
      return send(req, res, 200, market.body);
    }
    case '/api/quotes': { // today's bar for every symbol, for fast polling by the page
      const last = (o) => Object.fromEntries(Object.entries(o).map(([k, c]) => [k, round(c.slice(-1))[0]]));
      return send(req, res, 200, { asOf: market.asOf, source: market.source, feed: up.status().feed, stocks: last(market.stocks), indices: last(market.indices) });
    }
    case '/api/candles': {
      const id = q.get('symbol') || 'NIFTY', interval = q.get('interval') || '5m';
      if (!['1m', '3m', '5m', '15m'].includes(interval)) return send(req, res, 400, { error: 'interval must be 1m, 3m, 5m or 15m' });
      const r = await intradayCandles(id, interval);
      return send(req, res, 200, { symbol: id, interval, source: r.source, candles: round(r.candles) });
    }
    case '/api/options': {
      const expiry = q.get('expiry') || undefined;
      if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return send(req, res, 400, { error: 'expiry must look like 2026-12-30' });
      try { return send(req, res, 200, await optionChain(String(q.get('symbol') || '').toUpperCase(), expiry)); }
      catch (e) { if (e.status === 404) return send(req, res, 404, { error: e.message }); throw e; }
    }
    case '/api/flow': // about 1.5 MB for 200 stocks, so built at most once every 2 seconds however many pages ask
      if (!flowBody || Date.now() - flowBody.at > 2000) flowBody = { at: Date.now(), ...pack({ asOf: Date.now(), feed: up.status().feed, ...flow.toJSON() }) };
      return send(req, res, 200, flowBody);
    case '/api/margin': {
      if (req.method !== 'POST') return send(req, res, 405, { error: 'POST only' });
      const b = await readJson(req), legs = (Array.isArray(b.legs) ? b.legs : []).filter((l) => /^NSE_FO\|/.test(l.key || '') && +l.qty > 0).slice(0, 12);
      if (!up.ready) return send(req, res, 503, { error: 'Log in to Upstox to get the exact margin.' });
      if (!legs.length) return send(req, res, 400, { error: 'No contracts with Upstox instrument keys.' });
      return send(req, res, 200, await up.margin(legs.map((l) => ({ key: l.key, qty: Math.round(+l.qty), side: +l.side > 0 ? 1 : -1 }))));
    }
    case '/api/straddle': {
      const expiry = q.get('expiry') || undefined, strike = q.get('strike') ? +q.get('strike') : NaN;
      if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return send(req, res, 400, { error: 'expiry must look like 2026-12-30' });
      return send(req, res, 200, await straddleSeries(String(q.get('symbol') || 'NIFTY').toUpperCase(), expiry, strike));
    }
    case '/api/term': {
      const id = String(q.get('symbol') || 'NIFTY').toUpperCase();
      return send(req, res, 200, await cached(`term:${id}`, up.ready ? 120000 : 300000, () => termStructure(id)));
    }
    case '/api/vol': {
      const id = String(q.get('symbol') || 'NIFTY').toUpperCase();
      return send(req, res, 200, { symbol: id, hist: ivHist.get(id), vix: id === 'NIFTY' ? await vixYear().catch(() => []) : [], session: sessionDate() });
    }
    case '/api/oi-history': {
      const id = String(q.get('symbol') || 'NIFTY').toUpperCase();
      return send(req, res, 200, { symbol: id, day: recorder.day, every: up.ready ? 60 : 180, snaps: recorder.series(id), error: recorder.errors[id] || '' });
    }
    case '/api/sweep':
      return send(req, res, 200, { asOf: Date.now(), ...sweep.toJSON() });
    case '/api/futures':
      return send(req, res, 200, futures.toJSON((sym, kind) => lastClose(kind === 'index' ? 'indices' : 'stocks', sym)));
    case '/api/participants':
      return send(req, res, 200, participants.toJSON());
    case '/api/positions':
      return send(req, res, 200, { ...(await positionsData()), pnl: risk.lastPnl });
    case '/api/risk-alerts': {
      if (req.method === 'POST') { const b = await readJson(req); return send(req, res, 200, b.id ? risk.update(b.id, b) : risk.add(b)); }
      if (req.method === 'DELETE') { await readJson(req).catch(() => ({})); return send(req, res, 200, { removed: risk.remove(q.get('id')) }); }
      return send(req, res, 200, { rules: risk.rules, kinds: RISK_KINDS, telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), connected: up.ready, checkedAt: risk.checkedAt, pnl: risk.lastPnl, error: risk.error });
    }
    case '/api/journal': {
      if (req.method === 'POST') { const b = await readJson(req); return send(req, res, 200, (Array.isArray(b.trades) ? b.trades : [b]).slice(0, 500).map((t) => journal.upsert(t))); }
      if (req.method === 'DELETE') { await readJson(req).catch(() => ({})); return send(req, res, 200, { removed: journal.remove(q.get('id')) }); }
      return send(req, res, 200, { trades: journal.trades });
    }
    case '/api/news':
      return send(req, res, 200, { ...news.toJSON(), enabled: env.NEWS !== 'off' });
    case '/api/alerts':
      return send(req, res, 200, { alerts: alertsSince(+q.get('since') || 0) });
    default:
      return send(req, res, 404, { error: 'not found' });
  }
}

async function upstoxRoute(req, res, url) {
  if (url.pathname === '/upstox/login') {
    if (!up.canLogin) return page(res, 400, 'Upstox is not set up', 'Set UPSTOX_API_KEY and UPSTOX_API_SECRET (see the README), restart the server, then open this page again.');
    res.writeHead(302, { Location: up.loginUrl(), 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (url.pathname === '/upstox/callback') {
    const code = url.searchParams.get('code');
    if (!code) return page(res, 400, 'Upstox login was not completed', url.searchParams.get('error_description') || 'Upstox did not send an authorization code.');
    try { await up.exchange(code, url.searchParams.get('state')); }
    catch (e) { return page(res, 400, 'Upstox login failed', e.message); }
    console.log(`[upstox] logged in${up.user ? ' as ' + up.user : ''}; session valid until ${new Date(up.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`);
    streamRetryAt = 0;
    refreshMarket();
    res.writeHead(302, { Location: '/#sectors', 'Cache-Control': 'no-store' });
    return res.end();
  }
  res.writeHead(404); res.end();
}

// The app's files are read and gzipped once (again when one changes on disk) and carry an ETag, so a browser that
// has them asks only whether they changed and gets an empty 304 answer.
const files = new Map();
async function staticFile(file) {
  const st = await fs.stat(file);
  if (!st.isFile()) throw new Error('not a file');
  let f = files.get(file);
  if (!f || f.mtimeMs !== st.mtimeMs || f.size !== st.size) {
    const raw = await fs.readFile(file), type = MIME[path.extname(file)] || 'application/octet-stream';
    const gz = /^(text\/|application\/json|image\/svg)/.test(type) && raw.length > 1024 ? zlib.gzipSync(raw, { level: 9 }) : null;
    f = { mtimeMs: st.mtimeMs, size: st.size, etag: `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`, type, raw, gz };
    files.set(file, f);
  }
  return f;
}
async function serveStatic(req, res, url) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  let f;
  try { f = await staticFile(file); } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  const head = { 'Content-Type': f.type, 'Cache-Control': 'no-cache', ETag: f.etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
  const out = f.gz && wantsGzip(req) ? f.gz : f.raw;
  res.writeHead(200, { ...head, 'Content-Length': out.length, ...(out === f.gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(out);
}

// ---------- PIN login ----------
function clientIp(req) {
  if (TRUST_PROXY) { const x = String(req.headers['x-forwarded-for'] || '').split(',').map((v) => v.trim()).filter(Boolean); if (x.length) return x[x.length - 1]; }
  return req.socket.remoteAddress || '';
}
const isHttps = (req) => !!req.socket.encrypted || (TRUST_PROXY && /^https\b/.test(req.headers['x-forwarded-proto'] || ''));
function html(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
  res.end(body);
}
async function readForm(req) {
  let n = 0; const parts = [];
  for await (const c of req) { n += c.length; if (n > 4096) throw Object.assign(new Error('request too large'), { status: 413 }); parts.push(c); }
  return new URLSearchParams(Buffer.concat(parts).toString('utf8'));
}
async function loginRoute(req, res, url) {
  if (req.method === 'GET') {
    const next = safeNext(url.searchParams.get('next'));
    if (auth.valid(req.headers.cookie)) { res.writeHead(303, { Location: next, 'Cache-Control': 'no-store' }); return res.end(); }
    return html(res, 200, loginPage({ next }));
  }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
  const form = await readForm(req), next = safeNext(form.get('next')), ip = clientIp(req);
  const r = auth.attempt(ip, form.get('pin') || '');
  if (r.ok) {
    res.writeHead(303, { Location: next, 'Cache-Control': 'no-store', 'Set-Cookie': `${COOKIE}=${r.token}; Path=/; Max-Age=${auth.maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}` });
    return res.end();
  }
  const mins = Math.ceil(r.wait / 60000);
  console.warn(`[login] wrong PIN from ${ip}${r.wait ? `; no more tries for ${mins} min` : ''}`);
  return html(res, r.wait ? 429 : 401, loginPage({ next, error: r.wait ? `Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` : `Wrong PIN. ${r.left} more ${r.left === 1 ? 'try' : 'tries'} before a 15-minute wait.` }));
}
// True when the request may go on to the app; otherwise answers it (health check, login, logout, or a PIN request).
async function gate(req, res, url) {
  if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('ok'); return false; }
  if (env.REQUIRE_PIN === '1' && !auth.on) { page(res, 503, 'Set a PIN first', 'This server needs a PIN (REQUIRE_PIN is on) but APP_PIN is empty. Add APP_PIN in your host\'s environment settings; the app opens once the server restarts with it.'); return false; }
  if (!auth.on) return true;
  if (url.pathname === '/login') { await loginRoute(req, res, url); return false; }
  if (url.pathname === '/logout') { res.writeHead(303, { Location: '/login', 'Cache-Control': 'no-store', 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` }); res.end(); return false; }
  if (auth.valid(req.headers.cookie)) return true;
  if (req.method === 'GET' && !url.pathname.startsWith('/api/') && /text\/html/.test(req.headers.accept || '')) html(res, 401, loginPage({ next: safeNext(url.pathname + url.search) }));
  else send(req, res, 401, { error: 'Enter your PIN first: reload the page.' });
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (!(await gate(req, res, url))) return;
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (url.pathname.startsWith('/upstox/')) await upstoxRoute(req, res, url);
    else if (url.pathname === '/universe.json') send(req, res, 200, universe); // the page must see the same list as the server (UNIVERSE_FILE)
    else await serveStatic(req, res, url);
  } catch (e) {
    console.warn(`[api] ${url.pathname}: ${e.message}`);
    if (!res.headersSent) send(req, res, e.status || 502, { error: e.message });
  }
});

export function start() {
  loadCache();
  server.listen(PORT, HOST, () => {
    console.log(`Market Radar on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (${STOCKS.length} stocks, ${universe.indices.length} indices)`);
    if (up.ready) console.log(`Upstox: logged in${up.user ? ' as ' + up.user : ''}, real-time data on.`);
    else if (up.canLogin) console.log(`Upstox: open http://localhost:${PORT}/upstox/login to log in for real-time data.`);
    else console.log('Upstox: not set up, using delayed Yahoo prices. See README to connect.');
    if (!env.TELEGRAM_BOT_TOKEN) console.log('Telegram alerts off: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to turn them on.');
    if (auth.on) console.log('PIN login on (APP_PIN).');
    else if (!/^(127\.|::1$|localhost$)/.test(HOST)) console.warn(`Warning: listening on ${HOST} with no PIN. Anyone who can reach this address can see your positions and journal; set APP_PIN to require a PIN.`);
  });
  if (env.NO_FETCH !== '1') {
    // Load the F&O list before the first price fetch (waiting at most 20 s), so the first refresh covers it.
    Promise.race([loadFno(), new Promise((r) => setTimeout(r, 20000))]).finally(marketLoop);
    liveLoop();
    futures.start(); recorder.start(); sweep.start();
    if (env.NSE_PARTICIPANT_URL !== 'off') participants.start();
    if (env.NEWS !== 'off') setTimeout(() => news.start(), 15000).unref(); // after the first price fetch, so movers and names are known
    setInterval(() => risk.check(), 10000).unref();
    setInterval(saveCache, 5 * 60000).unref();
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { saveCacheNow(); process.exit(0); });
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
