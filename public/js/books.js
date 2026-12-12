// Book picks: F&O trade plans built from rules described in well-known trading books, each labelled with its source.
// The rules are the books' ideas in our own words, not their text:
//   Trend pullback (Murphy), Volume breakout (Schwager; Murphy) and Quiet range squeeze (Natenberg; McMillan) on
//   completed daily bars; Dalton's value area 80% rule on today's 5-minute bars.
// Each setup then gets an option structure chosen by how option prices compare with the stock's own volatility
// (Natenberg, Sinclair: buy options when cheap, sell when rich, spread in between, as McMillan describes), an expiry
// with time left for the trade (Passarelli on time decay) and a size from your capital and risk per trade (Douglas;
// Zerodha Varsity). The backtest panel shows how the setups did; read it before trading any of them.
import * as A from './analytics.js';
import { $, esc, fD, fT, cls, F, inr, rs, fig, fExp } from './ui.js';
import { getOptions, getSweep } from './data.js';
import { simMinute } from './demo.js';
import { loadStrategy } from './desk.js';

let C; // {S, fnoList, refreshFlow, showChain, openModal, simulated}
const R = A.BOOK_RULES, SET = A.BOOK_SETUPS, M5 = 300000, DAY = 86400000;
const PREF = 'mr-books', B = { cap: 500000, risk: 1, max: 3 };
const LIMITS = { cap: [10000, 1e10], risk: [0.1, 10], max: [1, 6] };
const ST = { ev: null, view: null, bt: null, busy: false, chains: new Map(), trades: new Map(), sweep: null, sweepAt: 0, pricing: null };
const NAME = Object.fromEntries(A.STRATEGIES.map((s) => [s.id, s.name]));
const RULE_BOOKS = {
  cheap: 'Natenberg; Sinclair', rich: 'Natenberg; McMillan', fair: 'McMillan', unknown: 'McMillan', day: 'Dalton', squeeze: 'Natenberg; McMillan',
};
const save = () => { try { localStorage.setItem(PREF, JSON.stringify(B)); } catch { /* storage unavailable */ } };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const lv = (x) => F(x, x >= 1000 ? 1 : 2);
const fR = (x) => (Number.isFinite(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)} R` : '–');
const n0 = (x) => Math.round(x).toLocaleString('en-IN');

export function initBooks(ctx) {
  C = ctx;
  try { Object.assign(B, JSON.parse(localStorage.getItem(PREF) || '{}')); } catch { /* storage unavailable */ }
  for (const key of Object.keys(LIMITS)) {
    const el = $(`#bk-${key}`), [lo, hi] = LIMITS[key];
    el.value = B[key];
    el.addEventListener('change', () => {
      const v = +el.value;
      if (!Number.isFinite(v) || v < lo || v > hi) { el.value = B[key]; return; }
      B[key] = key === 'max' ? Math.round(v) : v; el.value = B[key]; save();
      assemble(); if (C.S.view === 'books') render();
      if (key === 'max') recompute(); // more picks may need more option chains
    });
  }
  $('#v-books').addEventListener('click', (e) => {
    const st = e.target.closest('[data-strat]');
    if (st) { openStrategy(+st.dataset.strat); return; }
    const ch = e.target.closest('[data-chain]');
    if (ch) { C.showChain(ch.dataset.chain, ch.dataset.exp); return; }
    const s = e.target.closest('[data-sym]');
    if (s) C.openModal(s.dataset.sym);
  });
  return { refresh, render, update };
}
// After the market or order flow refresh: scan again with the data already loaded and price the best setups.
function update() { if (C.S.view === 'books') recompute(); }

// The legs of a pick, at its size, into the strategy builder.
function openStrategy(i) {
  const p = ST.view && ST.view.picks[i];
  if (!p || !p.trade) return;
  const lots = Math.max(1, p.size.lots);
  loadStrategy(p.sym, p.trade.expiry, p.trade.legs.map((l) => ({ ...l, lots: l.lots * lots })));
  location.hash = '#strategy';
}

// Everything the screen needs: the order-flow book (today's 5-minute bars and futures OI) and the option sweep (IVs).
async function refresh() {
  try { await Promise.all([C.refreshFlow(), loadSweep()]); } catch (e) { console.error(e); }
  await recompute();
}
async function recompute() {
  if (ST.busy) { ST.again = true; return; }
  ST.busy = true;
  try {
    scan(); assemble(); if (C.S.view === 'books') render();
    await build();
    assemble();
  } catch (e) { console.error(e); } finally { ST.busy = false; }
  if (C.S.view === 'books') render();
  if (ST.again) { ST.again = false; recompute(); }
}
async function loadSweep() {
  const ttl = C.simulated() ? 60000 : 300000;
  if (ST.sweep && Date.now() - ST.sweepAt < ttl) return;
  try { const s = await getSweep(); if (s && s.atm) { ST.sweep = s; ST.sweepAt = Date.now(); } } catch (e) { console.warn(e); }
}

// ---------- the scan: every F&O stock's setups, with the market, futures OI and option prices around them ----------
// The session's own bar is still forming while the market is open; daily setups read only completed bars.
function sessionOpen() { const S = C.S; return C.simulated() ? !!(S.market.sim && S.market.sim.open) : A.marketStatus().open; }
function splitDaily(c) {
  if (!c || !c.length) return { done: [], today: null };
  const last = c[c.length - 1], forming = sessionOpen() && (C.simulated() || A.istDateKey(last[A.T]) === A.istDateKey(Date.now()));
  return forming ? { done: c.slice(0, -1), today: last } : { done: c, today: null };
}
// What happened to a daily setup on the session after its signal, so far.
function swingStatus(s, today) {
  if (!s.dir) return today ? { status: 'live' } : { status: 'ready' };
  if (!today) return { status: 'ready', band: [s.entry - R.chase * s.atr, s.entry + R.chase * s.atr] };
  const o = today[A.O], d = s.dir;
  if (Math.abs(o - s.entry) > R.chase * s.atr || d * (o - s.stop) <= 0) {
    return { status: 'missed', text: `Opened at ${lv(o)}, more than half a day's ATR from the signal close ${lv(s.entry)}. The rule skips these: a gap changes the risk to the stop.` };
  }
  if (d * ((d > 0 ? today[A.L] : today[A.H]) - s.stop) <= 0) return { status: 'stop', text: `Entered at ${lv(o)} and already traded at the stop ${lv(s.stop)} today.` };
  if (d * ((d > 0 ? today[A.H] : today[A.L]) - s.target) >= 0) return { status: 'target', text: `Entered at ${lv(o)} and already reached the target ${lv(s.target)} today.` };
  return { status: 'live', entryPx: o };
}
// The simulated session's clock: its first 5-minute bar plus the simulated minutes.
function flowNow(day) {
  if (!C.simulated()) return Date.now();
  const t0 = day[0][A.T] - (A.istParts(day[0][A.T]).min - A.SESSION_OPEN) * 60000;
  return t0 + simMinute() * 60000;
}
// Dalton's 80% rule on the order-flow book's 5-minute candles (the previous session and today).
function value80(sym) {
  const S = C.S, fl = S.flow && S.flow.map.get(sym);
  if (!fl || !fl.raw || !fl.raw.c) return null;
  const c = fl.raw.c, day = A.lastSession(c);
  if (!day.length) return null;
  const dk = A.istDateKey(day[0][A.T]);
  if (!C.simulated() && dk !== A.istDateKey(Date.now())) return null;
  const prev = A.lastSession(c.filter((b) => A.istDateKey(b[A.T]) < dk));
  const now = flowNow(day), done = day.filter((b) => b[A.T] + M5 <= now);
  const v = A.valueArea80(prev, done, R);
  if (!v) return null;
  // follow it on the bars since the entry: the stop first when a bar touches both, out at 15:15
  let status = 'live', text = '', last = v.entry;
  for (const b of done) {
    if (b[A.T] < v.at) continue;
    const m = A.istParts(b[A.T]).min;
    if (m >= A.PICK_RULES.exitAt) { status = 'time'; text = `Closed at ${hhmm(A.PICK_RULES.exitAt)} at about ${lv(b[A.O])}.`; break; }
    if (v.dir * ((v.dir > 0 ? b[A.L] : b[A.H]) - v.stop) <= 0) { status = 'stop'; text = `Stopped at ${lv(v.stop)} at ${fT.format(b[A.T])}.`; break; }
    if (v.dir * ((v.dir > 0 ? b[A.H] : b[A.L]) - v.target) >= 0) { status = 'target'; text = `Reached the target ${lv(v.target)} at ${fT.format(b[A.T])}.`; break; }
    last = b[A.C];
  }
  if (status === 'live' && A.istParts(now).min >= A.PICK_RULES.exitAt) { status = 'time'; text = `Past ${hhmm(A.PICK_RULES.exitAt)}: the rule closes the trade before the end of the day.`; }
  return { ...v, status, text, last, sig: v.at };
}
function scan() {
  const S = C.S;
  if (!S.market) return;
  const fno = [...C.fnoList()], nifty = splitDaily(S.market.indices && S.market.indices.NIFTY);
  const trend = A.dailyTrend(nifty.done), atm = (ST.sweep && ST.sweep.atm) || {};
  const flowToday = S.flow && (C.simulated() || S.flow.dk === A.istDateKey(Date.now()));
  const setups = [];
  let scanned = 0, ivKnown = 0;
  for (const sym of fno) {
    const c = S.market.stocks[sym];
    if (!c || c.length < 60) continue;
    scanned++;
    const { done, today } = splitDaily(c), last = done[done.length - 1];
    const hv = A.histVol(done.slice(-61).map((x) => x[A.C]), 20), sw = atm[sym];
    const vol = sw ? A.volRegime(sw.iv, hv, sw.n >= 20 ? sw.rank : null, R) : A.volRegime(NaN, hv);
    if (vol.key !== 'unknown') ivKnown++;
    const fl = flowToday ? S.flow.map.get(sym) : null;
    const oiOf = (dir) => {
      if (!fl || !fl.buildup || !fl.sig || !fl.sig.oi) return { oi: 0, label: '' };
      return { oi: !dir || !fl.sig.oi.vote ? 0 : fl.buildup.dir === dir ? 1 : -1, label: fl.buildup.label };
    };
    const add = (s, extra) => {
      const o = oiOf(s.dir), market = A.marketFit(s.dir, trend);
      setups.push({ ...s, key: `${sym}:${s.id}:${s.dir}`, sym, hv, iv: sw ? sw.iv : NaN, vol, market, oi: o.oi, oiLabel: o.label, ...extra });
    };
    const found = A.bookDaily(done, R);
    for (const s of found) {
      const st = swingStatus(s, today);
      add(s, { sig: last[A.T], ...st, em: s.dir ? NaN : A.expectedMove(s.entry, hv, R.buyDays) });
    }
    // setups showing on today's unfinished bar: they count only if they still hold at the close
    if (today) {
      for (const s of A.bookDaily(c, R)) if (!found.some((x) => x.id === s.id && x.dir === s.dir)) add(s, { sig: today[A.T], status: 'forming' });
    }
    const v = value80(sym);
    if (v) add(v, {});
  }
  for (const s of setups) {
    s.excl = exclusion(s);
    s.score = rank(s, s.vol.key !== 'unknown');
  }
  setups.sort((a, b) => !!a.excl - !!b.excl || b.score - a.score);
  const asOf = S.market.asOf || Date.now();
  ST.ev = { at: Date.now(), asOf, trend, setups, scanned, ivKnown, fno: fno.length, open: sessionOpen(), flowToday: !!flowToday };
}
// Why a setup cannot be a pick now ('' when it can).
function exclusion(s) {
  switch (s.status) {
    case 'missed': case 'stop': case 'target': case 'time': return s.text;
    case 'forming': return `Showing on today's unfinished bar. It counts only if it still holds at the close (15:30); the trade would start at the next open.`;
    default: break;
  }
  if (s.oi < 0) return `Futures OI today shows ${s.oiLabel.toLowerCase()}, against a ${s.dir > 0 ? 'long' : 'short'} trade.`;
  if (!s.dir && s.vol.key === 'rich') return `Options are already rich (IV ${s.iv.toFixed(0)}% against ${s.hv.toFixed(0)}% 20-day HV): the move this setup waits for is in the price, so the books' rule is no trade.`;
  return '';
}

// ---------- the trades: structure, expiry, legs, prices and size, from the option chains ----------
async function chain(sym, exp = '') {
  const key = `${sym}|${exp}`, hit = ST.chains.get(key), ttl = C.simulated() ? 15000 : 60000;
  if (hit && Date.now() - hit.at < ttl) return hit.ch;
  const ch = await getOptions(sym, exp || undefined);
  if (ch && !ch.unavailable && ch.strikes && ch.strikes.length) ST.chains.set(key, { at: Date.now(), ch });
  return ch;
}
async function trade(s) {
  const now = Date.now();
  let ch = await chain(s.sym);
  if (!ch || ch.unavailable || !ch.strikes || !ch.strikes.length) return { err: (ch && ch.reason) || 'The option chain did not load.' };
  let vol = s.vol, ivSrc = 'sweep';
  if (vol.key === 'unknown') { const a0 = A.atmStats(ch, now); vol = A.volRegime(a0 && a0.iv, s.hv); ivSrc = 'chain'; }
  const structure = A.bookStructure(s, vol);
  if (!structure) return { err: `Options are already rich (IV ${vol.ratio.toFixed(2)}× the 20-day HV): the move this setup waits for is in the price, so the rule is no trade.`, vol };
  const expiry = A.bookExpiry(ch.expiries && ch.expiries.length ? ch.expiries : [ch.expiry], structure, s, now, R);
  if (expiry && expiry !== ch.expiry) ch = await chain(s.sym, expiry);
  if (!ch || ch.unavailable || !ch.strikes || !ch.strikes.length) return { err: (ch && ch.reason) || 'The option chain did not load.' };
  const lot = ch.lot || 1, legs = A.bookLegs(structure, ch, s, { lot, now });
  const a = A.atmStats(ch, now);
  if (!legs.length || !a) return { err: 'The option chain has too few strikes for this structure.' };
  const stats = A.strategyStats(legs, { spot: a.spot, now, iv: a.iv > 0 ? a.iv : 20 });
  if (!stats || !(stats.maxLoss < 0)) return { err: 'Could not price this structure from the chain.' };
  // margin per lot: the premium for a debit; the spread's width for a credit (the broker's figure may be higher)
  const margin = stats.debit ? stats.net : -stats.maxLoss - stats.net;
  const atStop = A.bookRisk(legs, s, { now, maxLoss: stats.maxLoss, sessions: ST.bt ? ST.bt.rangeSessions : 15, r: R });
  return { atStop, structure, expiry: ch.expiry, days: Math.max(0, (A.expiryTime(ch.expiry) - now) / DAY), legs, stats, lot, spot: a.spot, atmIv: a.iv, vol, ivSrc, margin, src: ch.source };
}
// Price the best setups, enough to fill the picks even when some chains fail.
async function build() {
  const ev = ST.ev;
  if (!ev) return;
  const cands = ev.setups.filter((s) => !s.excl).slice(0, B.max + 8), live = new Set(cands.map((s) => s.key));
  for (const k of ST.trades.keys()) if (!live.has(k)) ST.trades.delete(k);
  ST.pricing = live;
  try { await priceAll(cands); } finally { ST.pricing = null; }
}
async function priceAll(cands) {
  for (let i = 0; i < cands.length; i += 4) {
    await Promise.all(cands.slice(i, i + 4).map(async (s) => {
      try { ST.trades.set(s.key, await trade(s)); } catch (e) { ST.trades.set(s.key, { err: e.message }); }
    }));
    const fit = cands.slice(0, i + 4).filter((s) => { const t = ST.trades.get(s.key); return t && !t.err && priced(s, t).size.lots > 0; });
    if (fit.length >= B.max) break;
  }
}
// Picks: the best-scored setups with a priced trade, those your account can size first, up to your number; every
// other setup with the reason.
function priced(s, t) {
  const lossPerLot = Number.isFinite(t.atStop) ? t.atStop : -t.stats.maxLoss;
  return { ...s, trade: t, score: scoreOf(s, t), size: sizeOf(lossPerLot, -t.stats.maxLoss, t.margin), lossPerLot };
}
function assemble() {
  const ev = ST.ev;
  if (!ev) { ST.view = null; return; }
  const ready = [], waiting = [], failed = [], others = [];
  for (const s of ev.setups) {
    const t = ST.trades.get(s.key);
    if (s.excl) others.push({ ...s, why: s.excl });
    else if (!t) waiting.push(s);
    else if (t.err) failed.push({ ...s, why: t.err, failed: true });
    else ready.push(priced(s, t));
  }
  ready.sort((a, b) => (b.size.lots > 0) - (a.size.lots > 0) || b.score - a.score);
  const picks = ready.slice(0, B.max);
  const rest = ready.slice(B.max).map((p) => ({ ...p, why: p.size.lots > 0 ? `Ranked below the top ${B.max} (book score ${p.score}).` : `Too big for your account: one lot loses about ${rs(p.lossPerLot)} ${p.dir ? 'at the stop' : 'if nothing moves'}, against your ${rs(p.size.budget)} risk per trade.` }));
  const wait = waiting.map((s) => ({ ...s, pricing: !!(ST.pricing && ST.pricing.has(s.key)), why: ST.pricing && ST.pricing.has(s.key) ? 'Pricing its option trade…' : `Not priced: ranked below the setups checked first (book score ${s.score}).` }));
  ST.view = { picks, others: [...rest, ...failed, ...wait, ...others] };
}
// Lots: the most whose loss at the stop fits your risk per trade and whose premium or margin fits your capital
// (sizeLots), and whose full loss, if the stock gaps straight through the stop, stays within GAP times that risk.
const GAP = 10;
function sizeOf(lossPerLot, fullLoss, margin) {
  const z = A.sizeLots({ capital: B.cap, riskPct: B.risk, lossPerLot, marginPerLot: margin });
  const byGap = fullLoss > 0 ? Math.floor((GAP * z.budget) / fullLoss) : Infinity;
  return byGap < z.lots ? { ...z, lots: byGap, limit: 'gap' } : z;
}
const scoreOf = (s, t) => rank(s, t.vol.key !== 'unknown');
// The rule's backtest result for this side, in hundredths of R (a pullback short +1, a value-area long −23); 0 for
// the squeeze, whose option result is untested.
function btAdj(s) {
  const x = ST.bt && ST.bt.setups && ST.bt.setups[s.id], side = x && (s.dir > 0 ? x.long : s.dir < 0 ? x.short : null);
  return side && Number.isFinite(side.perTrade) ? Math.round(100 * side.perTrade) : 0;
}
// Book score: how fully the setup matches its rule (bookScore), less what the rule lost in the backtest.
function rank(s, volKnown) {
  const base = A.bookScore({ strength: s.strength, market: s.market, oi: s.oi, rr: s.id === 'value80' ? s.rr : s.dir ? R.targetR : NaN, volKnown });
  return Math.max(0, Math.min(100, base + btAdj(s)));
}

// ---------- render ----------
export function render() {
  if (!C || !C.S.market) return;
  renderHead(); renderPicks(); renderOthers(); renderBacktest();
}
const TREND = { 1: ['Up', 'up'], '-1': ['Down', 'down'], 0: ['Sideways', 'flat'] };
function renderHead() {
  const ev = ST.ev, v = ST.view;
  const n = v ? v.picks.length : 0;
  $('#bk-title').textContent = !ev ? 'Book picks' : n ? `${n === 1 ? 'One book pick' : `${n} book picks`} ${ev.open ? 'now' : 'for the next session'}` : 'No book pick right now';
  const figs = [];
  if (ev) {
    const [t, c] = TREND[ev.trend];
    figs.push(fig('Nifty 50 daily trend', t, 'by its 20- and 50-day EMAs', c));
    figs.push(fig('Setups found', String(ev.setups.length), `on ${ev.scanned} F&O stocks`));
    figs.push(fig('Option IV known', `${ev.ivKnown} of ${ev.scanned}`, ev.ivKnown < ev.scanned / 2 ? 'the sweep is still filling' : 'from the option sweep'));
  }
  const pb = ST.bt && ST.bt.setups && ST.bt.setups.pullback;
  if (pb) figs.push(fig('Pullback, backtest', fR(pb.all.perTrade), 'per trade, after costs', cls(pb.all.perTrade)));
  $('#bk-figs').innerHTML = figs.join('');
}
function plan(p) {
  const rows = [];
  if (p.id === 'value80') {
    rows.push(['Entry', `${lv(p.entry)} at ${fT.format(p.at)}`, 'the close of the second half-hour back inside value']);
    rows.push(['Stop', lv(p.stop), `the day's ${p.dir > 0 ? 'low' : 'high'} outside value`]);
    rows.push(['Target', lv(p.target), `the ${p.dir > 0 ? 'top' : 'bottom'} of yesterday's value area`]);
    rows.push(['Time', `Out by ${hhmm(A.PICK_RULES.exitAt)}`, 'a trade for today only']);
  } else if (!p.dir) {
    rows.push(['Range', `${lv(p.lo)} – ${lv(p.hi)}`, 'the last 20 sessions']);
    rows.push(['Move to wait for', `below ${lv(p.entry - p.em)} or above ${lv(p.entry + p.em)}`, `one expected move from the 20-day HV over ${R.buyDays} days`]);
    rows.push(['Exit', 'on a close beyond either', `or after ${ST.bt ? ST.bt.rangeSessions : 15} sessions`]);
  } else {
    rows.push(['Entry', p.status === 'live' ? `${lv(p.entryPx)}, today's open` : `next open, if ${lv(p.band[0])} – ${lv(p.band[1])}`, `signal close ${lv(p.entry)} on ${fD.format(p.sig)}`]);
    rows.push(['Stop', lv(p.stop), `exit if it trades there (${((p.risk / p.atr)).toFixed(1)} ATR)`]);
    rows.push(['Target', lv(p.target), `${R.targetR}× the risk`]);
    rows.push(['Time', `${R.hold} sessions`, 'exit at that close if neither is hit']);
  }
  return `<dl class="bk-plan">${rows.map(([k, v, d]) => `<div><dt>${esc(k)}</dt><dd><b class="num">${esc(v)}</b><span class="note">${esc(d)}</span></dd></div>`).join('')}</dl>`;
}
function volLine(t, p) {
  const v = t.vol, iv = Number.isFinite(v.ratio) ? `IV ${(v.ratio * p.hv).toFixed(0)}% against ${p.hv.toFixed(0)}% 20-day HV (${v.ratio.toFixed(2)}×${v.rank != null ? `, IV rank ${Math.round(v.rank)}` : ''})` : 'IV not known yet';
  const what = p.id === 'value80' ? 'within the day only direction matters, so the at-the-money option'
    : !p.dir ? 'not rich, so buy both sides and let the move pay'
      : v.key === 'cheap' ? 'cheap, so buy the option outright'
        : v.key === 'rich' ? 'rich, so sell a spread with its short strike beyond the stop'
          : `${v.key === 'fair' ? 'fair' : 'unknown'}, so a debit spread that sells at the target`;
  const books = p.id === 'value80' ? RULE_BOOKS.day : !p.dir ? RULE_BOOKS.squeeze : RULE_BOOKS[v.key];
  return `${iv}: ${what}. (${books})`;
}
function legsList(t) {
  return `<ul class="bk-legs">${t.legs.map((l) => `<li><span class="${l.side > 0 ? 'up' : 'down'}">${l.side > 0 ? 'Buy' : 'Sell'}</span><span class="num">${esc(F(l.k, l.k % 1 ? 2 : 0))} ${l.type}</span><span class="num">${esc(inr(l.price))}</span></li>`).join('')}</ul>`;
}
function checks(p) {
  const [t] = TREND[ST.ev.trend], fit = p.market;
  const items = [
    [fit > 0 ? 'ok' : fit < 0 ? 'no' : 'na', 'Nifty 50 daily trend', p.dir ? t : `${t}; a range wants sideways`],
    [p.oi > 0 ? 'ok' : p.oi < 0 ? 'no' : 'na', 'Futures OI today', p.oiLabel || (ST.ev.flowToday ? 'no clear build-up' : 'not loaded')],
    [p.trade.vol.key === 'unknown' ? 'na' : 'ok', 'Option prices', p.trade.vol.key === 'unknown' ? 'not known' : `${p.trade.vol.key}${p.trade.ivSrc === 'chain' ? ' (from the chain)' : ''}`],
  ];
  return `<ul class="ck">${items.map(([c, k, d]) => `<li class="${c}"><span>${esc(k)}</span><span class="d">${esc(d)}</span></li>`).join('')}</ul>`;
}
function btLine(p) {
  const b = ST.bt;
  if (!b) return '';
  if (!p.dir) {
    const r = b.range;
    return r ? `In the backtest, stocks in a quiet range moved beyond one expected move within ${b.rangeSessions} sessions ${r.moved.toFixed(0)}% of the time, against ${r.base.moved.toFixed(0)}% for all stocks on all days. Whether a straddle paid depends on its price, which the backtest did not have.` : '';
  }
  const x = b.setups && b.setups[p.id], side = x && (p.dir > 0 ? x.long : x.short);
  if (!side) return '';
  return `In the backtest, ${n0(side.trades)} ${p.dir > 0 ? 'long' : 'short'} trades on the stock: ${side.winRate.toFixed(0)}% won, ${fR(side.perTrade)} a trade after costs.`;
}
function card(p, i) {
  const t = p.trade, set = SET[p.id], st = t.stats, sz = p.size, dirCls = p.dir > 0 ? 'bull' : p.dir < 0 ? 'bear' : 'sq';
  const tag = p.dir > 0 ? ['bull', 'Bullish'] : p.dir < 0 ? ['bear', 'Bearish'] : ['watch', 'Either way'];
  const be = st.breakevens.map((x) => lv(x)).join(' and ') || '–';
  const maxP = st.profitUnlimited ? 'Unlimited' : rs(st.maxProfit);
  const exitWord = !p.dir ? `if ${p.sym} has not moved after ${ST.bt ? ST.bt.rangeSessions : 15} sessions` : `if ${p.sym} hits the stop`;
  const full = -st.maxLoss;
  const lots = sz.lots, why = sz.limit === 'margin' ? ' (limited by capital)' : sz.limit === 'gap' ? ` (limited so a gap costs at most ${GAP}× your risk)` : '';
  const sizeTxt = lots > 0
    ? `<b class="num">${lots} ${lots === 1 ? 'lot' : 'lots'}</b> for ${rs(B.cap)} at ${B.risk}% risk: about <b class="num">${rs(lots * p.lossPerLot)}</b> lost ${esc(exitWord)}${why}.${full > p.lossPerLot * 1.05 ? ` A gap through the stop can cost up to ${rs(lots * full)}.` : ''}`
    : sz.limit === 'gap'
      ? `<b class="down">One lot can lose ${rs(full)} on a gap through the stop</b>, more than ${GAP} times your ${rs(sz.budget)} risk budget (${B.risk}% of ${rs(B.cap)}). Skip it: it is too big for this account.`
      : p.lossPerLot > sz.budget
        ? `<b class="down">One lot loses about ${rs(p.lossPerLot)} ${esc(exitWord)}</b>, more than your ${rs(sz.budget)} risk budget (${B.risk}% of ${rs(B.cap)}). Skip it: it is too big for this account.`
        : `<b class="down">One lot needs about ${rs(p.trade.margin)}</b> in premium or margin, more than your ${rs(B.cap)} capital. Skip it: it is too big for this account.`;
  return `<article class="pk bk ${dirCls}">
    <div class="pk-h"><span class="rank" aria-label="Rank ${i + 1}">${i + 1}</span><div><div class="pk-s"><button class="rd-sym" data-sym="${esc(p.sym)}" title="Daily chart">${esc(p.sym)}</button> ${esc(NAME[t.structure] || t.structure)}</div>
      <div class="note">${esc(set.name)} · ${set.kind === 'intraday' ? 'today only' : `swing, up to ${p.dir ? R.hold : ST.bt ? ST.bt.rangeSessions : 15} sessions`}</div></div><span class="tag ${tag[0]}">${tag[1]}</span></div>
    <p class="bk-src"><svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><span><i>${esc(set.book)}</i>, ${esc(set.author)}</span></p>
    <p class="bk-why">${esc(p.why)}.</p>
    ${plan(p)}
    <div class="bk-trade">
      <div class="bk-th"><b>${esc(NAME[t.structure] || t.structure)}</b><span class="note">${esc(fExp(t.expiry))}, ${Math.round(t.days)} days · lot ${esc(n0(t.lot))} · ${st.debit ? 'pay' : 'receive'} ${esc(rs(Math.abs(st.net)))}</span></div>
      ${legsList(t)}
      <div class="bk-stats">
        <div><span>Max profit</span><b class="num up">${esc(maxP)}</b></div>
        <div><span>${p.dir ? 'Loss at the stop' : 'Loss if no move'}</span><b class="num down">${esc(rs(-p.lossPerLot))}</b></div>
        <div><span>Max loss</span><b class="num down">${esc(rs(st.maxLoss))}</b></div>
        <div><span>Breakeven</span><b class="num">${esc(be)}</b></div>
        <div><span>Chance of profit</span><b class="num">${Number.isFinite(st.pop) ? Math.round(st.pop) + '%' : '–'}</b></div>
        <div><span>Time decay a day</span><b class="num ${cls(st.greeks.theta)}">${esc(rs(st.greeks.theta, true))}</b></div>
      </div>
      <p class="note">Per lot, at the chain's last prices; the loss ${p.dir ? 'at the stop' : 'if nothing moves'} is an estimate at today's IV. ${esc(volLine(t, p))}</p>
    </div>
    <p class="bk-size">${sizeTxt}</p>
    ${checks(p)}
    <div class="star-score"><span>Book score <b class="num">${p.score}</b> / 100</span><span class="note">${btAdj(p) ? `includes ${btAdj(p) > 0 ? '+' : '−'}${Math.abs(btAdj(p))} for the rule's backtest · ` : ''}not a forecast</span></div>
    <p class="note bk-bt">${esc(btLine(p))}</p>
    <div class="bk-btns"><button class="btn primary" data-strat="${i}">Open in Strategy builder</button><button class="btn" data-chain="${esc(p.sym)}" data-exp="${esc(t.expiry)}">Option chain</button></div>
  </article>`;
}
function renderPicks() {
  const ev = ST.ev, v = ST.view, el = $('#bk-cards');
  if (!ev || !v) { el.innerHTML = '<div class="pk skel-card"></div><div class="pk skel-card"></div><div class="pk skel-card"></div>'; return; }
  if (!v.picks.length) {
    const pricing = v.others.some((s) => s.pricing), failed = v.others.find((s) => s.failed);
    const why = pricing ? 'Loading the option chains for the best setups…'
      : !ev.setups.length ? 'No F&O stock matches a book setup on its last completed day. The books are clear that most days have no trade; waiting is part of the rule.'
        : failed && !v.others.some((s) => s.trade) ? `The setups are listed below, but their option chains did not load, so no trade could be priced. ${failed.why}`
          : 'Every setup found is listed below with what stops it: a gap past the entry, futures OI against it, options already rich, or no option chain.';
    el.innerHTML = `<div class="pk-empty"><div class="radar" aria-hidden="true"><i></i></div><div><h3>${esc(pricing ? 'Pricing the trades' : 'No book pick right now')}</h3><p>${esc(why)}</p><p class="note">Checked ${esc(fT.format(ev.at))} IST. Daily setups change once a day, after the close.</p></div></div>`;
    return;
  }
  const fits = v.picks.filter((p) => p.size.lots > 0).length;
  const note = fits < v.picks.length ? `<p class="pk-off">${fits ? `Only ${fits === 1 ? 'the first fits' : `the first ${fits} fit`}` : 'None of these fits'} ${rs(B.cap)} at ${B.risk}% risk per trade: one lot of a stock option is large. ${fits ? 'The rest are' : 'They are'} shown to study, not to trade. Raise capital or risk only if you really have it.</p>` : '';
  el.innerHTML = note + v.picks.map(card).join('');
}
const STATUS_WORD = { missed: 'Gap past entry', stop: 'Stopped', target: 'Target hit', time: 'Closed', forming: 'Forming today' };
function renderOthers() {
  const v = ST.view, el = $('#bk-miss');
  if (!v) { el.innerHTML = ''; $('#bk-miss-n').textContent = ''; return; }
  $('#bk-miss-n').textContent = v.others.length ? `${v.others.length} more ${v.others.length === 1 ? 'setup' : 'setups'}, and why each is not a pick` : '';
  el.innerHTML = v.others.length ? v.others.slice(0, 30).map((s) => {
    const set = SET[s.id], word = STATUS_WORD[s.status];
    return `<article class="star-miss ${s.dir > 0 ? 'bull' : s.dir < 0 ? 'bear' : ''}">
      <div class="star-mh"><button class="rd-sym" data-sym="${esc(s.sym)}" title="Daily chart">${esc(s.sym)}</button><span>${esc(set.name)}</span><span class="note">${s.dir > 0 ? 'long' : s.dir < 0 ? 'short' : 'either way'}${word ? ` · ${esc(word)}` : ''}</span></div>
      <p class="note">${esc(s.why)}</p>
    </article>`;
  }).join('') + (v.others.length > 30 ? `<p class="note">And ${v.others.length - 30} more.</p>` : '') : '<p class="note">Every setup found is shown above.</p>';
}
function renderBacktest() {
  ST.btLoad ||= fetch('backtest-books.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((b) => { ST.bt = b; if (C.S.view === 'books') recompute(); });
  const b = ST.bt, el = $('#bk-bt');
  if (!b || !b.setups) { el.hidden = true; return; }
  el.hidden = false;
  const day = (k) => fD.format(Date.parse(k + 'T12:00:00+05:30'));
  $('#bk-bt-n').textContent = `${b.stocks} F&O stocks; daily setups ${day(b.daily.from)} to ${fExp(b.daily.to)} (${b.daily.sessions} sessions), the 80% rule ${day(b.intraday.from)} to ${fExp(b.intraday.to)} (${b.intraday.sessions})`;
  const s = b.setups, pb = s.pullback.all, bo = s.breakout.all, va = s.value80.all, r = b.range;
  $('#bk-bt-figs').innerHTML = [
    fig('Trend pullback', fR(pb.perTrade), `${n0(pb.trades)} trades, ${pb.winRate.toFixed(0)}% won`, cls(pb.perTrade)),
    fig('Volume breakout', fR(bo.perTrade), `${n0(bo.trades)} trades, ${bo.winRate.toFixed(0)}% won`, cls(bo.perTrade)),
    fig('Value area 80% rule', fR(va.perTrade), `${n0(va.trades)} trades, ${va.winRate.toFixed(0)}% won`, cls(va.perTrade)),
    r ? fig('Quiet range: big move', `${r.moved.toFixed(0)}%`, `vs ${r.base.moved.toFixed(0)}% for all stocks`, cls(r.moved - r.base.moved)) : '',
  ].join('');
  $('#bk-bt-say').textContent = `Taken mechanically on every F&O stock, none of the three directional rules made money after costs: the trend pullback lost ${Math.abs(pb.perTrade).toFixed(2)} R a trade, the breakout ${Math.abs(bo.perTrade).toFixed(2)} R and the 80% rule ${Math.abs(va.perTrade).toFixed(2)} R (1 R is the distance to the stop). Variations tried on the first half of the period (other holding times, targets, stops and volume levels) did no better, so none was adopted. The quiet range is the one finding that held in both halves: those stocks broke out by more than one expected move more often than usual${r ? ` (${r.halves.map((h) => `${h.moved.toFixed(0)}% against ${h.base.toFixed(0)}%`).join('; ')})` : ''}. Use these as trade plans with a stop and a size, not as an edge.`;
  const groups = [
    ['Trend pullback', [['Long', s.pullback.long], ['Short', s.pullback.short], ['With Nifty', s.pullback.withMarket], ['Against Nifty', s.pullback.against], ...s.pullback.halves.map((h) => [h.label, h])]],
    ['Volume breakout', [['Long', s.breakout.long], ['Short', s.breakout.short], ['With Nifty', s.breakout.withMarket], ['Against Nifty', s.breakout.against], ...s.breakout.halves.map((h) => [h.label, h])]],
    ['Value area 80% rule', [['Long', s.value80.long], ['Short', s.value80.short], ...s.value80.halves.map((h) => [h.label, h])]],
  ];
  const mx = Math.max(0.05, ...groups.flatMap(([, l]) => l.map(([, x]) => Math.abs(x.perTrade || 0))));
  $('#bk-bt-rows').innerHTML = groups.map(([h, list]) => `<div class="jg-h">${esc(h)}</div>` + list.filter(([, x]) => x && x.trades).map(([k, x]) => `<div class="jg" data-tip="${esc(`${h}: ${k}\n${n0(x.trades)} trades, ${n0(x.wins)} won\nNet ${fR(x.perTrade)} a trade after costs\nProfit factor ${x.profitFactor == null ? '–' : x.profitFactor.toFixed(2)}`)}">
      <span class="jg-k">${esc(k)}</span><span class="jg-bar"><i class="${x.perTrade >= 0 ? 'pos' : 'neg'}" style="width:${((Math.abs(x.perTrade) / mx) * 50).toFixed(1)}%"></i></span>
      <b class="num ${cls(x.perTrade)}">${fR(x.perTrade)}</b><span class="note">${n0(x.trades)} · ${Math.round(x.winRate)}% won</span></div>`).join('')).join('');
}
