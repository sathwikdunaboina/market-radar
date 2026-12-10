// Server-side parts of the F&O desk: option-chain recorder, IV history, an option sweep of the F&O stocks (unusual
// activity, IV), futures (OI, basis, rollover), NSE participant positions, risk alerts on your positions and a trade
// journal. Each keeps within the data provider's limits by fetching a little at a time in the background.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as A from '../public/js/analytics.js';

const DAY = 86400000;
const warn = (...a) => console.warn(...a);

// A JSON file loaded once and written atomically, at most every couple of seconds.
export class JsonFile {
  constructor(file, dflt) {
    this.file = file; this.data = dflt; this.timer = null;
    if (file) try { const d = JSON.parse(readFileSync(file, 'utf8')); if (d && typeof d === 'object') this.data = d; } catch { /* first run */ }
  }
  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try { writeFileSync(this.file + '.tmp', JSON.stringify(this.data)); renameSync(this.file + '.tmp', this.file); }
      catch (e) { warn(`[desk] could not save ${this.file}: ${e.message}`); }
    }, 2000);
    if (this.timer.unref) this.timer.unref();
  }
}

// The session a moment belongs to: today from 09:15 IST on a weekday, else the weekday before (holidays aside).
export function sessionDate(now = Date.now()) {
  let t = now;
  for (let i = 0; i < 8; i++) {
    const p = A.istParts(t);
    if (p.dow >= 1 && p.dow <= 5 && (t !== now || p.min >= A.SESSION_OPEN)) return A.istDateKey(t);
    t -= DAY; t = Date.parse(A.istDateKey(t) + 'T23:00:00+05:30');
  }
  return A.istDateKey(now);
}
export const inSession = (now = Date.now()) => A.marketStatus(now).open;
// The expiry whose IV is recorded each day: the first at least a week away, so expiry-day swings in the weekly
// contracts do not distort the history.
export function ivExpiry(expiries, now = Date.now()) {
  const l = [...new Set(expiries || [])].sort().filter((e) => A.yearsLeft(e, now) * 365 >= 0);
  return l.find((e) => A.yearsLeft(e, now) * 365 >= 7) || l[l.length - 1] || null;
}

// ---------- IV history: one at-the-money IV per symbol per session ----------
export class IvHistory {
  constructor(file) { this.f = new JsonFile(file, {}); }
  record(sym, date, iv) {
    if (!(iv > 0)) return;
    const l = (this.f.data[sym] ||= []), i = l.findIndex((x) => x[0] === date);
    if (i >= 0) l[i][1] = +iv.toFixed(2); else { l.push([date, +iv.toFixed(2)]); l.sort((a, b) => a[0].localeCompare(b[0])); }
    if (l.length > 400) l.splice(0, l.length - 400);
    this.f.save();
  }
  get(sym) { return this.f.data[sym] || []; }
  has(sym, date) { return this.get(sym).some((x) => x[0] === date); }
  // Rank of `iv` against the sessions before `date`.
  rank(sym, iv, date) { return A.ivRank(this.get(sym).filter((x) => x[0] < date).map((x) => x[1]), iv); }
}

// ---------- chain recorder: each index's nearest option chain through the session ----------
// One snapshot per index every minute or so: spot, PCR, totals, max pain, ATM strike, IV and straddle, and OI (and
// prices) for the 31 strikes around the money. Today's snapshots are saved so a restart keeps them.
export function chainSnapshot(ch, t) {
  const rows = [...ch.strikes].sort((a, b) => a.k - b.k), os = A.optionsSummary(ch), a = A.atmStats(ch, t);
  if (!os || !a) return null;
  const ai = A.atmIndex(rows, a.spot), keep = rows.slice(Math.max(0, ai - 15), ai + 16), r2 = (x) => (x == null ? null : +(+x).toFixed(2));
  return {
    t, spot: a.spot, exp: ch.expiry, pcr: r2(os.pcr), ce: os.totalCE, pe: os.totalPE, mp: os.maxPain, atm: a.k, iv: r2(a.iv), str: r2(a.straddle),
    k: keep.map((r) => r.k), ceOI: keep.map((r) => r.ceOI), peOI: keep.map((r) => r.peOI), ceLtp: keep.map((r) => r2(r.ceLtp)), peLtp: keep.map((r) => r2(r.peLtp)),
  };
}
export class ChainRecorder {
  constructor({ getChain, ids, every, file }) {
    Object.assign(this, { getChain, ids, every });
    this.f = new JsonFile(file, { day: '', snaps: {} });
    this.busy = false; this.last = {}; this.errors = {};
  }
  get day() { return this.f.data.day; }
  series(id) { return this.f.data.day === sessionDate() ? this.f.data.snaps[id] || [] : []; }
  async tick(now = Date.now()) {
    if (this.busy || !inSession(now)) return;
    this.busy = true;
    try {
      const today = A.istDateKey(now);
      if (this.f.data.day !== today) this.f.data = { day: today, snaps: {} };
      for (const id of this.ids()) {
        if (now - (this.last[id] || 0) < this.every()) continue;
        this.last[id] = now;
        try {
          const ch = await this.getChain(id);
          const s = ch && ch.strikes && ch.strikes.length ? chainSnapshot(ch, now) : null;
          if (!s) continue;
          (this.f.data.snaps[id] ||= []).push(s);
          delete this.errors[id];
        } catch (e) { if (!this.errors[id]) warn(`[record] ${id}: ${e.message}`); this.errors[id] = e.message; }
      }
      this.f.save();
    } finally { this.busy = false; }
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick(), 5000); if (this.timer.unref) this.timer.unref(); } }
}

// ---------- option sweep: every F&O stock's chain in turn ----------
// Unusual activity and at-the-money IV and straddle for each stock (and index), about one chain every few seconds,
// and after 14:30 IST the day's IV for the IV history (from the expiry at least a week away).
export class OptionSweep {
  constructor({ getChain, syms, gap, ivHist, units = () => 'qty' }) {
    Object.assign(this, { getChain, syms, gap, ivHist, units });
    this.s = new Map(); this.busy = false; this.lastAt = 0; this.source = '';
  }
  setSource(name) { if (name !== this.source) { this.source = name; this.s.clear(); } }
  async pump(now = Date.now()) {
    if (this.busy || now - this.lastAt < this.gap()) return;
    const list = this.syms();
    if (!list.length) return;
    for (const k of this.s.keys()) if (!list.includes(k)) this.s.delete(k);
    let sym = null, oldest = Infinity;
    for (const x of list) { const at = (this.s.get(x) || {}).at || 0; if (at < oldest) { oldest = at; sym = x; } }
    if (!sym) return;
    this.busy = true; this.lastAt = now;
    const src = this.source, st = this.s.get(sym) || { at: 0 };
    st.at = now; this.s.set(sym, st);
    try {
      let ch = await this.getChain(sym);
      const exps = ch.expiries && ch.expiries.length ? ch.expiries : [ch.expiry], want = A.tradeExpiry(exps, now, 0);
      if (want && want !== ch.expiry) ch = await this.getChain(sym, want);
      if (src !== this.source) return;
      const a = A.atmStats(ch, now), os = A.optionsSummary(ch);
      Object.assign(st, {
        err: '', expiry: ch.expiry, lot: ch.lot || null, spot: a ? a.spot : NaN, iv: a ? a.iv : NaN, straddle: a ? a.straddle : NaN, days: a ? a.days : NaN,
        pcr: os ? os.pcr : NaN, maxPain: os ? os.maxPain : NaN,
        unusual: A.unusualOptions(ch, { sym, lot: ch.lot || 1, units: ch.source === 'nse' ? 'contracts' : this.units() }).slice(0, 5),
      });
      // The day's IV for the history, once the session is well under way.
      const date = sessionDate(now), late = A.istParts(now).min >= 14 * 60 + 30 || !inSession(now);
      if (this.ivHist && late && !this.ivHist.has(sym, date)) {
        const e = ivExpiry(exps, now), c2 = e && e !== ch.expiry ? await this.getChain(sym, e) : ch, a2 = A.atmStats(c2, now);
        if (a2 && a2.iv > 0) this.ivHist.record(sym, date, a2.iv);
      }
    } catch (e) { st.err = e.message; } finally { this.busy = false; }
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.pump(), 500); if (this.timer.unref) this.timer.unref(); } }
  toJSON(now = Date.now()) {
    const date = sessionDate(now), atm = {}, unusual = [];
    let done = 0;
    for (const [sym, st] of this.s) {
      if (!st.expiry) continue;
      done++;
      const rk = this.ivHist && st.iv > 0 ? this.ivHist.rank(sym, st.iv, date) : null;
      atm[sym] = { iv: st.iv, straddle: st.straddle, spot: st.spot, expiry: st.expiry, days: st.days, pcr: st.pcr, maxPain: st.maxPain, lot: st.lot, at: st.at,
        rank: rk ? rk.rank : null, pct: rk ? rk.pct : null, n: rk ? rk.n : this.ivHist ? this.ivHist.get(sym).filter((x) => x[0] < date).length : 0 };
      for (const u of st.unusual || []) unusual.push({ ...u, at: st.at });
    }
    unusual.sort((a, b) => b.score - a.score || b.turnover - a.turnover);
    return { source: this.source, total: this.syms().length, done, atm, unusual: unusual.slice(0, 60) };
  }
}

// ---------- futures: open interest, prices, basis, rollover ----------
// Every contract still trading for each F&O stock and index, quoted together about once a minute; the previous
// session's OI of the contract that stands for each stock (see Upstox.futureKey) fetched one a second; and an
// intraday OI history of that contract for OI-change scans. Also feeds the order-flow book its OI.
export class FuturesBook {
  constructor({ up, stocks, indices, every, onOi = () => {} }) {
    Object.assign(this, { up, stocks, indices, every, onOi });
    this.day = ''; this.chain = {}; this.main = {}; this.prev = {}; this.q = new Map(); this.hist = {}; this.quotedAt = 0; this.busy = false; this.error = '';
  }
  async tick(now = Date.now()) {
    if (this.busy || !this.up.ready) return;
    this.busy = true;
    try {
      const today = A.istDateKey(now);
      if (this.day !== today) { this.day = today; this.chain = {}; this.main = {}; this.prev = {}; this.hist = {}; this.q.clear(); }
      const names = [...this.stocks(), ...this.indices().map((ix) => ix.id)];
      for (const sym of this.stocks()) if (!(sym in this.chain)) { this.chain[sym] = await this.up.futuresChain(sym).catch(() => []); this.main[sym] = await this.up.futureKey(sym).catch(() => null); }
      for (const ix of this.indices()) if (!(ix.id in this.chain)) { const l = await this.up.futuresChain(ix.key).catch(() => []); this.chain[ix.id] = l; this.main[ix.id] = (l.find(([e]) => e > today) || l[0] || [])[1] || null; }
      const missing = names.find((s) => this.main[s] && !(s in this.prev));
      if (missing) {
        this.prev[missing] = NaN;
        try { this.prev[missing] = await this.up.prevOi(this.main[missing]); } catch (e) { warn(`[futures] previous OI ${missing}: ${e.message}`); }
      }
      if (now - this.quotedAt > this.every()) {
        this.quotedAt = now;
        const keys = [...new Set(names.flatMap((s) => (this.chain[s] || []).map((x) => x[1])))];
        const q = keys.length ? await this.up.quotes(keys) : new Map();
        for (const k of keys) { const r = q.get(k); if (r) this.q.set(k, { ltp: r.ltp, oi: r.oi, vol: r.vol }); }
        for (const s of names) {
          const r = this.q.get(this.main[s]);
          if (r && r.oi > 0) { const h = (this.hist[s] ||= []); if (!h.length || h[h.length - 1][1] !== r.oi || now - h[h.length - 1][0] > 5 * 60000) h.push([now, r.oi]); if (h.length > 500) h.shift(); }
        }
        this.error = '';
      }
      for (const s of this.stocks()) { const r = this.q.get(this.main[s]); this.onOi(s, r ? r.oi : NaN, this.prev[s]); }
    } catch (e) { if (this.error !== e.message) warn(`[futures] ${e.message}`); this.error = e.message; } finally { this.busy = false; }
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick(), 1000); if (this.timer.unref) this.timer.unref(); } }
  // OI of a symbol's main contract `mins` minutes ago, from the intraday history.
  oiAgo(sym, mins, now = Date.now()) {
    const h = this.hist[sym] || [], t = now - mins * 60000;
    let v = NaN;
    for (const [at, oi] of h) { if (at <= t) v = oi; else break; }
    return v;
  }
  toJSON(spotOf = () => NaN, now = Date.now()) {
    const rows = [];
    const add = (sym, kind) => {
      const l = this.chain[sym] || [];
      if (!l.length) return;
      const contracts = l.map(([expiry, key]) => ({ expiry, ...(this.q.get(key) || {}), main: key === this.main[sym] }));
      const m = contracts.find((c) => c.main) || {};
      rows.push({ sym, kind, spot: spotOf(sym, kind), contracts, oi: m.oi ?? null, prevOi: Number.isFinite(this.prev[sym]) ? this.prev[sym] : null,
        oi15: this.oiAgo(sym, 15, now), oi60: this.oiAgo(sym, 60, now), hist: kind === 'index' ? (this.hist[sym] || []) : undefined });
    };
    for (const ix of this.indices()) add(ix.id, 'index');
    for (const s of this.stocks()) add(s, 'stock');
    return { asOf: this.quotedAt, connected: this.up.ready, error: this.error, rows: rows.map((r) => ({ ...r, oi15: Number.isFinite(r.oi15) ? r.oi15 : null, oi60: Number.isFinite(r.oi60) ? r.oi60 : null })) };
  }
}

// ---------- NSE participant-wise open interest (FII, DII, client, pro) ----------
// NSE publishes one file per session in the evening. The last few weeks are fetched once, then each new day; a day
// with no file is a holiday (or not published yet, so recent ones are tried again later).
export class Participants {
  constructor({ fetchDay, file, keep = 25, pause = 400 }) {
    Object.assign(this, { fetchDay, keep, pause });
    this.f = new JsonFile(file, { days: {}, missing: {} });
    this.busy = false; this.error = ''; this.checkedAt = 0;
  }
  candidates(now = Date.now()) {
    const out = [], p = A.istParts(now);
    for (let i = 0; i < 40 && out.length < this.keep + 10; i++) {
      const t = now - i * DAY, q = A.istParts(t), d = A.istDateKey(t);
      if (q.dow === 0 || q.dow === 6) continue;
      if (i === 0 && p.min < 18 * 60) continue; // today's file comes out in the evening
      out.push(d);
    }
    return out;
  }
  async refresh(now = Date.now()) {
    if (this.busy) return;
    this.busy = true; this.checkedAt = now;
    try {
      const d = this.f.data, recent = new Set(this.candidates(now).slice(0, 3));
      let have = 0;
      for (const date of this.candidates(now)) { // newest first, until `keep` sessions are in hand
        if (have >= this.keep) break;
        if (d.days[date]) { have++; continue; }
        const tried = d.missing[date];
        if (tried && (!recent.has(date) || now - tried < 2 * 3600e3)) continue;
        const rows = await this.fetchDay(date);
        if (rows) { d.days[date] = rows; delete d.missing[date]; have++; } else d.missing[date] = now;
        if (this.pause) await new Promise((r) => setTimeout(r, this.pause));
      }
      const keep = Object.keys(d.days).sort().slice(-this.keep);
      for (const k of Object.keys(d.days)) if (!keep.includes(k)) delete d.days[k];
      for (const k of Object.keys(d.missing)) if (k < keep[0]) delete d.missing[k];
      this.error = '';
      this.f.save();
    } catch (e) { if (this.error !== e.message) warn(`[participants] ${e.message}`); this.error = e.message; } finally { this.busy = false; }
  }
  start() {
    this.refresh();
    if (!this.timer) { this.timer = setInterval(() => this.refresh(), 30 * 60000); if (this.timer.unref) this.timer.unref(); }
  }
  toJSON() {
    const days = Object.keys(this.f.data.days).sort().map((date) => ({ date, rows: this.f.data.days[date] }));
    return { days, error: this.error, checkedAt: this.checkedAt };
  }
}

// ---------- risk alerts on your positions ----------
// Rules: total P&L of today's positions at or below / at or above a value, or an index or stock trading at or below /
// above a level. A rule fires once (Telegram and the alert list), then stays off until you turn it on again.
export const RISK_KINDS = { 'pnl-below': 'P&L at or below', 'pnl-above': 'P&L at or above', 'spot-below': 'Price at or below', 'spot-above': 'Price at or above' };
export class RiskWatch {
  constructor({ file, getPositions, spotOf, notify }) {
    Object.assign(this, { getPositions, spotOf, notify });
    this.f = new JsonFile(file, { rules: [] });
    this.busy = false; this.lastPnl = null; this.checkedAt = 0; this.error = '';
  }
  get rules() { return this.f.data.rules; }
  add(r) {
    if (!RISK_KINDS[r.kind]) throw Object.assign(new Error('unknown alert kind'), { status: 400 });
    const value = +r.value;
    if (!Number.isFinite(value)) throw Object.assign(new Error('value must be a number'), { status: 400 });
    const spot = r.kind.startsWith('spot');
    const sym = spot ? String(r.sym || '').toUpperCase().slice(0, 30) : '';
    if (spot && !sym) throw Object.assign(new Error('a price alert needs a symbol'), { status: 400 });
    const rule = { id: randomUUID().slice(0, 8), kind: r.kind, value, sym, note: String(r.note || '').slice(0, 120), active: true, created: Date.now(), firedAt: 0 };
    this.rules.push(rule);
    if (this.rules.length > 50) this.rules.shift();
    this.f.save();
    return rule;
  }
  update(id, patch) {
    const r = this.rules.find((x) => x.id === id);
    if (!r) throw Object.assign(new Error('no such alert'), { status: 404 });
    if ('active' in patch) { r.active = !!patch.active; if (r.active) r.firedAt = 0; }
    if ('value' in patch && Number.isFinite(+patch.value)) r.value = +patch.value;
    this.f.save();
    return r;
  }
  remove(id) { const n = this.rules.length; this.f.data.rules = this.rules.filter((x) => x.id !== id); this.f.save(); return n !== this.rules.length; }
  async check(now = Date.now()) {
    const live = this.rules.filter((r) => r.active);
    if (this.busy || !live.length) return;
    this.busy = true; this.checkedAt = now;
    try {
      let pnl = null;
      if (live.some((r) => r.kind.startsWith('pnl'))) {
        const pos = await this.getPositions();
        if (pos) { pnl = pos.reduce((a, p) => a + (p.pnl || 0), 0); this.lastPnl = pnl; }
      }
      for (const r of live) {
        const v = r.kind.startsWith('pnl') ? pnl : this.spotOf(r.sym);
        if (v == null || !Number.isFinite(v)) continue;
        const hit = r.kind.endsWith('below') ? v <= r.value : v >= r.value;
        if (!hit) continue;
        r.active = false; r.firedAt = now;
        const rs = (x) => (x < 0 ? '−' : '') + '₹' + A.fmt(Math.abs(x), 0);
        const what = r.kind.startsWith('pnl') ? `Positions P&L ${rs(v)} reached your ${r.kind === 'pnl-below' ? 'stop' : 'target'} of ${rs(r.value)}`
          : `${r.sym} at ${A.fmt(v)} crossed your level ${A.fmt(r.value)}`;
        this.notify({ key: `risk:${r.id}:${now}`, t: now, dir: r.kind === 'pnl-below' || r.kind === 'spot-below' ? -1 : 1, text: what + (r.note ? ` (${r.note})` : '') });
      }
      this.error = '';
      this.f.save();
    } catch (e) { this.error = e.message; } finally { this.busy = false; }
  }
}

// ---------- trade journal ----------
const str = (x, n) => String(x == null ? '' : x).slice(0, n);
const num = (x) => (x === '' || x == null || !Number.isFinite(+x) ? null : +x);
export function cleanTrade(t) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : null;
  if (!date) throw Object.assign(new Error('date must look like 2026-12-10'), { status: 400 });
  const out = {
    id: /^[\w-]{4,40}$/.test(t.id || '') ? t.id : randomUUID().slice(0, 12), date, time: /^\d{1,2}:\d{2}$/.test(t.time || '') ? t.time : '',
    sym: str(t.sym, 40).toUpperCase(), setup: str(t.setup, 40), side: t.side === 'short' ? 'short' : 'long',
    qty: num(t.qty), entry: num(t.entry), exit: num(t.exit), fees: num(t.fees) || 0, pnl: num(t.pnl), notes: str(t.notes, 1000), src: str(t.src, 60),
  };
  if (!out.sym) throw Object.assign(new Error('a trade needs a symbol'), { status: 400 });
  if (out.pnl == null) delete out.pnl;
  return out;
}
export class Journal {
  constructor(file) { this.f = new JsonFile(file, { trades: [] }); }
  get trades() { return this.f.data.trades; }
  upsert(t) {
    const c = cleanTrade(t), i = this.trades.findIndex((x) => x.id === c.id);
    if (i >= 0) this.trades[i] = c; else this.trades.push(c);
    if (this.trades.length > 5000) this.trades.shift();
    this.f.save();
    return c;
  }
  remove(id) { const n = this.trades.length; this.f.data.trades = this.trades.filter((x) => x.id !== id); this.f.save(); return n !== this.trades.length; }
}
