#!/usr/bin/env node
// Market Radar server: fetches live NSE and crypto data, caches it, serves the web app and runs the alert bot.
// No dependencies; needs Node.js 18+.
import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { yahooChart, binanceKlines, nseOptionChain, mapLimit } from './lib/providers.js';
import { onMarket, scanCrypto, alertsSince } from './lib/bot.js';
import { istDateKey, marketStatus, resample } from './public/js/analytics.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const CONCURRENCY = +process.env.CONCURRENCY || 8;
const OPEN_REFRESH = (+process.env.REFRESH_SECONDS || 60) * 1000;
const universe = JSON.parse(readFileSync(path.join(PUB, 'universe.json'), 'utf8'));
const STOCKS = [...new Set(universe.sectors.flatMap((s) => s.stocks))];
const BROAD = ['Nifty 50', 'Sensex', 'Mid Select'];
const primary = {};
for (const s of universe.sectors) for (const sym of s.stocks) if (!primary[sym] || BROAD.includes(primary[sym])) primary[sym] = s.name;

// ---------- daily market data ----------
const market = { asOf: 0, stocks: {}, indices: {}, failed: [], fullAt: {}, body: null };

function mergeDaily(old = [], fresh = []) {
  const m = new Map(old.map((c) => [istDateKey(c[0]), c]));
  for (const c of fresh) m.set(istDateKey(c[0]), c);
  return [...m.values()].sort((a, b) => a[0] - b[0]).slice(-130);
}
async function fetchDaily(ysym, old) {
  const full = !old || !old.length || Date.now() - (market.fullAt[ysym] || 0) > 6 * 3600e3;
  const { meta, candles } = await yahooChart(ysym, { range: full ? '6mo' : '5d', interval: '1d' });
  if (!candles.length) throw new Error('no candles');
  if (full) market.fullAt[ysym] = Date.now();
  const merged = mergeDaily(full ? [] : old, candles);
  // Yahoo's quote fields are fresher than the daily bar during the session.
  const last = merged[merged.length - 1], px = meta.regularMarketPrice;
  if (Number.isFinite(px) && meta.regularMarketTime && istDateKey(meta.regularMarketTime * 1000) === istDateKey(last[0])) {
    last[4] = px; last[2] = Math.max(last[2], px, meta.regularMarketDayHigh || 0); last[3] = Math.min(last[3], px, meta.regularMarketDayLow || Infinity);
    if (meta.regularMarketVolume) last[5] = Math.max(last[5], meta.regularMarketVolume);
  }
  return merged;
}
const yahooOf = (sym) => sym + '.NS';

async function refreshMarket() {
  const t0 = Date.now(), failed = [];
  const jobs = [...STOCKS.map((id) => ({ kind: 'stocks', id, y: yahooOf(id) })), ...universe.indices.map((ix) => ({ kind: 'indices', id: ix.id, y: ix.yahoo }))];
  await mapLimit(jobs, CONCURRENCY, async (j) => {
    try { market[j.kind][j.id] = await fetchDaily(j.y, market[j.kind][j.id]); }
    catch (e) { failed.push(j.id); if (!market.failed.includes(j.id)) console.warn(`[yahoo] ${j.y}: ${e.message}`); }
  });
  market.failed = failed; market.asOf = Date.now(); market.body = null;
  const ok = jobs.length - failed.length;
  console.log(`[market] ${ok}/${jobs.length} symbols in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (ok) onMarket(market.stocks, primary);
}
async function marketLoop() {
  try { await refreshMarket(); } catch (e) { console.error('[market]', e); }
  const st = marketStatus();
  setTimeout(marketLoop, st.open ? OPEN_REFRESH : st.preOpen ? 5 * 60000 : 15 * 60000);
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

const CX_TF = ['5m', '15m', '1h', '4h', '1d'];
const YH_CX = { '5m': ['5m', '5d'], '15m': ['15m', '5d'], '1h': ['60m', '1mo'], '4h': ['60m', '3mo'], '1d': ['1d', '1y'] };
async function cryptoKlines(id, tf, limit) {
  return cached(`cx:${id}:${tf}:${limit}`, 15000, async () => {
    try { return { candles: await binanceKlines(id, tf, limit), source: 'binance' }; }
    catch (e) {
      const coin = universe.crypto.find((x) => x.id === id);
      const [iv, range] = YH_CX[tf];
      let { candles } = await yahooChart(coin.yahoo, { range, interval: iv });
      if (tf === '4h') candles = resample(candles, 240, false);
      return { candles: candles.slice(-limit), source: 'yahoo' };
    }
  });
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function send(req, res, status, obj) {
  const body = Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj));
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && body.length > 1024;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(gz ? zlib.gzipSync(body) : body);
}

async function api(req, res, url) {
  const q = url.searchParams;
  switch (url.pathname) {
    case '/api/health':
      return send(req, res, 200, { ok: true, asOf: market.asOf, symbols: Object.keys(market.stocks).length, failed: market.failed.length });
    case '/api/market': {
      if (!Object.keys(market.stocks).length) return send(req, res, 503, { error: 'Market data not loaded yet (or Yahoo unreachable).' });
      if (!market.body) {
        const pick = (o) => Object.fromEntries(Object.entries(o).map(([k, c]) => [k, round(c.slice(-90))]));
        market.body = Buffer.from(JSON.stringify({ asOf: market.asOf, source: 'yahoo', failed: market.failed, stocks: pick(market.stocks), indices: pick(market.indices) }));
      }
      return send(req, res, 200, market.body);
    }
    case '/api/candles': {
      const id = q.get('symbol') || 'NIFTY', interval = q.get('interval') || '5m';
      if (!['1m', '5m', '15m'].includes(interval)) return send(req, res, 400, { error: 'interval must be 1m, 5m or 15m' });
      const ix = universe.indices.find((x) => x.id === id);
      const ysym = ix ? ix.yahoo : STOCKS.includes(id) ? yahooOf(id) : null;
      if (!ysym) return send(req, res, 404, { error: 'unknown symbol' });
      const { candles } = await cached(`c:${ysym}:${interval}`, 20000, () => yahooChart(ysym, { range: '5d', interval }));
      return send(req, res, 200, { symbol: id, interval, candles: round(candles) });
    }
    case '/api/crypto/klines': {
      const id = q.get('symbol'), tf = q.get('interval') || '15m', limit = Math.min(1000, Math.max(50, +q.get('limit') || 300));
      if (!universe.crypto.some((x) => x.id === id) || !CX_TF.includes(tf)) return send(req, res, 400, { error: 'unknown symbol or interval' });
      return send(req, res, 200, await cryptoKlines(id, tf, limit));
    }
    case '/api/options': {
      const ix = universe.indices.find((x) => x.id === q.get('symbol'));
      if (!ix || !ix.nse) return send(req, res, 404, { error: 'no option chain for this index' });
      return send(req, res, 200, await cached(`o:${ix.nse}`, 60000, () => nseOptionChain(ix.nse)));
    }
    case '/api/alerts':
      return send(req, res, 200, { alerts: alertsSince(+q.get('since') || 0) });
    default:
      return send(req, res, 404, { error: 'not found' });
  }
}

async function serveStatic(req, res, url) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url);
  } catch (e) {
    console.warn(`[api] ${url.pathname}: ${e.message}`);
    if (!res.headersSent) send(req, res, 502, { error: e.message });
  }
});

export function start() {
  server.listen(PORT, HOST, () => {
    console.log(`Market Radar on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (${STOCKS.length} stocks, ${universe.indices.length} indices)`);
    if (!process.env.TELEGRAM_BOT_TOKEN) console.log('Telegram alerts off: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to turn them on.');
  });
  if (process.env.NO_FETCH !== '1') {
    marketLoop();
    const coins = (process.env.ALERT_CRYPTO ? process.env.ALERT_CRYPTO.split(',') : universe.crypto.map((c) => c.id)).map((id) => universe.crypto.find((c) => c.id === id.trim())).filter(Boolean);
    const tf = process.env.ALERT_TF || '15m';
    const opts = { len: +process.env.ALERT_LEN || 21, atrLen: 10, mult: +process.env.ALERT_MULT || 1.5 };
    const loop = async () => { await scanCrypto((id, t, l) => cryptoKlines(id, t, l).then((r) => r.candles), coins, tf, opts); setTimeout(loop, 60000); };
    loop();
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
