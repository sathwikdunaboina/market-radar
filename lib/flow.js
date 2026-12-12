// Order-flow book for the F&O stocks: 5-minute candles for the previous session and today, kept current between
// fetches from live ticks (or polled quotes), plus futures open interest and the bid and ask quantity waiting.
// Candles for every stock are re-fetched in turn at a gentle rate so the data provider's limits are respected;
// ticks update the bar still forming in between. The browser does the analysis (public/js/analytics.js).
import { istParts, istDateKey, SESSION_OPEN, SESSION_CLOSE } from '../public/js/analytics.js';

const M5 = 300000, IST = 330 * 60000;

// Start of the 5-minute bar holding time t, aligned to the 09:15 IST open; null outside the session.
export function barStart(t) {
  const p = istParts(t);
  if (p.min < SESSION_OPEN || p.min >= SESSION_CLOSE) return null;
  const open = Date.UTC(p.y, p.m - 1, p.d) - IST + SESSION_OPEN * 60000;
  return open + Math.floor((t - open) / M5) * M5;
}
// The last two sessions only.
function lastTwo(c) {
  const days = [...new Set(c.map((x) => istDateKey(x[0])))].slice(-2);
  return c.filter((x) => days.includes(istDateKey(x[0])));
}

export class FlowBook {
  // fetchCandles(sym) -> 5-minute candles; every() -> ms between fetches of one stock; rate: fetches started per second.
  constructor({ fetchCandles, every = () => 360000, rate = 2, parallel = 2, log = console.log } = {}) {
    Object.assign(this, { fetchCandles, every, rate, parallel, log });
    this.s = new Map(); this.inflight = 0; this.timer = null; this.source = ''; this.failed = 0;
  }
  setSymbols(syms) {
    const keep = new Set(syms);
    for (const k of this.s.keys()) if (!keep.has(k)) this.s.delete(k);
    for (const k of syms) if (!this.s.has(k)) this.s.set(k, { c: [], at: 0, vtt: NaN, px: NaN, side: 0, buy: 0, sell: 0, since: 0 });
  }
  // A new source (Upstox after Yahoo, say) starts over: its candles and volumes do not mix with the old ones.
  setSource(name) {
    if (name === this.source) return;
    this.source = name;
    for (const st of this.s.values()) Object.assign(st, { c: [], at: 0, vtt: NaN, px: NaN, side: 0, buy: 0, sell: 0, since: 0 });
  }
  // Fetched candles replace the stored ones; a bar the ticks have already moved past the fetch keeps its tick values.
  setCandles(sym, candles) {
    const st = this.s.get(sym);
    if (!st) return;
    const fresh = lastTwo(candles.map((x) => [x[0], x[1], x[2], x[3], x[4], x[5] || 0]));
    const lastT = fresh.length ? fresh[fresh.length - 1][0] : 0;
    st.c = [...fresh, ...st.c.filter((x) => x[0] > lastT)];
    st.at = Date.now();
  }
  // A live price: ltp, vtt (volume traded today), t (trade time) and, when the feed has them, tbq/tsq/atp/oi.
  onTick(sym, f) {
    const st = this.s.get(sym);
    if (!st || !(f.ltp > 0)) return;
    for (const k of ['tbq', 'tsq', 'atp']) if (Number.isFinite(f[k]) && f[k] >= 0) st[k] = f[k];
    const t = f.t || Date.now(), start = barStart(t), c = st.c, last = c[c.length - 1];
    if (start == null || (last && start < last[0])) return; // outside the session, or a late tick for an older bar
    const today = istDateKey(t);
    if (st.day !== today) { st.day = today; st.vtt = NaN; st.px = NaN; st.side = 0; st.buy = 0; st.sell = 0; st.since = 0; }
    // Volume since the last tick, booked to the side of the price move (an uptick counts as bought, a downtick as
    // sold, an unchanged price as the side before it). An estimate from snapshots, not a record of every trade.
    const dv = Number.isFinite(f.vtt) && Number.isFinite(st.vtt) && f.vtt >= st.vtt ? f.vtt - st.vtt : 0;
    if (Number.isFinite(f.vtt)) st.vtt = f.vtt;
    const side = f.ltp > st.px ? 1 : f.ltp < st.px ? -1 : st.side;
    if (dv > 0 && side) { if (side > 0) st.buy += dv; else st.sell += dv; st.since ||= t; }
    st.px = f.ltp; st.side = side;
    if (last && last[0] === start) { last[2] = Math.max(last[2], f.ltp); last[3] = Math.min(last[3], f.ltp); last[4] = f.ltp; last[5] += dv; }
    else c.push([start, f.ltp, f.ltp, f.ltp, f.ltp, dv]);
    if (c.length > 160) st.c = lastTwo(c);
  }
  setOi(sym, oi, prevOi) {
    const st = this.s.get(sym);
    if (!st) return;
    if (Number.isFinite(oi) && oi > 0) st.oi = oi;
    if (Number.isFinite(prevOi) && prevOi > 0) st.prevOi = prevOi;
  }
  // The book as plain data for the server's disk cache, and back. A restored stock keeps its fetch time, so only
  // the stale ones are fetched again; the volume traded so far today is not kept, so the next tick sets a new base
  // and trades made while the server was down are not booked to either side.
  snapshot() {
    const stocks = {};
    for (const [sym, st] of this.s) {
      if (!st.c.length) continue;
      stocks[sym] = { c: st.c, at: st.at, day: st.day, side: st.side, buy: st.buy, sell: st.sell, since: st.since };
      for (const k of ['oi', 'prevOi', 'tbq', 'tsq', 'atp']) if (Number.isFinite(st[k])) stocks[sym][k] = st[k];
    }
    return { source: this.source, stocks };
  }
  restore(snap) {
    if (!snap || !snap.stocks || typeof snap.stocks !== 'object') return 0;
    this.source = String(snap.source || '');
    let n = 0;
    for (const [sym, x] of Object.entries(snap.stocks)) {
      if (!x || !Array.isArray(x.c) || !x.c.length) continue;
      const st = { c: x.c, at: +x.at || 0, vtt: NaN, px: NaN, day: x.day, side: x.side || 0, buy: +x.buy || 0, sell: +x.sell || 0, since: +x.since || 0 };
      for (const k of ['oi', 'prevOi', 'tbq', 'tsq', 'atp']) if (Number.isFinite(x[k])) st[k] = x[k];
      this.s.set(sym, st); n++;
    }
    return n;
  }

  // Fetch the stock whose candles are oldest, `rate` times a second, at most `parallel` at once. Each stock is
  // fetched again only once `every` has passed, so the rate matters only while the book catches up.
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.pump(), Math.round(1000 / this.rate));
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  due() {
    const now = Date.now(), every = this.every();
    let best = null;
    for (const [sym, st] of this.s) if (now - st.at >= every && (!best || st.at < best[1].at)) best = [sym, st];
    return best && best[0];
  }
  pump() {
    if (this.inflight >= this.parallel || !this.fetchCandles) return;
    const sym = this.due();
    if (!sym) return;
    const st = this.s.get(sym), src = this.source;
    st.at = Date.now(); // a failure waits for the next round too
    this.inflight++;
    this.fetchCandles(sym)
      .then((c) => { if (this.source === src) this.setCandles(sym, c); })
      .catch((e) => { if (this.failed++ < 5) this.log(`[flow] ${sym}: ${e.message}`); })
      .finally(() => { this.inflight--; });
  }
  covered() { let n = 0; for (const st of this.s.values()) if (st.c.length) n++; return n; }

  toJSON() {
    const stocks = {};
    const r = (x) => +x.toFixed(4);
    for (const [sym, st] of this.s) {
      if (!st.c.length) continue;
      stocks[sym] = {
        c: st.c.map((x) => [x[0], r(x[1]), r(x[2]), r(x[3]), r(x[4]), Math.round(x[5])]),
        oi: st.oi ?? null, prevOi: st.prevOi ?? null, tbq: st.tbq ?? null, tsq: st.tsq ?? null, atp: st.atp ?? null,
        tick: st.since ? { buy: Math.round(st.buy), sell: Math.round(st.sell), since: st.since } : null,
      };
    }
    return { source: this.source, total: this.s.size, covered: Object.keys(stocks).length, stocks };
  }
}
