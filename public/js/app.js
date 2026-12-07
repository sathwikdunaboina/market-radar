import { init, state, getMarket, getIndexCandles, getOptions, getServerAlerts, refreshHealth, getQuotes } from './data.js';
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
const crore = (x) => (x >= 1e7 ? '₹' + (x / 1e7).toLocaleString('en-IN', { maximumFractionDigits: x >= 1e9 ? 0 : 1 }) + ' Cr' : '₹' + (x / 1e5).toFixed(1) + ' L');
// Broad lists (Nifty 50, F&O, ...) overlap the industry sectors; a stock's home sector is its first industry one.
const isBroad = (s) => !!(s && (s.broad || s.fno || ['Nifty 50', 'Sensex', 'Mid Select'].includes(s.name)));
const fnoList = () => new Set((U.sectors.find((s) => s.fno) || { stocks: [] }).stocks);
const VIEWS = ['sectors', 'picks', 'sentiment', 'swing', 'chain'];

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
  sizeBy: 'turnover', heatScope: 'all', swingScope: 'all', chainSym: 'NIFTY', chainExp: '', chainRange: 10, sort: {}, query: {},
  idx: 'NIFTY', idxTf: '5m',
  swingFilter: { bo10: 'all', bo50: 'all', rev: 'all' }, swingAll: {},
  seen: new Set(), primedSwing: false, alerts: [], unread: 0,
  view: 'sectors', modalSym: null, lastServerAlert: 0, busy: {}, lastIdxKey: '', pickSince: {},
};
const PREF_KEYS = ['sizeBy', 'heatScope', 'swingScope', 'idx', 'idxTf', 'chainSym', 'chainRange'];
function loadPrefs() { try { Object.assign(S, JSON.parse(localStorage.getItem('mr-prefs') || '{}')); } catch { /* storage unavailable */ } }
function savePrefs() { try { localStorage.setItem('mr-prefs', JSON.stringify(Object.fromEntries(PREF_KEYS.map((k) => [k, S[k]])))); } catch { /* ignore */ } }
const once = (key, fn) => async (...a) => { if (S.busy[key]) return; S.busy[key] = true; try { await fn(...a); } catch (e) { console.error(e); } finally { S.busy[key] = false; } };

// ---------------- boot ----------------
async function boot() {
  U = await init();
  for (const s of U.sectors) for (const sym of s.stocks) (sectorOf[sym] ||= []).push(s.name);
  const byName = Object.fromEntries(U.sectors.map((s) => [s.name, s]));
  for (const [sym, list] of Object.entries(sectorOf)) primary[sym] = list.find((n) => !isBroad(byName[n])) || list[0];
  loadPrefs();
  buildStatic();
  window.addEventListener('hashchange', route);
  route();
  await refreshMarket();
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
  const jobs = [refreshMarket(), refreshView()];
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
  const hasFno = U.sectors.some((s) => s.fno);
  for (const [sel, key, after] of [['#heat-scope', 'heatScope', () => renderTreemap()], ['#swing-scope', 'swingScope', () => renderSwing()]]) {
    const g = $(sel);
    g.hidden = !hasFno;
    if (!hasFno) { S[key] = 'all'; continue; }
    g.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('on', b.dataset.scope === S[key]));
    g.addEventListener('click', (e) => {
      const b = e.target.closest('[data-scope]'); if (!b) return;
      S[key] = b.dataset.scope; savePrefs();
      g.querySelectorAll('[data-scope]').forEach((x) => x.classList.toggle('on', x === b));
      after();
    });
  }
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
  // top picks
  $('#pk-list').addEventListener('click', (e) => { const b = e.target.closest('[data-chain]'); if (b) showChain(b.dataset.chain, b.dataset.exp); });
  // option chain
  buildChain();
  $('#oi-full').addEventListener('click', () => showChain(S.idx));
  $('#m-chain').addEventListener('click', () => { const sym = S.modalSym; closeModal(); showChain(sym); });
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
  if (S.view === 'picks') return refreshPicks();
  if (S.view === 'sentiment') return refreshSentiment();
  if (S.view === 'chain') return refreshChain();
}

// ---------------- market ----------------
// The first view loads alongside the market; screens that use its breadth wait for it (at most 5 seconds).
let marketLoaded;
const firstMarket = new Promise((r) => { marketLoaded = r; });
const marketReady = () => Promise.race([firstMarket, new Promise((r) => setTimeout(r, 5000))]);
const refreshMarket = once('market', async () => {
  const m = await getMarket();
  S.market = m;
  S.snaps = A.snapshots(m.stocks);
  S.idxSnaps = A.snapshots(m.indices);
  S.sums = U.sectors.map((s) => A.sectorSummary(s.name, s.stocks, S.snaps));
  S.swing = A.swingScan(m.stocks, primary);
  marketLoaded();
  renderStatus(); renderTape(); renderSectors(); renderSwing(); swingAlerts();
  if (S.modalSym) renderModal(false);
  if (S.view === 'picks' && S.picks) renderPicks();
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
  const sums = heatGroups().sort((a, b) => b.avg - a.avg);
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
// All stocks: every sector and list except F&O (it would repeat ~200 tiles).
// F&O only: each F&O stock once, in its home sector; stocks with no industry sector go to "Other F&O".
function heatGroups() {
  if (S.heatScope !== 'fno') return S.sums.filter((s, i) => s.n && !U.sectors[i].fno);
  const groups = new Map();
  for (const sym of fnoList()) {
    if (!S.snaps[sym]) continue;
    const home = isBroad(U.sectors.find((s) => s.name === primary[sym])) ? 'Other F&O' : primary[sym];
    if (!groups.has(home)) groups.set(home, []);
    groups.get(home).push(sym);
  }
  return [...groups].map(([name, syms]) => A.sectorSummary(name, syms, S.snaps));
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
  U.sectors.forEach((s, i) => { $(`.card[data-i="${i}"]`).style.order = s.fno ? -1 : rank.has(s.name) ? rank.get(s.name) : 99; updateCard(i); });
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
  $('#m-chain').hidden = !fnoList().has(sym);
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
  await marketReady();
  const ix = U.indices.find((x) => x.id === S.idx) || U.indices[0];
  const [{ candles, source }, opt] = await Promise.all([getIndexCandles(ix.id, S.idxTf), getOptions(ix.id)]);
  S.idxCandles = candles;
  const os = opt && !opt.unavailable ? A.optionsSummary(opt) : null;
  const sec = S.sums.find((s) => s.name === ix.breadth);
  const sent = A.sentiment(candles, { breadth: sec ? { up: sec.up, down: sec.down } : null, options: os });
  $('#sent-title').textContent = `${ix.name} sentiment: ${sent.label} (${A.signed(sent.score)})`;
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
  dial.innerHTML = gaugeSVG(sent.score, W, 200) + `<div class="dial-v"><b class="${cls(sent.score >= 20 ? 1 : sent.score <= -20 ? -1 : 0)}">${esc(sent.label)}</b><span class="note">Score ${A.signed(sent.score)} on a −100 to +100 scale</span></div>`;
  $('#factors').innerHTML = sent.factors.map((f) => {
    const na = f.vote === null, v = na ? 0 : f.vote, w = Math.abs(v) * 50;
    return `<li><span>${esc(f.name)}<span class="d">${esc(f.detail)}</span></span><span class="vote" aria-hidden="true"><i style="${v >= 0 ? 'left' : 'right'}:50%;width:${w}%;background:var(--${v >= 0 ? 'up' : 'down'});border-radius:${v >= 0 ? '0 4px 4px 0' : '4px 0 0 4px'}"></i></span><span class="vv ${cls(v)}">${na ? 'n/a' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2)}</span></li>`;
  }).join('');
  renderOI(opt, os, ix);
});
const srcName = (source) => ({ demo: 'Simulated', yahoo: 'Yahoo, delayed', upstox: 'Upstox', nse: 'NSE' }[source] || 'Live');
function srcTag(sel, source) {
  const el = $(sel);
  el.className = 'src ' + (source === 'demo' ? 'demo' : 'live');
  el.textContent = srcName(source);
}
function renderOI(opt, os, ix) {
  if (!opt || opt.unavailable) {
    $('#oi').innerHTML = `<p class="empty">${esc((opt && opt.reason) || 'Option chain unavailable.')}</p>`;
    $('#oi-stats').innerHTML = ''; $('#oi-src').hidden = true; $('#oi-exp').textContent = '';
    return;
  }
  $('#oi-src').hidden = false; srcTag('#oi-src', opt.source);
  $('#oi-exp').textContent = `${opt.symbol} expiry ${fExp(opt.expiry)}`;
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
  ].map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') + `<p>${esc(ix.name)} at ${esc(F(opt.underlying))}. Blue strike is at the money; outlined strike is max pain. OI in lakhs for the nearest expiry.</p>`;
}

// ---------------- top picks ----------------
// For each index: 5-minute candles and the nearest expiry's chain give the sentiment (as on the Index sentiment
// screen); the chain of the expiry to trade (the next one on an expiry day) gives the strikes to rank.
const refreshPicks = once('picks', async () => {
  await marketReady();
  const list = U.indices.filter((x) => !x.tickerOnly);
  const usable = (o) => !!(o && !o.unavailable && o.strikes && o.strikes.length);
  const inputs = await Promise.all(list.map(async (ix) => {
    const [cd, near] = await Promise.all([getIndexCandles(ix.id, '5m'), getOptions(ix.id)]);
    const os = usable(near) ? A.optionsSummary(near) : null;
    const sec = S.sums.find((s) => s.name === ix.breadth);
    // Completed bars only, as in the backtest: while the session runs, the last 5-minute bar is still forming.
    const c = sessionOn() && cd.candles.length ? cd.candles.slice(0, -1) : cd.candles;
    const opts = { breadth: sec ? { up: sec.up, down: sec.down } : null, options: os };
    const sentiment = A.sentiment(c, opts);
    const prevScores = Array.from({ length: R.confirm - 1 }, (_, j) => A.sentiment(c.slice(0, -(j + 1)), opts).score);
    const asOf = c.length ? c[c.length - 1][0] + 300000 : Date.now();
    let chain = usable(near) ? near : null;
    const exp = chain && A.tradeExpiry(chain.expiries && chain.expiries.length ? chain.expiries : [chain.expiry], Date.now(), R.rollDays);
    if (exp && exp !== chain.expiry) { const next = await getOptions(ix.id, exp); if (usable(next)) chain = next; }
    return { id: ix.id, name: ix.name, candles: c, source: cd.source, sentiment, prevScores, asOf, os, chain, reason: chain ? '' : (near && near.reason) || 'Option chain unavailable.' };
  }));
  S.picks = { at: Date.now(), inputs, ...A.optionPicks(inputs) };
  // When each pick first appeared: the backtest takes a pick as it appears, not one that has been showing for an hour.
  const now = Date.now(), live = new Set();
  for (const q of S.picks.picks) { const k = `${q.id}:${q.side}`; live.add(k); if (!S.pickSince[k]) S.pickSince[k] = now; q.since = S.pickSince[k]; }
  for (const k of Object.keys(S.pickSince)) if (!live.has(k)) delete S.pickSince[k];
  if (S.view === 'picks') renderPicks();
});
const R = A.PICK_RULES;
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const WINDOW = `${hhmm(R.entryFrom)}–${hhmm(R.entryTo)} IST`;
// Is a session running now (live), or in the simulation?
const sessionOn = () => (state.live && S.market && S.market.source !== 'demo' ? A.marketStatus().open : !state.live && simMinute() < 375);
const rr = (q) => (q.ltp > q.sl ? ((q.target - q.ltp) / (q.ltp - q.sl)).toFixed(1) + ' : 1' : '–');
function daysLeft(iso) {
  const d = Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(A.istDateKey(Date.now()) + 'T00:00:00Z')) / 86400000);
  return d <= 0 ? 'expires today' : d === 1 ? '1 day left' : `${d} days left`;
}
function renderPicks() {
  const res = S.picks; if (!res) return;
  const { picks, indices, inputs } = res;
  const bull = indices.filter((r) => r.score >= R.minScore).length, bear = indices.filter((r) => r.score <= -R.minScore).length;
  const buy = picks.filter((q) => q.inWindow).length, n = picks.length;
  $('#pk-title').textContent = buy ? `Top ${buy === 1 ? 'index option' : buy + ' index options'} to buy now`
    : n ? `${n === 1 ? 'One index option' : n + ' index options'} to watch` : 'No index option to buy right now';
  const vix = S.idxSnaps.VIX, srcs = [...new Set(inputs.filter((x) => x.chain).map((x) => srcName(x.chain.source)))];
  $('#pk-figs').innerHTML = [
    fig('Index bias', bull && bear ? (bull > bear ? 'Mostly bullish' : bear > bull ? 'Mostly bearish' : 'Mixed') : bull ? 'Bullish' : bear ? 'Bearish' : 'Neutral', `${bull} up, ${bear} down, ${indices.length - bull - bear} neutral`, cls(bull - bear)),
    vix ? fig('India VIX', F(vix.price), P(vix.pct), cls(vix.pct)) : '',
    fig('Strikes scored', String(res.candidates), `${picks.length} picked`),
    fig('Option data', srcs.join(', ') || '–', `checked ${fTS.format(res.at)} IST`),
  ].join('');
  const none = inputs.every((x) => !x.chain) ? `No index option chain loaded. ${inputs[0] ? inputs[0].reason : ''}`
    : indices.every((r) => / is inside ±/.test(r.why)) ? `No index has a clear direction right now, so there is nothing to buy. Picks appear when an index's sentiment holds beyond +${R.minScore} or −${R.minScore}.`
      : 'Nothing to pick right now. The index read below gives the reason for each index.';
  const off = n && !buy ? `<p class="pk-off">New entries only between ${hhmm(R.entryFrom)} and ${hhmm(R.entryTo)} IST. Outside those hours these picks are to watch, not to buy: in the backtest, early and late entries won less often.</p>` : '';
  $('#pk-list').innerHTML = picks.length ? off + picks.map((q, i) => {
    const call = q.dir > 0, name = chainName(q.id), prev = q.ltpChg != null ? q.ltp - q.ltpChg : NaN, lk = q.lock;
    return `<article class="pk ${call ? 'bull' : 'bear'}">
      <div class="pk-h"><span class="rank" aria-label="Rank ${i + 1}">${i + 1}</span><div><div class="pk-s">${esc(q.symbol)} ${esc(F(q.k, q.k % 1 ? 2 : 0))} ${q.side}</div><div class="note">${esc(fExp(q.expiry))}, ${esc(daysLeft(q.expiry))} · ${q.moneyness}${q.since ? ` · since ${esc(fT.format(q.since))}` : ''}</div></div><span class="tag ${q.inWindow ? (call ? 'bull' : 'bear') : 'watch'}">${q.inWindow ? `Buy ${call ? 'call' : 'put'}` : 'Watch'}</span></div>
      <div class="pk-px"><span class="fig-v">${esc(inr(q.ltp))}</span><span class="num ${cls(q.ltpChg)}">${esc(chg2(q.ltpChg))}${prev > 0 ? ` (${esc(P((q.ltpChg / prev) * 100))})` : ''}</span><span class="note">last price</span></div>
      <dl class="pk-lv"><div><dt>Stop loss</dt><dd>${esc(inr(q.sl))}</dd></div><div><dt>Target</dt><dd>${esc(inr(q.target))}</dd></div><div data-tip="Reward to risk: target gain against stop-loss loss"><dt>R:R</dt><dd>${esc(rr(q))}</dd></div></dl>
      <p class="note">Also exit if ${esc(name)} ${call ? 'falls below' : 'rises above'} ${esc(F(q.idxStop, 0))}. Its target is ${esc(F(q.idxTarget, 0))}; now ${esc(F(q.spot, 0))}.${lk ? ` Once it reaches ${esc(F(lk.idx, 0))} (option about ${esc(inr(lk.at))}), move the stop up to ${esc(inr(lk.sl))} (${esc(name)} ${esc(F(lk.idxStop, 0))}).` : ''} Close by ${esc(hhmm(R.exitAt))} if neither is hit.${q.lot ? ` One lot of ${esc(q.lot)} costs about ₹${esc(Math.round(q.ltp * q.lot).toLocaleString('en-IN'))}.` : ''}</p>
      <div class="pk-sc"><span>Score <b>${q.score}</b> / 100</span><span class="meter" aria-hidden="true"><i style="width:${q.score}%"></i></span></div>
      <ul class="pk-why">${q.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      <button class="btn" data-chain="${esc(q.id)}" data-exp="${esc(q.expiry)}">Open option chain</button>
    </article>`;
  }).join('') : `<p class="empty">${esc(none)}</p>`;
  $('#pk-idx').innerHTML = '<thead><tr><th>Index</th><th>Price</th><th>Change</th><th>Sentiment</th><th>PCR</th><th>Expiry used</th><th>Picks</th></tr></thead><tbody>' + indices.map((r) => {
    const x = inputs.find((y) => y.id === r.id), sn = S.idxSnaps[r.id];
    const watch = r.picks && !picks.some((q) => q.id === r.id && q.inWindow);
    const got = r.picks ? `${r.picks} ${r.dir > 0 ? (r.picks > 1 ? 'calls' : 'call') : (r.picks > 1 ? 'puts' : 'put')} in the list${watch ? `, to watch (outside ${WINDOW})` : ''}` : r.why;
    return `<tr><td class="sym">${esc(r.name)}</td><td>${sn ? esc(F(sn.price)) : '–'}</td><td class="${sn ? cls(sn.pct) : ''}">${sn ? esc(P(sn.pct)) : '–'}</td>
      <td class="${cls(r.score >= 20 ? 1 : r.score <= -20 ? -1 : 0)}">${esc(r.label)} (${A.signed(r.score)})</td>
      <td>${x.os && Number.isFinite(x.os.pcr) ? x.os.pcr.toFixed(2) : '–'}</td><td>${x.chain ? esc(fExp(x.chain.expiry)) : '–'}</td><td class="why">${esc(got)}</td></tr>`;
  }).join('') + '</tbody>';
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
  if (!S.swing) return;
  const only = S.swingScope === 'fno' ? fnoList() : null;
  const sw = only ? Object.fromEntries(Object.entries(S.swing).map(([k, l]) => [k, Array.isArray(l) ? l.filter((x) => only.has(x.sym)) : l])) : S.swing;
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

// ---------------- option chain ----------------
const fExpF = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function fExp(iso) { const t = Date.parse(String(iso) + 'T00:00:00Z'); return Number.isFinite(t) ? fExpF.format(t) : String(iso || ''); }
// Quantities in Indian units: 12.4 K, 3.25 L, 1.10 Cr.
function qty(x, sign = false) {
  if (x == null || !Number.isFinite(x)) return '–';
  const a = Math.abs(x), s = x < 0 ? '−' : sign && x > 0 ? '+' : '';
  return s + (a >= 1e7 ? (a / 1e7).toFixed(2) + ' Cr' : a >= 1e5 ? (a / 1e5).toFixed(2) + ' L' : a >= 1e3 ? (a / 1e3).toFixed(1) + ' K' : String(Math.round(a)));
}
const px2 = (x) => (x == null || !Number.isFinite(x) ? '–' : F(x));
const chg2 = (x) => (x == null || !Number.isFinite(x) ? '–' : (x > 0 ? '+' : x < 0 ? '−' : '') + F(Math.abs(x)));
const ivF = (x) => (x == null || !Number.isFinite(x) || x <= 0 ? '–' : x.toFixed(1));
const NARROW = matchMedia('(max-width:760px)');
NARROW.addEventListener('change', () => { if (S.chain) renderChain(S.chain); });
const chainName = (sym) => { const ix = U.indices.find((x) => x.id === sym); return ix ? ix.name : sym; };

function buildChain() {
  const idx = U.indices.filter((x) => !x.tickerOnly);
  $('#ch-idx').innerHTML = idx.map((x) => `<button data-id="${esc(x.id)}">${esc(x.name)}</button>`).join('');
  $('#ch-list').innerHTML = [...fnoList()].sort().map((s) => `<option value="${esc(s)}"></option>`).join('');
  $('#ch-idx').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) showChain(b.dataset.id); });
  const inp = $('#ch-sym');
  const pick = () => {
    const v = inp.value.trim().toUpperCase();
    if (!v) return;
    if (fnoList().has(v) || idx.some((x) => x.id === v)) { inp.classList.remove('bad'); showChain(v); }
    else inp.classList.add('bad');
  };
  inp.addEventListener('change', pick);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
  inp.addEventListener('input', () => inp.classList.remove('bad'));
  $('#ch-exp').addEventListener('change', (e) => { S.chainExp = e.target.value; refreshChain(); });
  $$('#ch-range [data-n]').forEach((b) => b.classList.toggle('on', +b.dataset.n === S.chainRange));
  $('#ch-range').addEventListener('click', (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    S.chainRange = +b.dataset.n; savePrefs();
    $$('#ch-range [data-n]').forEach((x) => x.classList.toggle('on', x === b));
    if (S.chain) renderChain(S.chain);
  });
}
function showChain(sym, exp = '') {
  if (sym !== S.chainSym) { S.chainSym = sym; S.chainExp = ''; S.chain = null; savePrefs(); }
  if (exp) S.chainExp = exp;
  if (location.hash !== '#chain') location.hash = '#chain'; // route() loads it
  else refreshChain();
}
const refreshChain = once('chain', async () => {
  const sym = S.chainSym, isIdx = U.indices.some((x) => x.id === sym);
  $$('#ch-idx [data-id]').forEach((b) => b.classList.toggle('on', b.dataset.id === sym));
  const inp = $('#ch-sym'); if (document.activeElement !== inp) inp.value = isIdx ? '' : sym;
  const exp = S.chainExp, opt = await getOptions(sym, exp || undefined);
  if (sym !== S.chainSym || exp !== S.chainExp) { setTimeout(refreshChain, 0); return; } // changed while loading: load the new choice
  S.chain = { sym, ...opt };
  renderChain(S.chain);
});
function renderChain(opt) {
  const sym = opt.sym, name = chainName(sym), tbl = $('#ch-tbl');
  $('#ch-title').textContent = `${name} option chain`;
  if (opt.unavailable || !opt.strikes || !opt.strikes.length) {
    tbl.innerHTML = `<tbody><tr><td class="empty">${esc(opt.reason || 'Option chain unavailable.')}</td></tr></tbody>`;
    $('#ch-figs').innerHTML = ''; $('#ch-exp').innerHTML = ''; $('#ch-src').hidden = true; $('#ch-note').textContent = ''; $('#ch-foot').textContent = '';
    return;
  }
  const st = opt.strikes, os = A.optionsSummary(opt);
  const snap = S.idxSnaps[sym] || S.snaps[sym];
  const spot = Number.isFinite(opt.underlying) && opt.underlying > 0 ? opt.underlying : snap ? snap.price : NaN;
  let ai = 0; st.forEach((x, i) => { if (Math.abs(x.k - spot) < Math.abs(st[ai].k - spot)) ai = i; });
  const n = S.chainRange, rows = n ? st.slice(Math.max(0, ai - n), ai + n + 1) : st;
  const mx = Math.max(1, ...rows.flatMap((r) => [r.ceOI || 0, r.peOI || 0]));
  const atm = st[ai], atmIV = [atm.ceIV, atm.peIV].filter((x) => x > 0);
  const days = Math.max(0, Math.round((Date.parse(opt.expiry + 'T15:30:00+05:30') - Date.now()) / 86400000));
  // expiry picker
  const exps = (opt.expiries && opt.expiries.length ? opt.expiries : [opt.expiry]).filter(Boolean);
  $('#ch-exp').innerHTML = exps.map((e) => `<option value="${esc(e)}" ${e === opt.expiry ? 'selected' : ''}>${esc(fExp(e))}</option>`).join('');
  $('#ch-sub').textContent = `Expiry ${fExp(opt.expiry)}, ${days === 0 ? 'today' : days === 1 ? '1 day left' : days + ' days left'}. Calls on the left, puts on the right. Shaded cells are in the money.`;
  $('#ch-figs').innerHTML = [
    fig(name, F(spot), snap ? P(snap.pct) : '', snap ? cls(snap.pct) : ''),
    os ? fig('Put-call ratio', Number.isFinite(os.pcr) ? os.pcr.toFixed(2) : '–', os.pcr > 1.2 ? 'puts heavy' : os.pcr < 0.7 ? 'calls heavy' : 'balanced') : '',
    os ? fig('Max pain', F(os.maxPain, 0), `${P((os.maxPain / spot - 1) * 100)} from spot`) : '',
    atmIV.length ? fig('ATM IV', (atmIV.reduce((a, b) => a + b, 0) / atmIV.length).toFixed(1) + '%', `strike ${F(atm.k, 0)}`) : '',
    os ? fig('Support / resistance', `${F(os.support[0], 0)} / ${F(os.resistance[0], 0)}`, 'highest put / call OI') : '',
  ].join('');
  $('#ch-h').textContent = `${opt.symbol || sym} ${fExp(opt.expiry)}`;
  $('#ch-src').hidden = false; srcTag('#ch-src', opt.source);
  $('#ch-note').textContent = opt.lot ? `Lot size ${opt.lot}` : '';
  // table
  const span = NARROW.matches ? 3 : 6; // Volume, IV and Chg are hidden on narrow screens
  const head = `<thead><tr><th colspan="${span}">Calls</th><th class="k"></th><th colspan="${span}">Puts</th></tr><tr>
    <th>OI</th><th>Chg OI</th><th class="ox">Volume</th><th class="ox">IV</th><th>LTP</th><th class="ox">Chg</th><th class="k">Strike</th>
    <th class="pe ox">Chg</th><th class="pe">LTP</th><th class="pe ox">IV</th><th class="pe ox">Volume</th><th class="pe">Chg OI</th><th class="pe">OI</th></tr></thead>`;
  const cell = (side, itm, cls2, v, extra = '') => `<td class="${side}${itm ? ' itm' : ''} ${cls2}">${extra}${v}</td>`;
  let spotDone = false;
  const body = rows.map((r) => {
    let pre = '';
    if (!spotDone && Number.isFinite(spot) && r.k > spot) { spotDone = true; pre = `<tr class="spot"><td colspan="${span * 2 + 1}">${esc(name)} ${esc(F(spot))}</td></tr>`; }
    const ci = r.k < spot, pi = r.k > spot;
    const bar = (v) => `<i style="width:${(((v || 0) / mx) * 100).toFixed(1)}%"></i>`;
    return pre + `<tr class="${r === atm ? 'atm' : ''} ${os && r.k === os.maxPain ? 'mp' : ''}">` +
      cell('ce', ci, 'oi', `<span>${qty(r.ceOI)}</span>`, bar(r.ceOI)) + cell('ce', ci, cls(r.ceChg), qty(r.ceChg, true)) + cell('ce', ci, 'ox', qty(r.ceVol)) +
      cell('ce', ci, 'ox', ivF(r.ceIV)) + cell('ce', ci, 'ltp', px2(r.ceLtp)) + cell('ce', ci, 'ox ' + cls(r.ceLtpChg), chg2(r.ceLtpChg)) +
      `<td class="k">${esc(F(r.k, r.k % 1 ? 2 : 0))}</td>` +
      cell('pe', pi, 'ox ' + cls(r.peLtpChg), chg2(r.peLtpChg)) + cell('pe', pi, 'ltp', px2(r.peLtp)) + cell('pe', pi, 'ox', ivF(r.peIV)) +
      cell('pe', pi, 'ox', qty(r.peVol)) + cell('pe', pi, cls(r.peChg), qty(r.peChg, true)) + cell('pe', pi, 'oi', `<span>${qty(r.peOI)}</span>`, bar(r.peOI)) + '</tr>';
  }).join('') + (!spotDone && Number.isFinite(spot) ? `<tr class="spot"><td colspan="${span * 2 + 1}">${esc(name)} ${esc(F(spot))}</td></tr>` : '');
  const sum = (k) => st.reduce((a, r) => a + (r[k] || 0), 0);
  const foot = `<tfoot><tr><td>${qty(sum('ceOI'))}</td><td class="${cls(sum('ceChg'))}">${qty(sum('ceChg'), true)}</td><td class="ox">${qty(sum('ceVol'))}</td><td class="ox"></td><td></td><td class="ox"></td>
    <td class="k">Total</td><td class="pe ox"></td><td class="pe"></td><td class="pe ox"></td><td class="pe ox">${qty(sum('peVol'))}</td><td class="pe ${cls(sum('peChg'))}">${qty(sum('peChg'), true)}</td><td class="pe">${qty(sum('peOI'))}</td></tr></tfoot>`;
  const keep = tbl.closest('.chain-wrap').scrollTop;
  tbl.innerHTML = head + `<tbody>${body}</tbody>` + foot;
  tbl.closest('.chain-wrap').scrollTop = keep;
  $('#ch-foot').textContent = `${n ? `Showing ${rows.length} of ${st.length} strikes around the money.` : `All ${st.length} strikes.`} Blue strike is at the money; outlined strike is max pain. Totals cover every strike for this expiry. IV in %.`;
}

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
  $('#alerts').innerHTML = S.alerts.length ? S.alerts.map((a) => `<li class="${a.dir > 0 ? 'up' : 'down'}"><time>${esc(fDT(a.t))}</time>${esc(a.text)}</li>`).join('') : '<li class="note">No alerts yet. New breakouts and reversals appear here as they happen.</li>';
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
