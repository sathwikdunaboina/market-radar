import { init, state, getMarket, getIndexCandles, getOptions, getCrypto, getServerAlerts, refreshHealth, getQuotes } from './data.js';
import * as A from './analytics.js';
import { CandleChart, gaugeSVG, sparkSVG } from './charts.js';
import { simMinute } from './demo.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fT = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const fTS = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fD = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
const fDT = (t) => `${fD.format(t)}, ${fT.format(t)}`;
const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const P = A.pctStr, F = A.fmt;
const inr = (x) => (Number.isFinite(x) ? '₹' + F(x) : '–');
const usd = (x) => { if (!Number.isFinite(x)) return '–'; const d = x >= 100 ? 2 : x >= 1 ? 3 : 5; return '$' + x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); };
const crore = (x) => (x >= 1e7 ? '₹' + (x / 1e7).toLocaleString('en-IN', { maximumFractionDigits: x >= 1e9 ? 0 : 1 }) + ' Cr' : '₹' + (x / 1e5).toFixed(1) + ' L');
const BROAD = ['Nifty 50', 'Sensex', 'Mid Select'];
const VIEWS = ['sectors', 'sentiment', 'swing', 'crypto'];

function heat(p) {
  const t = Math.max(-1, Math.min(1, p / 3)), k = Math.abs(t) ** 0.75;
  const n = [53, 60, 70], to = t >= 0 ? [22, 137, 74] : [181, 42, 42];
  return `rgb(${n.map((v, i) => Math.round(v + (to[i] - v) * k)).join(',')})`;
}
const arrow = (s) => s > 0
  ? '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Bullish"><path d="M8 2l5.5 6.5H10V14H6V8.5H2.5z" fill="var(--up)"/></svg>'
  : s < 0 ? '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Bearish"><path d="M8 14l5.5-6.5H10V2H6v5.5H2.5z" fill="var(--down)"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Neutral"><rect x="3" y="7" width="10" height="2" rx="1" fill="var(--neutral)"/></svg>';
const fig = (k, v, d = '', c = '') => `<div><div class="fig-k">${esc(k)}</div><div class="fig-v">${esc(v)}</div><div class="fig-d ${c}">${esc(d)}</div></div>`;

let U;
const sectorOf = {}, primary = {};
const S = {
  market: null, snaps: {}, idxSnaps: {}, sums: [], swing: null,
  sizeBy: 'turnover', sort: {}, query: {},
  idx: 'NIFTY', idxTf: '5m', coin: 'BTCUSDT', coinTf: '15m', len: 21, mult: 1.5,
  swingFilter: { bo10: 'all', bo50: 'all', rev: 'all' }, swingAll: {},
  seen: new Set(), primedSwing: false, primedCrypto: false, alerts: [], unread: 0,
  view: 'sectors', modalSym: null, lastServerAlert: 0, busy: {}, lastIdxKey: '', lastCxKey: '',
};
const PREF_KEYS = ['sizeBy', 'idx', 'idxTf', 'coin', 'coinTf', 'len', 'mult'];
function loadPrefs() { try { Object.assign(S, JSON.parse(localStorage.getItem('mr-prefs') || '{}')); } catch { /* storage unavailable */ } }
function savePrefs() { try { localStorage.setItem('mr-prefs', JSON.stringify(Object.fromEntries(PREF_KEYS.map((k) => [k, S[k]])))); } catch { /* ignore */ } }
const once = (key, fn) => async (...a) => { if (S.busy[key]) return; S.busy[key] = true; try { await fn(...a); } catch (e) { console.error(e); } finally { S.busy[key] = false; } };

// ---------------- boot ----------------
async function boot() {
  U = await init();
  for (const s of U.sectors) for (const sym of s.stocks) (sectorOf[sym] ||= []).push(s.name);
  for (const [sym, list] of Object.entries(sectorOf)) primary[sym] = list.find((n) => !BROAD.includes(n)) || list[0];
  loadPrefs();
  buildStatic();
  window.addEventListener('hashchange', route);
  route();
  await refreshMarket();
  refreshBoard();
  if (state.live) { pollServerAlerts(); setInterval(pollQuotes, 2000); }
  S.nextAt = Date.now() + refreshMs(); S.checkedAt = Date.now();
  // One clock drives every refresh. Checking each second also catches up at once when a background tab
  // (whose timers the browser slows down) comes back into view.
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  $('#tape').addEventListener('click', (e) => { if (e.target.closest('[data-refresh]')) refreshAll(); });
}

// Live: everything on screen reloads once a minute (Upstox prices also stream in every 2 seconds).
// Simulated: every 5 seconds, since the simulated session runs a market minute every 4 seconds.
const refreshMs = () => (state.live ? 60000 : 5000); // state.live is known only after init()
function tick() {
  if (Date.now() >= S.nextAt) refreshAll();
  const el = $('#next-in');
  if (el) el.textContent = `${Math.max(0, Math.ceil((S.nextAt - Date.now()) / 1000))}s`;
}
const refreshAll = once('all', async () => {
  S.nextAt = Date.now() + refreshMs();
  const jobs = [refreshMarket(), refreshView(), refreshBoard()];
  if (state.live) jobs.push(pollServerAlerts(), refreshHealth());
  await Promise.allSettled(jobs);
  S.checkedAt = Date.now();
  S.nextAt = S.checkedAt + refreshMs();
  renderStatus(); renderTape();
});

function buildStatic() {
  // sectors
  $$('[data-size]').forEach((b) => b.classList.toggle('on', b.dataset.size === S.sizeBy));
  $('.seg[aria-label="Tile size"]').addEventListener('click', (e) => { const b = e.target.closest('[data-size]'); if (!b) return; S.sizeBy = b.dataset.size; savePrefs(); $$('[data-size]').forEach((x) => x.classList.toggle('on', x === b)); renderTreemap(); });
  const tm = $('#treemap');
  tm.addEventListener('click', (e) => { const c = e.target.closest('.tm-cell'); if (c) openModal(c.dataset.sym); });
  let tmW = 0;
  const tmRO = new ResizeObserver(() => { if (tm.clientWidth !== tmW) { tmW = tm.clientWidth; renderTreemap(); } });
  tmRO.observe(tm);
  buildCards();
  $('#active').addEventListener('click', (e) => { const r = e.target.closest('tr[data-sym]'); if (r) openModal(r.dataset.sym); });
  // sentiment
  $('#idx-pick').innerHTML = U.indices.filter((x) => !x.tickerOnly).map((x) => `<button data-id="${esc(x.id)}">${esc(x.name)}</button>`).join('');
  segBind('#idx-pick', 'id', (v) => { S.idx = v; }, S.idx, refreshSentiment);
  segBind('#idx-tf', 'tf', (v) => { S.idxTf = v; }, S.idxTf, refreshSentiment);
  S.idxChart = new CandleChart($('#idx-chart'), { label: 'Index intraday candlestick chart' });
  zoomBind($('#idx-chart').closest('.panel'), S.idxChart);
  // swing
  buildSwing();
  // crypto
  $('#cx-pick').innerHTML = U.crypto.map((x) => `<button data-id="${esc(x.id)}">${esc(x.short)}</button>`).join('');
  segBind('#cx-pick', 'id', (v) => { S.coin = v; }, S.coin, refreshCrypto);
  segBind('#cx-tf', 'tf', (v) => { S.coinTf = v; }, S.coinTf, () => { refreshCrypto(); refreshBoard(); });
  S.cxChart = new CandleChart($('#cx-chart'), { label: 'Crypto candlestick chart with trend ribbon', priceFmt: (x) => usd(x).slice(1) });
  zoomBind($('#cx-chart').closest('.panel'), S.cxChart);
  for (const [id, key] of [['#cx-len', 'len'], ['#cx-mult', 'mult']]) {
    const inp = $(id); inp.value = S[key]; $(id + '-v').textContent = S[key];
    inp.addEventListener('input', () => { S[key] = +inp.value; $(id + '-v').textContent = inp.value; savePrefs(); refreshCrypto(); });
    inp.addEventListener('change', refreshBoard);
  }
  $('#board').addEventListener('click', (e) => { const r = e.target.closest('tr[data-id]'); if (!r) return; S.coin = r.dataset.id; savePrefs(); $$('#cx-pick button').forEach((b) => b.classList.toggle('on', b.dataset.id === S.coin)); refreshCrypto(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  // drawer, modal, tooltips
  $('#bell').addEventListener('click', () => { const d = $('#drawer'); d.hidden = !d.hidden; if (!d.hidden) { S.unread = 0; renderBell(); } });
  $('#drawer-x').addEventListener('click', () => { $('#drawer').hidden = true; });
  $('#notify').addEventListener('click', enableNotify);
  $('#m-x').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); $('#drawer').hidden = true; } });
  const tip = $('#tip');
  document.addEventListener('pointermove', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t || e.pointerType === 'touch') { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(window.innerWidth - r.width - 8, e.clientX + 14) + 'px';
    tip.style.top = (e.clientY + 16 + r.height > window.innerHeight ? e.clientY - r.height - 10 : e.clientY + 16) + 'px';
  });
  $('#banner').addEventListener('click', (e) => { if (e.target.closest('[data-howto]')) openHowto(); });
}
function segBind(sel, attr, set, current, after) {
  const el = $(sel);
  $$('button', el).forEach((b) => b.classList.toggle('on', b.dataset[attr] === String(current)));
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    set(b.dataset[attr]); savePrefs();
    $$('button', el).forEach((x) => x.classList.toggle('on', x === b));
    after();
  });
}
function zoomBind(panel, chart) {
  panel.querySelector('.zoom').addEventListener('click', (e) => { const z = e.target.closest('[data-z]'); if (!z) return; if (z.dataset.z === 'reset') chart.reset(); else chart.zoom(z.dataset.z === 'in' ? 0.75 : 1.33); });
}
function openHowto() { const d = $('#howto'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); }

function route() {
  const h = location.hash.slice(1);
  if (h === 'howto') { openHowto(); return; }
  S.view = VIEWS.includes(h) ? h : S.view;
  for (const v of VIEWS) $('#v-' + v).hidden = v !== S.view;
  $$('#tabs a').forEach((a) => { a.classList.toggle('on', a.dataset.v === S.view); a.setAttribute('aria-current', a.dataset.v === S.view ? 'page' : 'false'); });
  if (S.view === 'sectors') renderTreemap();
  refreshView();
}
function refreshView() {
  if (S.view === 'sentiment') return refreshSentiment();
  if (S.view === 'crypto') return refreshCrypto();
}

// ---------------- market ----------------
const refreshMarket = once('market', async () => {
  const m = await getMarket();
  S.market = m;
  S.snaps = A.snapshots(m.stocks);
  S.idxSnaps = A.snapshots(m.indices);
  S.sums = U.sectors.map((s) => A.sectorSummary(s.name, s.stocks, S.snaps));
  S.swing = A.swingScan(m.stocks, primary);
  renderStatus(); renderTape(); renderSectors(); renderSwing(); swingAlerts();
  if (S.modalSym) renderModal(false);
});

function renderStatus() {
  const m = S.market, pill = $('#mode'), banner = $('#banner');
  if (m.source === 'demo') {
    pill.className = 'pill demo'; pill.textContent = 'Demo data';
    banner.hidden = false;
    const u = (state.health && state.health.upstox) || {};
    banner.innerHTML = !state.live
      ? 'Prices on this page are simulated so you can try every screen. <button class="btn" data-howto>Get live data</button>'
      : u.connected
        ? 'Logged in to Upstox. Loading prices; simulated data shows until they arrive.'
        : `The server is running but Yahoo Finance did not answer, so these prices are simulated. The server keeps retrying; check its console for errors.${u.canLogin ? ' <a class="btn" href="upstox/login">Log in to Upstox</a> for real-time data instead.' : ''}`;
  } else {
    const st = A.marketStatus(), u = (state.health && state.health.upstox) || {};
    const viaUpstox = m.source === 'upstox';
    pill.className = 'pill live';
    pill.textContent = viaUpstox ? (u.feed === 'stream' ? 'Upstox, streaming' : 'Upstox, live') : st.open ? 'Yahoo, delayed' : 'Live, NSE closed';
    pill.title = viaUpstox ? `Real-time from Upstox${u.user ? ' (' + u.user + ')' : ''}` : 'Yahoo Finance prices are delayed up to about 15 minutes';
    const parts = [];
    if (!viaUpstox && u.canLogin && !u.connected) parts.push(`${u.error ? esc(u.error) + ' ' : ''}Prices are from Yahoo and delayed. <a class="btn" href="upstox/login">Log in to Upstox</a> for real-time data.`);
    else if (viaUpstox && u.error) parts.push(esc(u.error));
    if (m.failed && m.failed.length) parts.push(`${m.failed.length} ${m.failed.length === 1 ? 'symbol' : 'symbols'} did not load from ${viaUpstox ? 'Upstox' : 'Yahoo'}: ${esc(m.failed.slice(0, 8).join(', '))}${m.failed.length > 8 ? '…' : ''}. Check their names in universe.json.`);
    banner.hidden = !parts.length;
    banner.innerHTML = parts.join('<br>');
  }
}
function renderTape() {
  const items = U.indices.map((ix) => {
    const s = S.idxSnaps[ix.id]; if (!s) return '';
    return `<div><span class="n">${esc(ix.name)}</span><span class="p num">${esc(F(s.price))}</span><span class="num ${cls(s.pct)}">${esc(P(s.pct))}</span></div>`;
  });
  const all = Object.values(S.snaps), up = all.filter((s) => s.pct > 0).length, dn = all.filter((s) => s.pct < 0).length;
  items.push(`<div><span class="n">Advances</span><span class="num up">${up}</span><span class="n">Declines</span><span class="num down">${dn}</span></div>`);
  if (S.market.source === 'demo' && !state.live) items.push(`<div><span class="n">${esc(`Simulated session ${fT.format(Date.UTC(2000, 0, 1, 3, 45) + simMinute() * 60000)}`)}</span></div>`);
  else {
    const when = A.marketStatus().open || S.market.source === 'demo' ? `Updated ${fTS.format(S.market.asOf)} IST` : `NSE closed, checked ${fTS.format(S.checkedAt || Date.now())} IST`;
    const left = Math.max(0, Math.ceil(((S.nextAt || Date.now()) - Date.now()) / 1000));
    items.push(`<div><span class="n">${esc(when)}</span><span class="n">· next refresh in <span id="next-in" class="num">${left}s</span></span><button class="btn tiny" data-refresh title="Refresh now">Refresh</button></div>`);
  }
  $('#tape').innerHTML = items.join('');
}

// Real-time: while Upstox is connected, pull today's bar for every symbol every 2 seconds.
const pollQuotes = once('quotes', async () => {
  const u = state.health && state.health.upstox;
  if (!u || !u.connected || !S.market || S.market.source !== 'upstox') return;
  const q = await getQuotes();
  let changed = false;
  for (const kind of ['stocks', 'indices']) {
    for (const [id, bar] of Object.entries(q[kind] || {})) {
      const c = S.market[kind][id];
      if (!c || !c.length || !bar) continue;
      const last = c[c.length - 1];
      if (A.istDateKey(last[0]) === A.istDateKey(bar[0])) { if (last[4] !== bar[4] || last[5] !== bar[5] || last[2] !== bar[2] || last[3] !== bar[3]) { c[c.length - 1] = bar; changed = true; } }
      else if (bar[0] > last[0]) { c.push(bar); changed = true; }
    }
  }
  if (state.health.upstox.feed !== q.feed) { state.health.upstox.feed = q.feed; renderStatus(); }
  if (!changed) return;
  S.market.asOf = q.asOf || Date.now();
  S.snaps = A.snapshots(S.market.stocks);
  S.idxSnaps = A.snapshots(S.market.indices);
  S.sums = U.sectors.map((s) => A.sectorSummary(s.name, s.stocks, S.snaps));
  renderTape();
  if (S.view === 'sectors') renderSectors();
  if (S.modalSym) renderModal(false);
  const ib = q.indices && q.indices[S.idx], ic = S.idxCandles;
  if (S.view === 'sentiment' && ib && ic && ic.length) { // move the forming intraday candle with the live price
    const k = ic[ic.length - 1];
    if (A.istDateKey(k[0]) === A.istDateKey(ib[0])) { k[4] = ib[4]; k[2] = Math.max(k[2], ib[4]); k[3] = Math.min(k[3], ib[4]); S.idxChart.draw(); }
  }
});

// ---------------- sectors ----------------
function renderSectors() {
  const sums = [...S.sums].filter((s) => s.n).sort((a, b) => b.avg - a.avg);
  if (!sums.length) return;
  const top = sums[0], bot = sums[sums.length - 1];
  $('#sec-title').textContent = sums.length > 1 ? `${top.name} leads at ${P(top.avg)}, ${bot.name} lags at ${P(bot.avg)}` : `${top.name} ${P(top.avg)}`;
  const all = Object.values(S.snaps).sort((a, b) => b.pct - a.pct);
  const up = all.filter((s) => s.pct > 0).length, dn = all.filter((s) => s.pct < 0).length;
  const n = S.idxSnaps.NIFTY, g = all[0], l = all[all.length - 1];
  $('#sec-figs').innerHTML = [
    n ? fig('Nifty 50', F(n.price), P(n.pct), cls(n.pct)) : '',
    fig('Breadth', `${up} : ${dn}`, `${Math.round((up / (all.length || 1)) * 100)}% of ${all.length} advancing`, up >= dn ? 'up' : 'down'),
    g ? fig(g.pct > 0 ? 'Top gainer' : 'Strongest', g.sym, P(g.pct), cls(g.pct)) : '',
    l && l !== g ? fig(l.pct < 0 ? 'Top loser' : 'Weakest', l.sym, P(l.pct), cls(l.pct)) : '',
  ].join('');
  renderTreemap(); renderStrength(sums); renderActive(); updateCards(sums);
}
function renderTreemap() {
  const el = $('#treemap'), W = el.clientWidth;
  if (!W || !S.sums.length) return;
  const H = W < 600 ? 1150 : W < 1000 ? 860 : 660;
  el.style.height = H + 'px';
  const sums = [...S.sums].filter((s) => s.n).sort((a, b) => b.avg - a.avg);
  const blocks = A.squarify(sums.map((s) => ({ value: s.n, s })), 0, 0, W, H);
  el.innerHTML = blocks.map((b) => {
    const s = b.s, hd = 22, bw = b.w - 4, bh = b.h - 4;
    const cells = A.squarify(s.rows.map((r) => ({ value: S.sizeBy === 'move' ? Math.abs(r.pct) + 0.3 : Math.max(r.turnover, 1), r })), 0, hd, bw, bh - hd);
    const inner = cells.map((c) => {
      const w = c.w - 2, h = c.h - 2, r = c.r, fs = Math.max(10, Math.min(15, w / 6.5, h / 2.4));
      const label = w > 30 && h > 16 ? `<b style="font-size:${fs.toFixed(1)}px">${esc(r.sym)}</b>${h > 34 && w > 42 ? `<small style="font-size:${Math.max(10, fs - 2).toFixed(1)}px">${esc(P(r.pct))}</small>` : ''}` : '';
      const tip = `${r.sym}\nLTP ${inr(r.price)}  ${P(r.pct)}\nRVol ${r.rvol.toFixed(2)}\nTurnover ${crore(r.turnover)}`;
      return `<button class="tm-cell" data-sym="${esc(r.sym)}" data-tip="${esc(tip)}" aria-label="${esc(r.sym)} ${esc(P(r.pct))}" style="left:${(c.x + 1).toFixed(1)}px;top:${(c.y + 1).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;background:${heat(r.pct)}">${label}</button>`;
    }).join('');
    return `<div class="tm-sec" style="left:${(b.x + 2).toFixed(1)}px;top:${(b.y + 2).toFixed(1)}px;width:${bw.toFixed(1)}px;height:${bh.toFixed(1)}px"><div class="tm-head"><span>${esc(s.name)}</span><span class="${cls(s.avg)}">${esc(P(s.avg))}</span></div>${inner}</div>`;
  }).join('');
}
function renderStrength(sums) {
  const mx = Math.max(0.5, ...sums.map((s) => Math.abs(s.avg)));
  $('#strength').innerHTML = sums.map((s) => {
    const w = (Math.abs(s.avg) / mx) * 50, pos = s.avg >= 0;
    return `<div class="srow" data-tip="${esc(`${s.name}\n${s.up} up, ${s.down} down, ${s.flat} flat\nTurnover ${crore(s.turnover)}`)}"><span>${esc(s.name)}</span><div class="t"><i class="b ${pos ? '' : 'neg'}" style="${pos ? 'left' : 'right'}:50%;width:${w.toFixed(1)}%;background:var(--${pos ? 'up' : 'down'})"></i></div><span class="v num ${cls(s.avg)}">${esc(P(s.avg))}</span><span class="br num">${s.up}/${s.n} up</span></div>`;
  }).join('');
}
function renderActive() {
  const rows = Object.values(S.snaps).sort((a, b) => b.rvol - a.rvol).slice(0, 10);
  $('#active').innerHTML = `<table class="mini">${rows.map((r) => `<tr data-sym="${esc(r.sym)}"><td><span class="sym">${esc(r.sym)}</span><br><span class="note">${esc(primary[r.sym] || '')}</span></td><td class="num" style="text-align:right">${esc(inr(r.price))}</td><td style="text-align:right"><span class="chg" style="background:${heat(r.pct)}">${esc(P(r.pct))}</span></td><td class="num" style="text-align:right"><b>${r.rvol.toFixed(2)}</b>x</td></tr>`).join('')}</table>`;
}
const COLS = [{ k: 'sym', t: 'Symbol' }, { k: 'price', t: 'LTP' }, { k: 'pct', t: '%' }, { k: 'rvol', t: 'RVol' }, { k: 'signal', t: 'Signal' }];
function buildCards() {
  $('#sec-cards').innerHTML = U.sectors.map((s, i) => `<div class="panel card" data-i="${i}">
    <div class="ch"><h2>${esc(s.name)}</h2><span class="avg num"></span></div>
    <div class="breadth"><i class="bu"></i><i class="bd" style="margin-left:auto"></i></div>
    <div class="bcount"><span class="up"></span><span class="down"></span></div>
    <input type="search" id="q-${i}" placeholder="Search ${esc(s.name)}" aria-label="Search ${esc(s.name)}" autocomplete="off">
    <div class="tbl-wrap"><table class="tbl"><thead><tr>${COLS.map((c) => `<th><button data-k="${c.k}">${c.t}</button></th>`).join('')}</tr></thead><tbody></tbody></table></div></div>`).join('');
  const root = $('#sec-cards');
  root.addEventListener('click', (e) => {
    const card = e.target.closest('.card'); if (!card) return;
    const i = +card.dataset.i, th = e.target.closest('th button'), tr = e.target.closest('tbody tr[data-sym]');
    if (th) { const k = th.dataset.k, cur = S.sort[i] || { k: 'rvol', dir: -1 }; S.sort[i] = { k, dir: cur.k === k ? -cur.dir : k === 'sym' ? 1 : -1 }; updateCard(i); }
    if (tr) openModal(tr.dataset.sym);
  });
  root.addEventListener('input', (e) => { const card = e.target.closest('.card'); if (card) { S.query[+card.dataset.i] = e.target.value.trim().toUpperCase(); updateCard(+card.dataset.i); } });
}
function updateCards(sorted) {
  const rank = new Map(sorted.map((s, k) => [s.name, k]));
  U.sectors.forEach((s, i) => { $(`.card[data-i="${i}"]`).style.order = rank.has(s.name) ? rank.get(s.name) : 99; updateCard(i); });
}
function updateCard(i) {
  const card = $(`.card[data-i="${i}"]`), sum = S.sums[i];
  if (!card || !sum) return;
  const av = $('.avg', card); av.textContent = P(sum.avg); av.className = 'avg num ' + cls(sum.avg);
  $('.bu', card).style.cssText = `width:${(sum.up / (sum.n || 1)) * 100}%;background:var(--up)`;
  $('.bd', card).style.cssText = `width:${(sum.down / (sum.n || 1)) * 100}%;background:var(--down);margin-left:auto`;
  $('.bcount .up', card).textContent = `${sum.up} up (${Math.round((sum.up / (sum.n || 1)) * 100)}%)`;
  $('.bcount .down', card).textContent = `${sum.down} down (${Math.round((sum.down / (sum.n || 1)) * 100)}%)`;
  const so = S.sort[i] || { k: 'rvol', dir: -1 }, q = S.query[i] || '';
  $$('th button', card).forEach((b) => { if (b.dataset.k === so.k) b.setAttribute('aria-sort', so.dir > 0 ? 'ascending' : 'descending'); else b.removeAttribute('aria-sort'); b.textContent = COLS.find((c) => c.k === b.dataset.k).t + (b.dataset.k === so.k ? (so.dir > 0 ? ' ↑' : ' ↓') : ''); });
  const rows = sum.rows.filter((r) => !q || r.sym.includes(q)).sort((a, b) => (so.k === 'sym' ? a.sym.localeCompare(b.sym) : a[so.k] - b[so.k]) * so.dir);
  $('tbody', card).innerHTML = rows.length ? rows.map((r) => `<tr data-sym="${esc(r.sym)}"><td class="sym">${esc(r.sym)}</td><td>${esc(F(r.price))}</td><td><span class="chg" style="background:${heat(r.pct)}">${esc(P(r.pct))}</span></td><td>${r.rvol.toFixed(2)}</td><td>${arrow(r.signal)}</td></tr>`).join('') : `<tr><td colspan="5" class="empty">No match for “${esc(q)}”</td></tr>`;
}

// ---------------- stock modal ----------------
function openModal(sym) {
  S.modalSym = sym; $('#modal').hidden = false; document.body.style.overflow = 'hidden';
  if (!S.mChart) S.mChart = new CandleChart($('#m-chart'), { daily: true, label: 'Daily candlestick chart' });
  renderModal(true);
  $('#m-x').focus();
}
function closeModal() { if ($('#modal').hidden) return; $('#modal').hidden = true; S.modalSym = null; document.body.style.overflow = ''; }
function renderModal(fresh) {
  const sym = S.modalSym, c = S.market && S.market.stocks[sym], s = S.snaps[sym];
  if (!c || !s) return;
  $('#m-title').textContent = sym;
  $('#m-sub').textContent = (sectorOf[sym] || []).join(', ');
  const prior = c.slice(0, -1), hh = (n) => Math.max(...prior.slice(-n).map((x) => x[2])), ll = (n) => Math.min(...prior.slice(-n).map((x) => x[3]));
  const r = A.rsi(c.map((x) => x[4]), 14).at(-1);
  $('#m-stats').innerHTML = [
    ['LTP', inr(s.price), ''], ['Change', P(s.pct), cls(s.pct)], ['Day range', `${F(s.low)} – ${F(s.high)}`, ''], ['RVol', s.rvol.toFixed(2) + 'x', ''],
    ['RSI 14', Number.isFinite(r) ? r.toFixed(1) : '–', ''], ['10-day high', F(hh(10)), s.price > hh(10) ? 'up' : ''], ['50-day high', F(hh(50)), s.price > hh(50) ? 'up' : ''], ['50-day low', F(ll(50)), s.price < ll(50) ? 'down' : ''],
  ].map(([k, v, cc]) => `<div><span>${esc(k)}</span><b class="${cc}">${esc(v)}</b></div>`).join('');
  const cl = c.map((x) => x[4]);
  S.mChart.set({
    candles: c, keepView: !fresh,
    lines: [{ values: A.ema(cl, 20), color: '#4c8dff', label: 'EMA 20' }, { values: A.ema(cl, 50), color: '#a78bfa', label: 'EMA 50' }],
    levels: hh(10) === hh(50) && ll(10) === ll(50) ? [{ price: hh(50), color: '#22a861', label: '10 and 50d high' }, { price: ll(50), color: '#e5484d', label: '10 and 50d low' }]
      : [hh(10) !== hh(50) && { price: hh(10), color: '#86d6a8', label: '10d high' }, ll(10) !== ll(50) && { price: ll(10), color: '#f3a2a4', label: '10d low' }, { price: hh(50), color: '#22a861', label: hh(10) === hh(50) ? '10 and 50d high' : '50d high' }, { price: ll(50), color: '#e5484d', label: ll(10) === ll(50) ? '10 and 50d low' : '50d low' }].filter(Boolean),
  });
}

// ---------------- sentiment ----------------
const refreshSentiment = once('sent', async () => {
  const ix = U.indices.find((x) => x.id === S.idx) || U.indices[0];
  const [{ candles, source }, opt] = await Promise.all([getIndexCandles(ix.id, S.idxTf), getOptions(ix.id)]);
  S.idxCandles = candles;
  const os = opt && !opt.unavailable ? A.optionsSummary(opt) : null;
  const sec = S.sums.find((s) => s.name === ix.breadth);
  const sent = A.sentiment(candles, { breadth: sec ? { up: sec.up, down: sec.down } : null, options: os });
  $('#sent-title').textContent = `${ix.name} sentiment: ${sent.label} (${sent.score > 0 ? '+' : ''}${sent.score})`;
  const last = candles.at(-1), d = S.idxSnaps[ix.id];
  const price = last ? last[4] : d && d.price, pct = d ? (price / d.prevClose - 1) * 100 : NaN;
  const day = A.lastSession(candles, 1), vw = A.vwap(candles);
  $('#sent-figs').innerHTML = [
    fig(ix.name, F(price), P(pct), cls(pct)),
    fig('Day range', day.length ? `${F(Math.min(...day.map((x) => x[3])), 0)}–${F(Math.max(...day.map((x) => x[2])), 0)}` : '–', `${day.length} bars of ${S.idxTf}`),
    fig(candles.some((x) => x[5] > 0) ? 'VWAP' : 'Session average', F(vw.at(-1)), price >= vw.at(-1) ? 'price above' : 'price below', price >= vw.at(-1) ? 'up' : 'down'),
    fig('Put-call ratio', os ? os.pcr.toFixed(2) : '–', os ? `max pain ${F(os.maxPain, 0)}` : 'no option data', os ? cls(os.pcr - 1) : ''),
  ].join('');
  $('#idx-chart-t').textContent = `${ix.name}, ${S.idxTf} candles`;
  srcTag('#idx-src', source);
  const key = ix.id + S.idxTf;
  S.idxChart.set({ candles, keepView: key === S.lastIdxKey, lines: [{ values: vw, color: '#4c8dff', label: candles.some((x) => x[5] > 0) ? 'VWAP' : 'Session avg' }, { values: A.ema(candles.map((x) => x[4]), 21), color: '#a78bfa', label: 'EMA 21', width: 1.2 }] });
  S.lastIdxKey = key;
  const dial = $('#dial'), W = Math.max(280, Math.min(420, dial.clientWidth || 320));
  dial.innerHTML = gaugeSVG(sent.score, W, 200) + `<div class="dial-v"><b class="${cls(sent.score >= 20 ? 1 : sent.score <= -20 ? -1 : 0)}">${esc(sent.label)}</b><span class="note">Score ${sent.score > 0 ? '+' : ''}${sent.score} on a −100 to +100 scale</span></div>`;
  $('#factors').innerHTML = sent.factors.map((f) => {
    const na = f.vote === null, v = na ? 0 : f.vote, w = Math.abs(v) * 50;
    return `<li><span>${esc(f.name)}<span class="d">${esc(f.detail)}</span></span><span class="vote" aria-hidden="true"><i style="${v >= 0 ? 'left' : 'right'}:50%;width:${w}%;background:var(--${v >= 0 ? 'up' : 'down'});border-radius:${v >= 0 ? '0 4px 4px 0' : '4px 0 0 4px'}"></i></span><span class="vv ${cls(v)}">${na ? 'n/a' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2)}</span></li>`;
  }).join('');
  renderOI(opt, os, ix);
});
function srcTag(sel, source) {
  const el = $(sel);
  el.className = 'src ' + (source === 'demo' ? 'demo' : 'live');
  el.textContent = { demo: 'Simulated', binance: 'Binance', yahoo: 'Yahoo, delayed', upstox: 'Upstox', nse: 'NSE' }[source] || 'Live';
}
function renderOI(opt, os, ix) {
  if (!opt || opt.unavailable) {
    $('#oi').innerHTML = `<p class="empty">${esc((opt && opt.reason) || 'Option chain unavailable.')}</p>`;
    $('#oi-stats').innerHTML = ''; $('#oi-src').hidden = true; $('#oi-exp').textContent = '';
    return;
  }
  $('#oi-src').hidden = false; srcTag('#oi-src', opt.source);
  $('#oi-exp').textContent = `${opt.symbol} expiry ${opt.expiry}`;
  const st = [...opt.strikes].sort((a, b) => a.k - b.k);
  let ai = 0; st.forEach((x, i) => { if (Math.abs(x.k - opt.underlying) < Math.abs(st[ai].k - opt.underlying)) ai = i; });
  const rows = st.slice(Math.max(0, ai - 10), ai + 11).reverse();
  const mx = Math.max(1, ...rows.map((r) => Math.max(r.ceOI || 0, r.peOI || 0)));
  const lakh = (x) => (x / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 1 }) + ' L';
  $('#oi').innerHTML = `<div class="oi-h"><span>Put OI, support</span><span style="text-align:center">Strike</span><span>Call OI, resistance</span></div>` + rows.map((r) => {
    const tip = `Strike ${r.k}\nPut OI ${lakh(r.peOI)} (${r.peChg >= 0 ? '+' : '−'}${lakh(Math.abs(r.peChg || 0))})\nCall OI ${lakh(r.ceOI)} (${r.ceChg >= 0 ? '+' : '−'}${lakh(Math.abs(r.ceChg || 0))})`;
    return `<div class="oi-r ${r.k === st[ai].k ? 'atm' : ''} ${os && r.k === os.maxPain ? 'mp' : ''}" data-tip="${esc(tip)}"><div class="oi-l"><i style="width:${((r.peOI || 0) / mx) * 100}%"></i></div><span class="k">${esc(F(r.k, 0))}</span><div class="oi-c"><i style="width:${((r.ceOI || 0) / mx) * 100}%"></i></div></div>`;
  }).join('');
  $('#oi-stats').innerHTML = !os ? '' : [
    ['Put-call ratio', os.pcr.toFixed(2)], ['Max pain', F(os.maxPain, 0)], ['Total put OI', lakh(os.totalPE)], ['Total call OI', lakh(os.totalCE)],
    ['Support (put OI)', os.support.map((k) => F(k, 0)).join(', ')], ['Resistance (call OI)', os.resistance.map((k) => F(k, 0)).join(', ')],
  ].map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') + `<p>${esc(ix.name)} at ${esc(F(opt.underlying))}. Blue strike is at the money; outlined strike is max pain. OI in lakh contracts for the nearest expiry.</p>`;
}

// ---------------- swing ----------------
const SW = [
  { k: 'bo10', t: '10-day breakouts', d: 'Close beyond the prior 10-session high or low', up: 'Breakout', dn: 'Breakdown' },
  { k: 'bo50', t: '50-day breakouts', d: 'Close beyond the prior 50-session high or low', up: 'Breakout', dn: 'Breakdown' },
  { k: 'rev', t: 'Reversal radar', d: 'Stretched RSI, then a candle closes back through the prior bar', up: 'Bullish reversal', dn: 'Bearish reversal' },
];
function buildSwing() {
  $('#swing-sections').innerHTML = SW.map((s) => `<div class="panel swing" data-k="${s.k}">
    <div class="ph"><h2>${s.t}</h2><span class="note">${s.d}</span>
      <div class="seg" role="group" aria-label="${s.t} filter"><button data-f="all" class="on">All</button><button data-f="bull">Bullish</button><button data-f="bear">Bearish</button></div>
      <button class="more">See all</button></div>
    <div class="rail"></div></div>`).join('');
  $('#swing-sections').addEventListener('click', (e) => {
    const p = e.target.closest('.swing'); if (!p) return;
    const k = p.dataset.k, f = e.target.closest('[data-f]'), card = e.target.closest('.sc');
    if (f) { S.swingFilter[k] = f.dataset.f; $$('[data-f]', p).forEach((b) => b.classList.toggle('on', b === f)); renderSwing(); }
    if (e.target.closest('.more')) { S.swingAll[k] = !S.swingAll[k]; renderSwing(); }
    if (card) openModal(card.dataset.sym);
  });
}
function renderSwing() {
  const sw = S.swing; if (!sw) return;
  const today = [...sw.bo10, ...sw.bo50].filter((x) => x.barsAgo === 0);
  const bull = (l) => l.filter((x) => x.dir > 0).length, bear = (l) => l.filter((x) => x.dir < 0).length;
  const uniq = (d) => new Set(today.filter((x) => x.dir === d).map((x) => x.sym)).size;
  $('#swing-title').textContent = today.length ? `${uniq(1)} stocks broke out today and ${uniq(-1)} broke down` : 'No fresh breakouts today';
  const best = [...sw.bo10, ...sw.bo50, ...sw.rev].sort((a, b) => b.dir * b.since - a.dir * a.since)[0];
  $('#swing-figs').innerHTML = [
    fig('10-day', `${bull(sw.bo10)} / ${bear(sw.bo10)}`, 'up / down, 5 sessions'),
    fig('50-day', `${bull(sw.bo50)} / ${bear(sw.bo50)}`, 'up / down, 5 sessions'),
    fig('Reversals', `${bull(sw.rev)} / ${bear(sw.rev)}`, 'bullish / bearish'),
    best ? fig('Best follow-through', best.sym, `${P(best.since)} since signal`, cls(best.since)) : '',
  ].join('');
  for (const s of SW) {
    const p = $(`.swing[data-k="${s.k}"]`), f = S.swingFilter[s.k];
    const list = sw[s.k].filter((x) => f === 'all' || (f === 'bull' ? x.dir > 0 : x.dir < 0));
    const rail = $('.rail', p), all = !!S.swingAll[s.k];
    rail.classList.toggle('all', all);
    $('.more', p).textContent = all ? 'Show less' : `See all ${list.length}`;
    $('.more', p).hidden = list.length <= 4;
    const shown = all ? list : list.slice(0, 24);
    rail.innerHTML = shown.length ? shown.map((x) => {
      let h = 0; for (const ch of x.sym) h = (h * 31 + ch.charCodeAt(0)) % 360;
      const col = x.dir > 0 ? 'var(--up)' : 'var(--down)';
      return `<button class="sc" data-sym="${esc(x.sym)}">
        <div class="top"><span class="av" style="background:hsl(${h} 38% 34%)">${esc(x.sym.slice(0, 2))}</span><div><div class="s">${esc(x.sym)}</div><div class="sec">${esc(x.sector)}</div></div></div>
        ${sparkSVG(x.closes, 176, 40, col, x.level)}
        <div class="row"><span class="num">${esc(fD.format(x.t))}, ${x.barsAgo === 0 ? 'today' : x.barsAgo === 1 ? '1 session ago' : x.barsAgo + ' sessions ago'}</span></div>
        <div class="row"><span class="tag ${x.dir > 0 ? 'bull' : 'bear'}">${x.dir > 0 ? s.up : s.dn}</span><span class="num ${cls(x.since)}">${esc(P(x.since))}</span></div>
        <div class="row"><span class="note">Signal close</span><span class="num">${esc(inr(x.price))}</span></div></button>`;
    }).join('') : '<p class="empty">Nothing matches right now.</p>';
  }
}
function swingAlerts() {
  const sw = S.swing; if (!sw || state.live) return; // with the server running, its bot sends swing alerts
  const names = { bo10: '10-day', bo50: '50-day', rev: 'reversal' }, fresh = [];
  for (const k of ['bo10', 'bo50', 'rev']) for (const x of sw[k]) {
    if (x.barsAgo !== 0) continue;
    const key = `${k}:${x.sym}:${x.t}:${x.dir}`;
    if (S.seen.has(key)) continue;
    S.seen.add(key);
    if (S.primedSwing) fresh.push([`${x.sym} ${k === 'rev' ? (x.dir > 0 ? 'bullish reversal' : 'bearish reversal') : `${names[k]} ${x.dir > 0 ? 'breakout' : 'breakdown'}`} at ${inr(x.price)}`, x.dir]);
  }
  // One pop-up per refresh, however many setups appeared; every one is listed in the alerts panel.
  fresh.forEach(([text, dir]) => pushAlert(text, dir, Date.now(), true));
  if (fresh.length) announce(fresh.length > 1 ? `${fresh[0][0]}, and ${fresh.length - 1} more in alerts` : fresh[0][0], fresh[0][1]);
  S.primedSwing = true;
}

// ---------------- crypto ----------------
function ribbonOf(candles) { return A.trendRibbon(candles, { len: S.len, atrLen: 10, mult: S.mult }); }
function change24h(c) {
  const last = c.at(-1); if (!last) return NaN;
  const ref = c.find((x) => x[0] >= last[0] - 86400000);
  return ref && ref !== last ? (last[4] / ref[1] - 1) * 100 : NaN;
}
const refreshCrypto = once('cx', async () => {
  const coin = U.crypto.find((x) => x.id === S.coin) || U.crypto[0];
  const { candles, source } = await getCrypto(coin.id, S.coinTf);
  if (!candles.length) return;
  const rb = ribbonOf(candles), n = candles.length, last = candles[n - 1], tr = rb.trend[n - 1];
  const sig = rb.signals.at(-1), pl = sig ? sig.dir * (last[4] / sig.price - 1) * 100 : NaN;
  $('#cx-title').textContent = sig ? `${coin.name} is in ${tr > 0 ? 'an uptrend' : 'a downtrend'} since ${fDT(sig.t)}, ${P(pl)} on the signal` : `${coin.name}: waiting for the first signal`;
  const ch = change24h(candles), stop = rb.stop[n - 1], dist = (last[4] / stop - 1) * 100;
  $('#cx-figs').innerHTML = [
    fig(coin.short + '/USDT', usd(last[4]), P(ch) + ' in 24h', cls(ch)),
    fig('Trailing stop', usd(stop), `${P(Math.abs(dist))} away`),
    fig('Win rate', rb.stats.trades ? Math.round(rb.stats.winRate) + '%' : '–', `${rb.stats.trades} closed signals`),
    fig('Average signal', rb.stats.trades ? P(rb.stats.avg) : '–', 'per closed signal', cls(rb.stats.avg)),
  ].join('');
  $('#cx-chart-t').textContent = `${coin.short}/USDT, ${S.coinTf}`;
  srcTag('#cx-src', source);
  const up = '#22a861', dn = '#e5484d', key = coin.id + S.coinTf;
  S.cxChart.set({
    candles, keepView: key === S.lastCxKey,
    band: { a: rb.basis, b: rb.stop, colorAt: (i) => (rb.trend[i] > 0 ? 'rgba(34,168,97,.16)' : 'rgba(229,72,77,.16)') },
    lines: [{ values: rb.basis, colorAt: (i) => (rb.trend[i] > 0 ? up : dn), width: 2, label: `EMA ${S.len}`, legendColor: '#95a1b1' }, { values: rb.stop, colorAt: (i) => (rb.trend[i] > 0 ? up : dn), width: 1, label: `Stop ${S.mult}× ATR`, legendColor: '#95a1b1' }],
    markers: rb.signals.map((s) => ({ idx: s.idx, dir: s.dir, text: s.dir > 0 ? 'Buy' : 'Sell' })),
  });
  S.lastCxKey = key;
  $('#cx-now').innerHTML = sig ? `<div class="now">
      <div class="big"><span class="tag ${sig.dir > 0 ? 'bull' : 'bear'}">${sig.dir > 0 ? 'Long' : 'Short'}</span><b class="${cls(pl)}">${esc(P(pl))}</b></div>
      <div><span>Signal</span><strong>${esc(fDT(sig.t))}</strong></div><div><span>Entry</span><strong>${esc(usd(sig.price))}</strong></div>
      <div><span>Now</span><strong>${esc(usd(last[4]))}</strong></div><div><span>Stop</span><strong>${esc(usd(stop))}</strong></div>
      <div><span>Bars in trade</span><strong>${n - 1 - sig.idx}</strong></div><div><span>Risk to stop</span><strong>${esc(P(Math.abs(dist)))}</strong></div></div>`
    : '<p class="empty">No signal in this window yet.</p>';
  const recent = rb.signals.slice(-8).reverse();
  $('#cx-list').innerHTML = `<ul class="slist">${recent.map((s) => `<li><span class="tag ${s.dir > 0 ? 'bull' : 'bear'}">${s.dir > 0 ? 'Buy' : 'Sell'}</span><span><span class="num">${esc(usd(s.price))}</span><br><span class="when">${esc(fDT(s.t))}</span></span><span class="num ${cls(s.result)}">${esc(P(s.result))}${s.open ? ' open' : ''}</span></li>`).join('')}</ul>`;
});
const refreshBoard = once('board', async () => {
  const res = await Promise.all(U.crypto.map(async (coin) => ({ coin, ...(await getCrypto(coin.id, S.coinTf)) })));
  $('#board-note').textContent = `All coins on ${S.coinTf} candles with EMA ${S.len} and a ${S.mult}× ATR stop`;
  $('#board').innerHTML = `<thead><tr><th>Coin</th><th>Price</th><th>24h</th><th>Trend</th><th>Since</th><th>On signal</th></tr></thead><tbody>${res.map(({ coin, candles }) => {
    if (!candles.length) return '';
    const rb = ribbonOf(candles), n = candles.length, last = candles[n - 1], tr = rb.trend[n - 1], sig = rb.signals.at(-1);
    // Alert only on signals from closed candles: the forming candle can still flip back.
    const closed = rb.signals.filter((s) => s.idx < n - 1).at(-1);
    if (closed) {
      const key = `cx:${coin.id}:${S.coinTf}:${closed.t}:${closed.dir}`;
      if (!S.seen.has(key)) { S.seen.add(key); if (S.primedCrypto && closed.idx >= n - 3) pushAlert(`${coin.short} ${closed.dir > 0 ? 'buy' : 'sell'} signal on ${S.coinTf} at ${usd(closed.price)}`, closed.dir); }
    }
    const ch = change24h(candles), pl = sig ? sig.dir * (last[4] / sig.price - 1) * 100 : NaN;
    return `<tr data-id="${esc(coin.id)}"><td class="sym">${esc(coin.short)} <span class="note">${esc(coin.name)}</span></td><td>${esc(usd(last[4]))}</td><td class="${cls(ch)}">${esc(P(ch))}</td><td><span class="tag ${tr > 0 ? 'bull' : 'bear'}">${tr > 0 ? 'Up' : 'Down'}</span></td><td>${sig ? esc(fDT(sig.t)) : '–'}</td><td class="${cls(pl)}">${esc(P(pl))}</td></tr>`;
  }).join('')}</tbody>`;
  S.primedCrypto = true;
});

// ---------------- alerts ----------------
function pushAlert(text, dir, t = Date.now(), quiet = false) {
  S.alerts.unshift({ text, dir, t }); S.alerts.length = Math.min(S.alerts.length, 100);
  if ($('#drawer').hidden) S.unread++;
  renderBell(); renderAlerts();
  if (quiet) return;
  announce(text, dir);
}
function announce(text, dir) {
  toast(text, dir > 0 ? 'bull' : 'bear');
  try { if (window.Notification && Notification.permission === 'granted') new Notification('Market Radar', { body: text }); } catch { /* not allowed here */ }
}
function renderBell() { const b = $('#bell-n'); b.hidden = !S.unread; b.textContent = S.unread > 99 ? '99+' : S.unread; }
function renderAlerts() {
  $('#alerts').innerHTML = S.alerts.length ? S.alerts.map((a) => `<li class="${a.dir > 0 ? 'up' : 'down'}"><time>${esc(fDT(a.t))}</time>${esc(a.text)}</li>`).join('') : '<li class="note">No alerts yet. New breakouts and crypto signals appear here as they happen.</li>';
}
function toast(text, kind = '') {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.textContent = text;
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), 6000);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
}
async function enableNotify() {
  const note = $('#notify-note');
  try {
    if (!('Notification' in window)) throw new Error('unsupported');
    const p = await Notification.requestPermission();
    note.textContent = p === 'granted' ? 'On. Each new alert also shows as a system notification while this page is open.' : 'Permission was not given. Alerts still appear here and as pop-ups.';
  } catch { note.textContent = 'This browser frame does not allow notifications. Alerts still appear here and as pop-ups.'; }
}
async function pollServerAlerts() {
  const list = await getServerAlerts(S.lastServerAlert);
  for (const a of list.sort((x, y) => x.t - y.t)) {
    S.lastServerAlert = Math.max(S.lastServerAlert, a.t);
    if (S.seen.has(a.key)) continue;
    S.seen.add(a.key);
    pushAlert(a.text, a.dir, a.t);
  }
}

renderAlerts();
boot().catch((e) => { console.error(e); $('#banner').hidden = false; $('#banner').textContent = 'Could not start: ' + e.message; });
