// Upstox API client: OAuth login, instrument list, candles, quotes, option chain,
// and the V3 WebSocket market feed (protobuf, decoded here without dependencies).
// Endpoints and the feed schema follow Upstox's official SDKs (upstox-nodejs / upstox-python).
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { istDateKey, istParts, chainRow } from '../public/js/analytics.js';

const IST = 330 * 60000, DAY = 86400000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errMsg = (j) => {
  const e = j && j.errors && j.errors[0];
  return e ? `: ${e.message || e.errorCode || ''}` : j && j.message ? `: ${j.message}` : '';
};

// Upstox access tokens stop working at 03:30 IST the next morning.
export function tokenExpiry(issuedAt = Date.now()) {
  const p = istParts(issuedAt);
  let exp = Date.UTC(p.y, p.m - 1, p.d, 3, 30) - IST;
  if (exp <= issuedAt) exp += DAY;
  return exp;
}

// ---------- response parsing ----------
// Candles arrive newest first as [isoTime, o, h, l, c, volume, oi].
export function parseCandles(j) {
  const rows = (j && j.data && j.data.candles) || [];
  return rows
    .map((r) => [Date.parse(r[0]), +r[1], +r[2], +r[3], +r[4], +r[5] || 0])
    .filter((c) => c.slice(0, 5).every(Number.isFinite))
    .sort((a, b) => a[0] - b[0]);
}
// Full market quote: data is keyed like "NSE_EQ:RELIANCE"; instrument_token holds "NSE_EQ|INE002A01018".
export function parseQuotes(j) {
  const out = new Map();
  for (const [alias, q] of Object.entries((j && j.data) || {})) {
    if (!q || !Number.isFinite(q.last_price)) continue;
    const o = q.ohlc || {};
    const prevClose = Number.isFinite(q.prev_close_price) ? q.prev_close_price : Number.isFinite(q.net_change) ? q.last_price - q.net_change : NaN;
    const v = { ltp: q.last_price, open: o.open, high: o.high, low: o.low, vol: q.volume, prevClose, t: Number(q.last_trade_time) || 0,
      oi: q.oi, tbq: q.total_buy_quantity, tsq: q.total_sell_quantity, atp: q.average_price };
    if (q.instrument_token) out.set(q.instrument_token, v);
    out.set(alias, v);
  }
  return out;
}
export function normalizeUpstoxChain(symbol, j, expiry) {
  const rows = (j && j.data) || [];
  const side = (o) => {
    const m = (o && o.market_data) || {}, g = (o && o.option_greeks) || {};
    return { oi: m.oi, chg: (m.oi || 0) - (m.prev_oi ?? m.oi ?? 0), vol: m.volume, ltp: m.ltp || null, ltpChg: m.ltp && m.close_price > 0 ? m.ltp - m.close_price : null, iv: g.iv || null, key: (o && o.instrument_key) || null };
  };
  const strikes = rows.map((r) => chainRow(r.strike_price, side(r.call_options), side(r.put_options)))
    .filter((x) => Number.isFinite(x.k)).sort((a, b) => a.k - b.k);
  const withSpot = rows.find((r) => Number.isFinite(r.underlying_spot_price));
  return { symbol, expiry: expiry || (rows[0] && String(rows[0].expiry).slice(0, 10)), underlying: withSpot ? withSpot.underlying_spot_price : NaN, strikes };
}

// ---------- protobuf (MarketDataFeedV3.proto) ----------
function varint(u8, p) {
  let v = 0, mul = 1, b;
  do { b = u8[p++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
  return [v, p];
}
// Walk the fields of one message: yields {f: field number, w: wire type, v | d | s,e}.
function* fields(u8, p, end) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  while (p < end) {
    let tag, n; [tag, p] = varint(u8, p);
    const f = Math.floor(tag / 8), w = tag % 8;
    if (w === 0) { [n, p] = varint(u8, p); yield { f, w, v: n }; }
    else if (w === 1) { yield { f, w, d: dv.getFloat64(p, true) }; p += 8; }
    else if (w === 2) { [n, p] = varint(u8, p); yield { f, w, s: p, e: p + n }; p += n; }
    else if (w === 5) p += 4;
    else throw new Error(`unsupported protobuf wire type ${w}`);
  }
}
const td = new TextDecoder();
function ltpc(u8, s, e, out) { // LTPC: ltp=1 double, ltt=2 int64, cp=4 double
  for (const x of fields(u8, s, e)) {
    if (x.f === 1 && x.w === 1) out.ltp = x.d;
    else if (x.f === 2 && x.w === 0) out.ltt = x.v;
    else if (x.f === 4 && x.w === 1) out.cp = x.d;
  }
}
function marketOHLC(u8, s, e, out) { // MarketOHLC: repeated OHLC ohlc=1 (interval=1, open..close=2..5, vol=6, ts=7)
  for (const x of fields(u8, s, e)) {
    if (x.f !== 1 || x.w !== 2) continue;
    const o = {};
    for (const y of fields(u8, x.s, x.e)) {
      if (y.f === 1 && y.w === 2) o.interval = td.decode(u8.subarray(y.s, y.e));
      else if (y.w === 1 && y.f >= 2 && y.f <= 5) o[['', '', 'open', 'high', 'low', 'close'][y.f]] = y.d;
      else if (y.f === 6 && y.w === 0) o.vol = y.v;
      else if (y.f === 7 && y.w === 0) o.ts = y.v;
    }
    if (o.interval === '1d') out.day = o;
  }
}
// MarketFullFeed doubles: average traded price (today's VWAP), open interest, total bid and ask quantity waiting.
const MFF = { 5: 'atp', 7: 'oi', 9: 'tbq', 10: 'tsq' };
function feed(u8, s, e) { // Feed: ltpc=1 | fullFeed=2 {marketFF=1 | indexFF=2} | firstLevelWithGreeks=3
  const out = {};
  for (const x of fields(u8, s, e)) {
    if (x.w !== 2) continue;
    if (x.f === 1) ltpc(u8, x.s, x.e, out);
    else if (x.f === 2) {
      for (const y of fields(u8, x.s, x.e)) {
        if (y.w !== 2) continue;
        for (const z of fields(u8, y.s, y.e)) {
          if (z.f === 1 && z.w === 2) ltpc(u8, z.s, z.e, out);
          else if (y.f === 1 && z.f === 4 && z.w === 2) marketOHLC(u8, z.s, z.e, out); // MarketFullFeed.marketOHLC
          else if (y.f === 1 && z.f === 6 && z.w === 0) out.vtt = z.v;                 // MarketFullFeed.vtt
          else if (y.f === 1 && z.w === 1 && MFF[z.f]) out[MFF[z.f]] = z.d;            // atp, oi, tbq, tsq
          else if (y.f === 2 && z.f === 2 && z.w === 2) marketOHLC(u8, z.s, z.e, out); // IndexFullFeed.marketOHLC
        }
      }
    } else if (x.f === 3) {
      for (const z of fields(u8, x.s, x.e)) {
        if (z.f === 1 && z.w === 2) ltpc(u8, z.s, z.e, out);
        else if (z.f === 4 && z.w === 0) out.vtt = z.v;
      }
    }
  }
  return out;
}
// FeedResponse: type=1 enum, feeds=2 map<string, Feed>, currentTs=3 int64, marketInfo=4
export function decodeFeedResponse(u8) {
  const out = { type: 0, ts: 0, feeds: {} };
  for (const x of fields(u8, 0, u8.length)) {
    if (x.f === 1 && x.w === 0) out.type = x.v;
    else if (x.f === 3 && x.w === 0) out.ts = x.v;
    else if (x.f === 2 && x.w === 2) {
      let key = '', val = null;
      for (const y of fields(u8, x.s, x.e)) {
        if (y.f === 1 && y.w === 2) key = td.decode(u8.subarray(y.s, y.e));
        else if (y.f === 2 && y.w === 2) val = feed(u8, y.s, y.e);
      }
      if (key && val) out.feeds[key] = val;
    }
  }
  return out;
}

// ---------- client ----------
// Instruments file rows -> [[symbol, key], ...] for NSE equities, the equities with stock futures (F&O list),
// each one's futures as {symbol: [[expiry date, key], ...]} nearest first, index futures the same way keyed by the
// index's instrument key (ifut), and every option contract as {key: [underlying, strike, 'CE' | 'PE', expiry, lot]}.
export function parseInstruments(all) {
  const eq = all.filter((x) => x.segment === 'NSE_EQ' && x.trading_symbol && x.instrument_key);
  eq.sort((a, b) => (a.instrument_type === 'EQ' ? 0 : 1) - (b.instrument_type === 'EQ' ? 0 : 1));
  const list = [], seen = new Set(), symOfKey = new Map();
  for (const x of eq) if (!seen.has(x.trading_symbol)) { seen.add(x.trading_symbol); list.push([x.trading_symbol, x.instrument_key]); symOfKey.set(x.instrument_key, x.trading_symbol); }
  const fno = new Set(), fut = {}, ifut = {}, opt = {};
  const expOf = (x) => (typeof x.expiry === 'number' ? istDateKey(x.expiry) : x.expiry ? String(x.expiry).slice(0, 10) : '');
  for (const x of all) {
    if (x.segment !== 'NSE_FO' || !x.instrument_key) continue;
    const uk = String(x.underlying_key || '');
    if (x.instrument_type === 'CE' || x.instrument_type === 'PE') {
      const name = x.underlying_symbol || x.name || symOfKey.get(uk);
      if (name && Number.isFinite(+x.strike_price) && expOf(x)) opt[x.instrument_key] = [name, +x.strike_price, x.instrument_type, expOf(x), +x.lot_size || null];
      continue;
    }
    if (x.instrument_type !== 'FUT') continue;
    const ex = expOf(x);
    if (uk && !uk.startsWith('NSE_EQ')) { if (ex) (ifut[uk] ||= []).push([ex, x.instrument_key]); continue; } // index futures
    const sym = symOfKey.get(uk) || (!uk && x.underlying_type === 'EQUITY' ? x.underlying_symbol : null);
    if (!sym || !seen.has(sym)) continue;
    fno.add(sym);
    if (ex) (fut[sym] ||= []).push([ex, x.instrument_key]);
  }
  for (const l of [...Object.values(fut), ...Object.values(ifut)]) l.sort((a, b) => a[0].localeCompare(b[0]));
  return { list, fno: [...fno].sort(), fut, ifut, opt };
}

export class Upstox {
  constructor(o = {}) {
    this.apiKey = o.apiKey || ''; this.secret = o.apiSecret || ''; this.redirect = o.redirectUri || '';
    this.base = (o.base || 'https://api.upstox.com').replace(/\/$/, '');
    this.instrumentsUrl = o.instrumentsUrl || 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
    this.tokenFile = o.tokenFile; this.cacheFile = o.cacheFile; this.log = o.log || console.log;
    this.token = null; this.user = ''; this.expiresAt = 0; this.error = '';
    this.states = new Map(); this.pastCache = new Map(); this.expiries = new Map();
    this.ws = null; this.feed = 'off'; this.lastTick = 0; this.streamStartedAt = 0; this.decodeErrors = 0;
    if (o.accessToken) this.setToken({ access_token: o.accessToken });
    else this.loadToken();
  }
  get canLogin() { return !!(this.apiKey && this.secret && this.redirect); }
  get ready() { return !!this.token && Date.now() < this.expiresAt; }
  status() {
    return { configured: this.canLogin || !!this.token, canLogin: this.canLogin, connected: this.ready, user: this.user, expiresAt: this.ready ? this.expiresAt : 0, feed: this.ready ? this.feed : 'off', lastTick: this.lastTick, error: this.error };
  }

  // OAuth: send the browser to Upstox, then trade the returned code for an access token.
  loginUrl() {
    const state = randomUUID();
    this.states.set(state, Date.now());
    for (const [k, t] of this.states) if (Date.now() - t > 15 * 60000) this.states.delete(k);
    return `${this.base}/v2/login/authorization/dialog?` + new URLSearchParams({ response_type: 'code', client_id: this.apiKey, redirect_uri: this.redirect, state });
  }
  async exchange(code, state) {
    if (!state || !this.states.has(state)) throw new Error('This login link has expired or was not started from this server. Start again.');
    this.states.delete(state);
    const r = await fetch(this.base + '/v2/login/authorization/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'Api-Version': '2.0' },
      body: new URLSearchParams({ code, client_id: this.apiKey, client_secret: this.secret, redirect_uri: this.redirect, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Upstox did not issue a token (HTTP ${r.status}${errMsg(j)})`);
    this.setToken(j);
    this.saveToken();
  }
  setToken(j) { this.token = j.access_token; this.user = j.user_name || j.user_id || ''; this.expiresAt = j.expiresAt || tokenExpiry(Date.now()); this.error = ''; }
  loadToken() {
    if (!this.tokenFile) return;
    try { const j = JSON.parse(readFileSync(this.tokenFile, 'utf8')); if (j.access_token && j.expiresAt > Date.now()) this.setToken(j); } catch { /* no saved login */ }
  }
  saveToken() {
    if (!this.tokenFile) return;
    try { writeFileSync(this.tokenFile, JSON.stringify({ access_token: this.token, user_name: this.user, expiresAt: this.expiresAt }), { mode: 0o600 }); }
    catch (e) { this.log(`[upstox] could not save the login: ${e.message}`); }
  }
  dropToken(reason) {
    this.token = null; this.error = reason; this.stopStream(); this.feed = 'off';
    if (this.tokenFile) try { rmSync(this.tokenFile, { force: true }); } catch { /* ignore */ }
  }

  async api(path, params, body) {
    if (!this.ready) throw new Error('Upstox is not logged in');
    const url = this.base + path + (params ? '?' + new URLSearchParams(params) : '');
    const headers = { Authorization: `Bearer ${this.token}`, Accept: 'application/json', 'Api-Version': '2.0', ...(body ? { 'Content-Type': 'application/json' } : {}) };
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
      if (r.status === 429 && attempt < 3) { await sleep(1200 * (attempt + 1)); continue; }
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { this.dropToken('Your Upstox login has expired. Log in again.'); throw new Error(this.error); }
      if (!r.ok || j.status === 'error') throw new Error(`Upstox ${path.split('/').slice(0, 4).join('/')}: HTTP ${r.status}${errMsg(j)}`);
      return j;
    }
  }

  // NSE equity symbol -> instrument key (e.g. RELIANCE -> NSE_EQ|INE002A01018), downloaded once a day.
  // Daily instruments file (public, no login needed): NSE equity symbol -> instrument key, plus the stocks that
  // have futures, i.e. the F&O list.
  async instruments() {
    const today = istDateKey(Date.now());
    if (this.inst && this.inst.date === today) return this.inst.map;
    let c = null;
    if (this.cacheFile) try { c = JSON.parse(readFileSync(this.cacheFile, 'utf8')); if (c.date !== today || !Array.isArray(c.fno) || !c.fut || !c.opt) c = null; } catch { /* no cache yet */ }
    if (!c) {
      const r = await fetch(this.instrumentsUrl, { signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`Upstox instrument list: HTTP ${r.status}`);
      let buf = Buffer.from(await r.arrayBuffer());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
      c = { date: today, ...parseInstruments(JSON.parse(buf.toString('utf8'))) };
      if (this.cacheFile) try { writeFileSync(this.cacheFile, JSON.stringify(c)); } catch { /* cache is optional */ }
    }
    this.inst = { date: today, map: new Map(c.list), fno: c.fno, fut: c.fut, ifut: c.ifut || {}, opt: c.opt || {} };
    return this.inst.map;
  }
  // The futures contract whose open interest stands for a stock: the nearest expiring after today (on expiry day
  // positions roll to the next month, so the expiring contract's OI would read as unwinding).
  async futureKey(sym) {
    await this.instruments();
    const today = istDateKey(Date.now()), l = (this.inst.fut && this.inst.fut[sym]) || [];
    const f = l.find(([ex]) => ex > today) || l[l.length - 1];
    return f ? f[1] : null;
  }
  // Futures contracts still trading (expiring today or later), nearest first, at most three: [[expiry, key], ...].
  // sym: an F&O stock, or an index's instrument key such as "NSE_INDEX|Nifty 50".
  async futuresChain(sym) {
    await this.instruments();
    const today = istDateKey(Date.now()), l = (sym.includes('|') ? this.inst.ifut[sym] : this.inst.fut[sym]) || [];
    return l.filter(([ex]) => ex >= today).slice(0, 3);
  }
  // What an option contract is: {underlying, strike, type, expiry, lot}, or null when it is not an NSE option.
  async optionMeta(key) {
    await this.instruments();
    const m = this.inst.opt[key];
    return m ? { underlying: m[0], strike: m[1], type: m[2], expiry: m[3], lot: m[4] } : null;
  }
  // What a futures contract is: {underlying: stock symbol or index instrument key, expiry}, or null.
  async futureMeta(key) {
    await this.instruments();
    if (!this.inst.futOf) {
      this.inst.futOf = new Map();
      for (const [u, l] of [...Object.entries(this.inst.fut), ...Object.entries(this.inst.ifut)]) for (const [expiry, k] of l) this.inst.futOf.set(k, { underlying: u, expiry });
    }
    return this.inst.futOf.get(key) || null;
  }
  async fnoSymbols() {
    await this.instruments();
    return this.inst.fno;
  }

  async daily(key, days = 200) {
    const to = istDateKey(Date.now()), from = istDateKey(Date.now() - days * DAY);
    return parseCandles(await this.api(`/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`));
  }
  // Today's minute candles plus the previous few sessions (cached for the day).
  async intraday(key, minutes) {
    const enc = encodeURIComponent(key), today = istDateKey(Date.now()), ck = `${key}:${minutes}:${today}`;
    if (!this.pastCache.has(ck)) {
      if (this.pastCache.size > 40) this.pastCache.clear();
      const to = istDateKey(Date.now() - DAY), from = istDateKey(Date.now() - 8 * DAY);
      this.pastCache.set(ck, parseCandles(await this.api(`/v3/historical-candle/${enc}/minutes/${minutes}/${to}/${from}`)));
    }
    const now = parseCandles(await this.api(`/v3/historical-candle/intraday/${enc}/minutes/${minutes}`));
    const byT = new Map([...this.pastCache.get(ck), ...now].map((c) => [c[0], c]));
    return [...byT.values()].sort((a, b) => a[0] - b[0]);
  }
  // 5-minute candles for the order-flow screen: the previous sessions once a day, then today's on each call.
  async flowCandles(key) {
    const enc = encodeURIComponent(key), today = istDateKey(Date.now());
    this.flowPast ||= new Map();
    let past = this.flowPast.get(key);
    if (!past || past.day !== today) {
      const to = istDateKey(Date.now() - DAY), from = istDateKey(Date.now() - 6 * DAY);
      past = { day: today, c: parseCandles(await this.api(`/v3/historical-candle/${enc}/minutes/5/${to}/${from}`)) };
      this.flowPast.set(key, past);
    }
    const now = parseCandles(await this.api(`/v3/historical-candle/intraday/${enc}/minutes/5`));
    const byT = new Map([...past.c, ...now].map((c) => [c[0], c]));
    return [...byT.values()].sort((a, b) => a[0] - b[0]);
  }
  // Today's candles only (for option contracts, whose earlier sessions are not needed).
  async intradayToday(key, minutes) {
    return parseCandles(await this.api(`/v3/historical-candle/intraday/${encodeURIComponent(key)}/minutes/${minutes}`));
  }
  // Margin Upstox would block for a basket: [{key, qty, side: 1 buy | -1 sell}] as carry-forward (NRML) orders.
  // Returns {required, final (after the hedge benefit), legs: [{span, exposure, premium, total}]}.
  async margin(legs) {
    const j = await this.api('/v2/charges/margin', null, { instruments: legs.map((l) => ({ instrument_key: l.key, quantity: Math.abs(l.qty), transaction_type: l.side > 0 ? 'BUY' : 'SELL', product: 'D' })) });
    const d = j.data || {};
    return { required: d.required_margin, final: d.final_margin, legs: (d.margins || []).map((m) => ({ span: m.span_margin, exposure: m.exposure_margin, premium: m.net_buy_premium, total: m.total_margin })) };
  }
  // Open and closed positions for today (read only: this app never places, changes or cancels orders).
  async positions() {
    const j = await this.api('/v2/portfolio/short-term-positions');
    return (j.data || []).map((p) => ({
      key: p.instrument_token, symbol: p.tradingsymbol || p.trading_symbol || '', exchange: p.exchange, product: p.product, qty: +p.quantity || 0,
      avg: +p.average_price || 0, ltp: +p.last_price || 0, close: +p.close_price || 0, pnl: +p.pnl || 0, realised: +p.realised || 0, unrealised: +p.unrealised || 0,
      buyQty: (+p.day_buy_quantity || 0) + (+p.overnight_buy_quantity || 0), sellQty: (+p.day_sell_quantity || 0) + (+p.overnight_sell_quantity || 0),
      buyPrice: +p.buy_price || 0, sellPrice: +p.sell_price || 0, multiplier: +p.multiplier || 1,
    }));
  }
  // Open interest at the close of the last session before today, from a futures contract's daily candles.
  async prevOi(key) {
    const to = istDateKey(Date.now() - DAY), from = istDateKey(Date.now() - 10 * DAY);
    const j = await this.api(`/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`);
    const rows = ((j.data && j.data.candles) || []).map((r) => [Date.parse(r[0]), +r[6]]).filter((r) => r[1] > 0).sort((a, b) => a[0] - b[0]);
    return rows.length ? rows[rows.length - 1][1] : NaN;
  }
  async quotes(keys) {
    const out = new Map();
    for (let i = 0; i < keys.length; i += 500) {
      for (const [k, v] of parseQuotes(await this.api('/v3/market-quote/quotes', { instrument_key: keys.slice(i, i + 500).join(',') }))) out.set(k, v);
    }
    return out;
  }
  // Index or stock (key of the underlying), nearest expiry unless one is given as "2026-12-30".
  async optionChain(key, name, expiry) {
    const today = istDateKey(Date.now());
    let ex = this.expiries.get(key);
    if (!ex || ex.date !== today) {
      const j = await this.api('/v2/option/contract', { instrument_key: key });
      const iso = (c) => (typeof c.expiry === 'number' ? istDateKey(c.expiry) : String(c.expiry).slice(0, 10));
      const dates = [...new Set((j.data || []).map(iso))].filter((d) => d >= today).sort();
      const lot = {};
      for (const c of j.data || []) if (c.lot_size && !lot[iso(c)]) lot[iso(c)] = c.lot_size;
      ex = { date: today, dates, lot };
      this.expiries.set(key, ex);
    }
    if (!ex.dates.length) throw new Error('Upstox lists no upcoming expiry for ' + name);
    const exp = expiry && ex.dates.includes(expiry) ? expiry : ex.dates[0];
    const c = normalizeUpstoxChain(name, await this.api('/v2/option/chain', { instrument_key: key, expiry_date: exp }), exp);
    if (!c.strikes.length) throw new Error('empty option chain');
    return { ...c, expiries: ex.dates, lot: ex.lot[exp] || null };
  }

  // V3 market feed: one WebSocket, "full" mode for LTP, day OHLC and volume. Needs Node 22+ (global WebSocket).
  async startStream(keys, onFeed) {
    this.stopStream();
    if (typeof WebSocket !== 'function') { this.feed = 'poll'; this.error = 'Tick streaming needs Node.js 22 or newer, so quotes are polled every few seconds.'; return false; }
    const j = await this.api('/v3/feed/market-data-feed/authorize');
    const url = j.data && (j.data.authorized_redirect_uri || j.data.authorizedRedirectUri);
    if (!url) throw new Error('Upstox returned no feed URL');
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws; this.streamStartedAt = Date.now();
    ws.onopen = () => {
      ws.send(new TextEncoder().encode(JSON.stringify({ guid: randomUUID(), method: 'sub', data: { mode: 'full', instrumentKeys: keys } })));
      this.feed = 'stream';
      this.log(`[upstox] streaming ${keys.length} instruments`);
    };
    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      let msg;
      try { msg = decodeFeedResponse(new Uint8Array(ev.data)); } catch { this.decodeErrors++; return; }
      let n = 0;
      for (const [k, f] of Object.entries(msg.feeds)) if (Number.isFinite(f.ltp) && f.ltp > 0) { onFeed(k, f); n++; }
      if (n) this.lastTick = Date.now();
    };
    // Node's WebSocket can fire only 'error' (no 'close') when the connection never opens, so both end the stream.
    const closed = (why) => {
      if (this.ws !== ws) return;
      this.ws = null; this.feed = this.ready ? 'poll' : 'off';
      this.log(`[upstox] feed ${why}, polling quotes until it reconnects`);
      try { ws.close(); } catch { /* already closed */ }
    };
    ws.onerror = (e) => closed(`error${e && e.message ? ': ' + e.message : ''}`);
    ws.onclose = () => closed('closed');
    return true;
  }
  stopStream() {
    if (!this.ws) return;
    const ws = this.ws; this.ws = null;
    try { ws.close(); } catch { /* already closed */ }
  }
}
