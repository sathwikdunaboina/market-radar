// A fake Upstox API for tests: OAuth token exchange, instruments, candles, quotes, option chain and a WebSocket feed.
import http from 'node:http';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { istDateKey } from '../../public/js/analytics.js';

// ---- a tiny protobuf writer, following MarketDataFeedV3.proto field numbers ----
export const varint = (n) => { const b = []; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 128; b.push(x); } while (n); return b; };
export const tag = (f, w) => varint(f * 8 + w);
export const dbl = (f, v) => { const b = Buffer.alloc(8); b.writeDoubleLE(v); return [...tag(f, 1), ...b]; };
export const int = (f, v) => [...tag(f, 0), ...varint(v)];
export const str = (f, s) => { const b = [...Buffer.from(s)]; return [...tag(f, 2), ...varint(b.length), ...b]; };
export const msg = (f, bytes) => [...tag(f, 2), ...varint(bytes.length), ...bytes];
export const ohlc = (interval, o, h, l, c, vol) => [...str(1, interval), ...dbl(2, o), ...dbl(3, h), ...dbl(4, l), ...dbl(5, c), ...int(6, vol), ...int(7, 1765000000000)];

// Shaped like NSE's fo_mktlots.csv: padded columns, index rows, a section line, then stocks.
export const FNO_CSV = [
  'UNDERLYING                                        ,SYMBOL    ,DEC-26    ,JAN-27    ,FEB-27    ',
  'NIFTY 50                                          ,NIFTY     ,65        ,65        ,65        ',
  'NIFTY BANK                                        ,BANKNIFTY ,30        ,30        ,30        ',
  'Derivatives on Individual Securities              ,          ,          ,          ,          ',
  'AAA LIMITED                                       ,AAA       ,500       ,500       ,500       ',
  'BBB LIMITED                                       ,BBB       ,1200      ,1200      ,1200      ',
].join('\r\n');

export function fakeUpstox({ stream = false } = {}) {
  let calls = 0;
  const DAY = 86400000, now = Date.now(), iso = (t) => new Date(t + 330 * 60000).toISOString().replace('Z', '+05:30').replace(/\.\d+/, '');
  const instruments = zlib.gzipSync(JSON.stringify([
    { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'AAA', instrument_key: 'NSE_EQ|INE000A00001' },
    { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'BBB', instrument_key: 'NSE_EQ|INE000B00002' },
    { segment: 'NSE_FO', instrument_type: 'CE', trading_symbol: 'AAA 100 CE', instrument_key: 'NSE_FO|1' },
    { segment: 'NSE_FO', instrument_type: 'CE', trading_symbol: 'AAA 110 CE', instrument_key: 'NSE_FO|11', underlying_key: 'NSE_EQ|INE000A00001', underlying_symbol: 'AAA', strike_price: 110, expiry: now + 20 * DAY, lot_size: 500 },
    { segment: 'NSE_FO', instrument_type: 'FUT', trading_symbol: 'AAA FUT 26 JAN 27', instrument_key: 'NSE_FO|4', underlying_key: 'NSE_EQ|INE000A00001', underlying_type: 'EQUITY', underlying_symbol: 'AAA', expiry: now + 48 * DAY },
    { segment: 'NSE_FO', instrument_type: 'FUT', trading_symbol: 'AAA FUT 29 DEC 26', instrument_key: 'NSE_FO|2', underlying_key: 'NSE_EQ|INE000A00001', underlying_type: 'EQUITY', underlying_symbol: 'AAA', expiry: now + 20 * DAY },
    { segment: 'NSE_FO', instrument_type: 'FUT', trading_symbol: 'NIFTY FUT 29 DEC 26', instrument_key: 'NSE_FO|3', underlying_key: 'NSE_INDEX|Nifty 50', underlying_type: 'INDEX', underlying_symbol: 'NIFTY', expiry: now + 20 * DAY },
  ]));
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname);
    srv.paths.push(url.pathname);
    const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (p === '/fo_mktlots.csv') { res.writeHead(200, { 'Content-Type': 'text/csv' }); return res.end(FNO_CSV); }
    if (p === '/NSE.json.gz') { res.writeHead(200, { 'Content-Type': 'application/gzip' }); return res.end(instruments); }
    if (p === '/v2/login/authorization/token') {
      let body = ''; req.on('data', (d) => (body += d));
      return req.on('end', () => {
        const f = new URLSearchParams(body);
        if (f.get('code') === 'good' && f.get('client_secret') === 'sec' && f.get('grant_type') === 'authorization_code') json(200, { access_token: 'tok-123', user_name: 'Test User' });
        else json(400, { status: 'error', errors: [{ message: 'Invalid code' }] });
      });
    }
    if (req.headers.authorization !== 'Bearer tok-123') return json(401, { status: 'error', errors: [{ message: 'Invalid token' }] });
    let m;
    if ((m = p.match(/^\/v3\/historical-candle\/intraday\/(.+)\/minutes\/(\d+)$/))) return json(200, { status: 'success', data: { candles: [[iso(now - 6 * 60000), 100, 101, 99, 100.5, 10, 0], [iso(now - 3 * 60000), 100.5, 102, 100, 101.5, 12, 0]] } });
    if ((m = p.match(/^\/v3\/historical-candle\/(.+)\/minutes\/(\d+)\/([\d-]+)\/([\d-]+)$/))) return json(200, { status: 'success', data: { candles: [[iso(now - DAY), 99, 100, 98, 99.5, 10, 0]] } });
    if ((m = p.match(/^\/v3\/historical-candle\/(.+)\/days\/1\/([\d-]+)\/([\d-]+)$/))) {
      const base = m[1].startsWith('NSE_INDEX') ? 26000 : 100;
      const oi = m[1].startsWith('NSE_FO') ? 5000 : 0; // futures carry open interest
      return json(200, { status: 'success', data: { candles: Array.from({ length: 60 }, (_, i) => { const c = base * (1 + i / 1000); return [iso(now - (i + 1) * DAY), c, c * 1.01, c * 0.99, c, 1000 + i, oi]; }) } });
    }
    if (p === '/v3/market-quote/quotes') {
      calls++;
      const data = {};
      for (const k of url.searchParams.get('instrument_key').split(',')) {
        const idx = k.startsWith('NSE_INDEX'), ltp = idx ? 26100 : 110 + calls;
        data[k.replace('|', ':')] = { instrument_token: k, last_price: ltp, ohlc: { open: ltp - 1, high: ltp + 1, low: ltp - 2, close: ltp }, volume: idx ? 0 : 4321, net_change: 2, last_trade_time: String(Date.now()),
          oi: k.startsWith('NSE_FO') ? 5500 : 0, total_buy_quantity: idx ? 0 : 9000, total_sell_quantity: idx ? 0 : 6000, average_price: idx ? 0 : ltp - 0.5 };
      }
      return json(200, { status: 'success', data });
    }
    const expiries = [istDateKey(now - 7 * DAY), istDateKey(now + 3 * DAY), istDateKey(now + 10 * DAY)];
    const stockKey = (k) => k && k.startsWith('NSE_EQ|');
    if (p === '/v2/option/contract') {
      const k = url.searchParams.get('instrument_key');
      return json(200, { status: 'success', data: expiries.map((e) => ({ expiry: e, lot_size: stockKey(k) ? 500 : 65, underlying_key: k })) });
    }
    if (p === '/v2/option/chain') {
      const e = url.searchParams.get('expiry_date'), k = url.searchParams.get('instrument_key');
      if (!expiries.slice(1).includes(e)) return json(400, { status: 'error', errors: [{ message: 'wrong expiry' }] });
      const spot = stockKey(k) ? 110 : 26100, ks = stockKey(k) ? [100, 105, 110, 115, 120] : [26000, 26050, 26100];
      const far = e === expiries[2] ? 2 : 1;
      return json(200, { status: 'success', data: ks.map((x, i) => ({ expiry: e, strike_price: x, underlying_spot_price: spot,
        call_options: { instrument_key: `NSE_FO|C${x}`, market_data: { oi: 100 * (i + 1), prev_oi: 90, ltp: Math.max(1, spot - x) * far, close_price: 4, volume: 1000 + i }, option_greeks: { iv: 20 + i } },
        put_options: { instrument_key: `NSE_FO|P${x}`, market_data: { oi: 300 - 50 * i, prev_oi: 100, ltp: Math.max(1, x - spot) * far, close_price: 0, volume: 2000 + i }, option_greeks: { iv: 0 } } })) });
    }
    if (p === '/v2/charges/margin' && req.method === 'POST') {
      let body = ''; req.on('data', (d) => (body += d));
      return req.on('end', () => {
        const ins = JSON.parse(body).instruments || [];
        srv.margins.push(ins);
        json(200, { status: 'success', data: { required_margin: 150000 * ins.length, final_margin: 90000 * ins.length, margins: ins.map((x) => ({ span_margin: 100000, exposure_margin: 50000, net_buy_premium: x.transaction_type === 'BUY' ? 2000 : 0, total_margin: 150000 })) } });
      });
    }
    if (p === '/v2/portfolio/short-term-positions') {
      return json(200, { status: 'success', data: [
        { instrument_token: 'NSE_FO|11', tradingsymbol: 'AAA 110 CE', exchange: 'NFO', product: 'D', quantity: 500, average_price: 3, last_price: 4, close_price: 3.5, pnl: 500, realised: 0, unrealised: 500, day_buy_quantity: 500, buy_price: 3 },
        { instrument_token: 'NSE_FO|2', tradingsymbol: 'AAA FUT', exchange: 'NFO', product: 'D', quantity: -500, average_price: 112, last_price: 112.2, pnl: -100, realised: 0, unrealised: -100, day_sell_quantity: 500, sell_price: 112 },
      ] });
    }
    if (p === '/v3/feed/market-data-feed/authorize') {
      const ws = stream ? `ws://127.0.0.1:${srv.address().port}/feed` : 'ws://127.0.0.1:9/feed'; // port 9 refuses connections
      return json(200, { status: 'success', data: { authorized_redirect_uri: ws } });
    }
    json(404, { status: 'error', errors: [{ message: 'no route ' + p }] });
  });
  srv.paths = []; srv.margins = [];
  // A minimal WebSocket endpoint: record the subscription, then push protobuf ticks for every subscribed key.
  srv.subs = [];
  srv.on('upgrade', (req, sock) => {
    sock.on('error', () => {});
    if (!req.url.startsWith('/feed') || !stream) return sock.destroy();
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const frame = (bytes) => { const b = Buffer.from(bytes), n = b.length; return Buffer.concat([Buffer.from(n < 126 ? [0x82, n] : [0x82, 126, n >> 8, n & 255]), b]); };
    let buf = Buffer.alloc(0), timer;
    sock.on('close', () => clearInterval(timer));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        let len = buf[1] & 127, off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4), payload = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((x, i) => x ^ mask[i % 4]));
        const op = buf[0] & 15; buf = buf.subarray(off + 4 + len);
        if (op === 8) { clearInterval(timer); return sock.end(); }
        if (op !== 1 && op !== 2) continue;
        const sub = JSON.parse(payload.toString()); srv.subs.push(sub);
        const ltpc = (ltp) => [...dbl(1, ltp), ...int(2, Date.now()), ...dbl(4, ltp - 5)];
        const tick = () => {
          const entries = sub.data.instrumentKeys.flatMap((k) => {
            const feed = k.startsWith('NSE_INDEX') ? msg(2, msg(2, msg(1, ltpc(26222)))) : msg(2, msg(1, [...msg(1, ltpc(250.5)), ...int(6, 777)]));
            return msg(2, [...str(1, k), ...msg(2, feed)]);
          });
          if (!sock.destroyed) sock.write(frame([...int(1, 1), ...entries, ...int(3, Date.now())]));
        };
        tick(); timer = setInterval(tick, 300);
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

