import { init, state, getMarket, getIndexCandles, getOptions, getServerAlerts, refreshHealth, getQuotes, getFlow } from './data.js';
import * as A from './analytics.js';
import { CandleChart, FanChart, gaugeSVG, sparkSVG, areaSpark, SPARKS, short } from './charts.js';
import { simMinute } from './demo.js';
import { initDesk, VIEW_GROUP, DESK_VIEWS, markSubnav } from './desk.js';
import { initNews } from './news.js';
import { initStar } from './star.js';
import { initBooks } from './books.js';

import { $, $$, esc, fT, fTS, fD, fDT, cls, P, F, inr, fig, fExp, qty, srcName, srcTag } from './ui.js';
const crore = (x) => (x >= 1e7 ? '₹' + A.nf(0, x >= 1e9 ? 0 : 1).format(x / 1e7) + ' Cr' : '₹' + (x / 1e5).toFixed(1) + ' L');
// Broad lists (Nifty 50, F&O, ...) overlap the industry sectors; a stock's home sector is its first industry one.
const isBroad = A.isBroadSector;
const fnoList = () => new Set((U.sectors.find((s) => s.fno) || { stocks: [] }).stocks);
const VIEWS = ['home', 'star', 'books', 'sectors', 'picks', 'stocks', 'news', 'flow', 'sentiment', 'swing', 'chain', ...DESK_VIEWS];
let desk; // the F&O desk screens (desk.js)
let news; // the News screen (news.js)
let star; // the Star pick screen (star.js)
let books; // the Book picks screen (books.js)

function heat(p) {
  const t = Math.max(-1, Math.min(1, p / 3)), k = Math.abs(t) ** 0.75;
  const n = [53, 60, 70], to = t >= 0 ? [22, 137, 74] : [181, 42, 42];
  return `rgb(${n.map((v, i) => Math.round(v + (to[i] - v) * k)).join(',')})`;
}
const arrow = (s) => s > 0
  ? '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Bullish"><path d="M8 2l5.5 6.5H10V14H6V8.5H2.5z" fill="var(--up)"/></svg>'
  : s < 0 ? '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Bearish"><path d="M8 14l5.5-6.5H10V2H6v5.5H2.5z" fill="var(--down)"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Neutral"><rect x="3" y="7" width="10" height="2" rx="1" fill="var(--neutral)"/></svg>';

let U;
const sectorOf = {}, primary = {};
const S = {
  market: null, snaps: {}, idxSnaps: {}, sums: [], swing: null,
  sizeBy: 'turnover', heatScope: 'all', swingScope: 'all', chainSym: 'NIFTY', chainExp: '', chainRange: 10, sort: {}, sq: '',
  idx: 'NIFTY', idxTf: '5m',
  swingFilter: { bo10: 'all', bo50: 'all', rev: 'all' }, swingAll: {},
  seen: new Set(), primedSwing: false, alerts: [], unread: 0,
  view: 'home', modalSym: null, lastServerAlert: 0, busy: {}, lastIdxKey: '', pickSince: {}, stockSince: {}, intra: {}, tapePx: {},
  pkIdx: 'NIFTY', pinned: [], flSide: 'all', flSort: 'move', flSec: '', flSym: '', flHov: '', flMore: {},
};
const PREF_KEYS = ['sizeBy', 'heatScope', 'swingScope', 'idx', 'idxTf', 'chainSym', 'chainRange', 'pkIdx', 'pinned', 'flSide', 'flSort', 'flSec'];
function loadPrefs() { try { Object.assign(S, JSON.parse(localStorage.getItem('mr-prefs') || '{}')); } catch { /* storage unavailable */ } }
function savePrefs() { try { localStorage.setItem('mr-prefs', JSON.stringify(Object.fromEntries(PREF_KEYS.map((k) => [k, S[k]])))); } catch { /* ignore */ } }
const once = (key, fn) => async (...a) => { if (S.busy[key]) return; S.busy[key] = true; try { await fn(...a); } catch (e) { console.error(e); } finally { S.busy[key] = false; } };

// ---------------- boot ----------------
async function boot() {
  U = await init();
  for (const s of U.sectors) for (const sym of s.stocks) (sectorOf[sym] ||= []).push(s.name);
  Object.assign(primary, A.homeSectors(U.sectors));
  loadPrefs();
  buildStatic();
  desk = initDesk({ S, U, showChain, openModal, toast, pushAlert, fnoList });
  news = initNews({ S, U, openModal });
  star = initStar({ S, U, primary, news, refreshPicks, refreshStockPicks, refreshFlow, pickCards, emptyPicks, showChain, openModal, simulated });
  books = initBooks({ S, fnoList, refreshFlow, showChain, openModal, simulated });
  window.addEventListener('hashchange', route);
  route();
  refreshIntra();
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
  const left = `${Math.max(0, Math.ceil((S.nextAt - Date.now()) / 1000))}s`;
  $$('[data-next-in]').forEach((el) => { el.textContent = left; });
  renderClock();
}
const refreshAll = once('all', async () => {
  S.nextAt = Date.now() + refreshMs();
  const jobs = [refreshMarket(), refreshView(true), refreshIntra()];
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
  // index picks: Nifty 50 unless another index (or all) is chosen
  $('#pk-pick').innerHTML = PK_IDX.filter(([id]) => id === 'all' || U.indices.some((x) => x.id === id && !x.tickerOnly)).map(([id, n]) => `<button data-id="${esc(id)}">${esc(n)}</button>`).join('');
  segBind('#pk-pick', 'id', (v) => { S.pkIdx = v; }, S.pkIdx, renderPicks);
  const toChain = (e) => { const b = e.target.closest('[data-chain]'); if (b) showChain(b.dataset.chain, b.dataset.exp); };
  $('#pk-list').addEventListener('click', toChain);
  // stock picks
  $('#sp-cards').addEventListener('click', toChain);
  $('#sp-read').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) openModal(b.dataset.sym); });
  $('#sp-list').innerHTML = [...fnoList()].sort().map((x) => `<option value="${esc(x)}"></option>`).join('');
  const pin = () => {
    const inp = $('#sp-pin'), v = inp.value.trim().toUpperCase();
    if (!fnoList().has(v)) { inp.classList.toggle('bad', !!v); return; }
    inp.classList.remove('bad'); inp.value = '';
    if (!S.pinned.includes(v)) { S.pinned = [...S.pinned, v].slice(-8); savePrefs(); renderPins(); rerunStockPicks(); }
  };
  $('#sp-pin-add').addEventListener('click', pin);
  $('#sp-pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') pin(); });
  $('#sp-pins').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unpin]'); if (!b) return;
    S.pinned = S.pinned.filter((x) => x !== b.dataset.unpin); savePrefs(); renderPins(); rerunStockPicks();
  });
  renderPins();
  // order flow
  segBind('#fl-side', 'side', (v) => { S.flSide = v; }, S.flSide, renderFlow);
  segBind('#fl-sort', 'sort', (v) => { S.flSort = v; }, S.flSort, renderFlow);
  $('#fl-sec').addEventListener('change', (e) => { S.flSec = e.target.value; savePrefs(); renderFlow(); });
  $('#fl-secs').addEventListener('click', (e) => { const b = e.target.closest('[data-flsec]'); if (!b) return; S.flSec = b.dataset.flsec === S.flSec ? '' : b.dataset.flsec; savePrefs(); renderFlow(); });
  for (const id of ['#fl-bull', '#fl-bear', '#fl-board']) $(id).addEventListener('click', (e) => {
    const more = e.target.closest('[data-flmore]');
    if (more) { S.flMore[more.dataset.flmore] = true; renderFlow(); return; }
    const t = e.target.closest('[data-fl]'); if (t) pickFlow(t.dataset.fl, true);
  });
  $('#fl-insp').addEventListener('click', (e) => {
    const c = e.target.closest('[data-flchain]'); if (c) showChain(c.dataset.flchain);
    const d = e.target.closest('[data-fldaily]'); if (d) openModal(d.dataset.fldaily);
  });
  // a board tile or card under the pointer lights up its line in the fan and its link
  const boardHover = (sym) => { if (sym === S.flHov) return; S.flHov = sym; S.fan.hov = sym; S.fan.schedule(); };
  $('#fl-board').addEventListener('pointerover', (e) => { const t = e.target.closest('.fb-tiles [data-fl], .fb-cards [data-fl]'); boardHover(t ? t.dataset.fl : ''); });
  $('#fl-board').addEventListener('pointerleave', () => boardHover(''));
  S.fan = new FanChart($('#fl-fan'), {
    strip: true, onDraw: () => drawLinks(),
    label: 'Session fan: each F&O stock\'s change since the previous close, ending in a bar per stock at its change now',
    onPick: (sym) => pickFlow(sym, true),
    onHover: (h, e) => {
      if (!h) { S.hideTip(); return; }
      const r = S.flow && S.flow.map.get(h.sym);
      S.showTip(`${h.sym}${r && r.sector ? ' · ' + r.sector : ''}\n${fT.format(h.t)} IST  ${P(h.pct)} on the day${r && r.buildup ? '\n' + r.buildup.label : ''}`, e);
    },
  });
  // option chain
  buildChain();
  $('#oi-full').addEventListener('click', () => showChain(S.idx));
  $('#m-chain').addEventListener('click', () => { const sym = S.modalSym; closeModal(); showChain(sym); });
  // drawer, modal, tooltips
  const themeBtn = $('#theme'), setTheme = (light) => {
    if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
    themeBtn.setAttribute('aria-label', light ? 'Switch to the dark theme' : 'Switch to the light theme');
    try { localStorage.setItem('mr-theme', light ? 'light' : 'dark'); } catch { /* ignore */ }
    S.idxChart.draw(); if (S.mChart) S.mChart.draw(); S.fan.draw(); if (S.flChart) S.flChart.draw(); if (desk) desk.redraw(); // canvas charts read the theme's colours when they draw
  };
  themeBtn.setAttribute('aria-label', document.documentElement.dataset.theme === 'light' ? 'Switch to the dark theme' : 'Switch to the light theme');
  themeBtn.addEventListener('click', () => setTheme(document.documentElement.dataset.theme !== 'light'));
  $('#bell').addEventListener('click', () => { const d = $('#drawer'); d.hidden = !d.hidden; if (!d.hidden) { S.unread = 0; renderBell(); } });
  $('#drawer-x').addEventListener('click', () => { $('#drawer').hidden = true; });
  $('#notify').addEventListener('click', enableNotify);
  $('#m-x').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); $('#drawer').hidden = true; } });
  const tip = $('#tip');
  const showTip = (text, e) => {
    tip.textContent = text; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(window.innerWidth - r.width - 8, e.clientX + 14) + 'px';
    tip.style.top = (e.clientY + 16 + r.height > window.innerHeight ? e.clientY - r.height - 10 : e.clientY + 16) + 'px';
  };
  S.showTip = showTip; S.hideTip = () => { tip.hidden = true; };
  let hovSpark = null;
  document.addEventListener('pointermove', (e) => {
    if (e.target.closest && e.target.closest('.fan, [data-own-tip]')) return; // these charts show their own tooltip
    const sp = e.target.closest && e.target.closest('.ispark[data-spark]');
    if (hovSpark && hovSpark !== sp) { hovSpark.classList.remove('hov'); hovSpark = null; }
    const d = sp && e.pointerType !== 'touch' && SPARKS.get(sp.dataset.spark);
    if (d) { // intraday sparkline: guide line, dot and the price at that bar
      const r = sp.getBoundingClientRect(), n = d.v.length, i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
      sp.style.setProperty('--x', `${((i / (n - 1)) * 100).toFixed(2)}%`); sp.style.setProperty('--y', `${(d.y[i] * 100).toFixed(2)}%`);
      sp.classList.add('hov'); hovSpark = sp;
      showTip(`${d.name}${d.t[i] ? ', ' + fT.format(d.t[i]) + ' IST' : ''}\n${F(d.v[i])}${Number.isFinite(d.ref) ? `  ${P((d.v[i] / d.ref - 1) * 100)} on the day` : ''}`, e);
      return;
    }
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t || e.pointerType === 'touch') { tip.hidden = true; return; }
    showTip(t.dataset.tip, e);
  });
  // dashboard
  $('#home-idx').addEventListener('click', (e) => { const b = e.target.closest('[data-idx]'); if (b) goIndex(b.dataset.idx); });
  $('#home-sectors').addEventListener('click', (e) => { const b = e.target.closest('[data-sec]'); if (b) goSector(+b.dataset.sec); });
  for (const sel of ['#home-gain', '#home-lose', '#home-active', '#home-swing']) $(sel).addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) openModal(b.dataset.sym); });
  $('#sec-q').addEventListener('input', (e) => { S.sq = e.target.value.trim().toUpperCase(); U.sectors.forEach((_, i) => updateCard(i)); searchNote(); });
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
  const top = VIEW_GROUP[S.view] || S.view;
  $$('#tabs a').forEach((a) => { a.classList.toggle('on', a.dataset.v === top); a.setAttribute('aria-current', a.dataset.v === top ? 'page' : 'false'); });
  if (VIEW_GROUP[S.view]) { // a tab with sub-screens reopens the one used last
    const a = $(`#tabs a[data-v="${top}"]`); if (a) a.setAttribute('href', '#' + S.view);
    markSubnav(S.view);
  }
  const tabs = $('#tabs'), on = $('#tabs a.on');
  if (on && tabs.scrollWidth > tabs.clientWidth) { const l = on.offsetLeft - tabs.offsetLeft; if (l < tabs.scrollLeft || l + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth - 28) tabs.scrollLeft = l - 16; }
  if (S.view === 'sectors') renderTreemap();
  if (S.view === 'home') renderHome();
  refreshView();
}
function refreshView(fromTick = false) {
  if (DESK_VIEWS.includes(S.view)) return desk.refresh(S.view, fromTick);
  if (S.view === 'home') return refreshHome();
  if (S.view === 'star') { star.render(); return star.refresh(); }
  if (S.view === 'books') { books.render(); return books.refresh(); }
  if (S.view === 'picks') return refreshPicks();
  if (S.view === 'stocks') { showStockBacktest(); return refreshStockPicks(); }
  if (S.view === 'news') { news.render(); return news.refresh(); }
  if (S.view === 'flow') return refreshFlow();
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
  if (S.view === 'stocks' && S.spicks) renderStockPicks();
  if (S.view === 'flow' && S.flowRaw) { buildFlow(); renderFlow(); }
  if (S.view === 'news') news.render();
  if (S.view === 'star') star.update();
  if (S.view === 'books') books.update();
  if (S.view === 'home') renderHome();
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
// NSE session clock (holidays are not modelled): minutes to the close, or when it next opens.
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
function nseClock(now = Date.now()) {
  const p = A.istParts(now), wk = (d) => d >= 1 && d <= 5;
  if (wk(p.dow) && p.min >= A.SESSION_OPEN && p.min < A.SESSION_CLOSE) return { open: true, mins: A.SESSION_CLOSE - p.min, text: `NSE open, closes in ${dur(A.SESSION_CLOSE - p.min)}` };
  let d = wk(p.dow) && p.min < A.SESSION_OPEN ? 0 : 1;
  while (!wk((p.dow + d) % 7)) d++;
  const mins = d * 1440 + A.SESSION_OPEN - p.min;
  return { open: false, mins, text: `NSE closed, opens ${d === 0 ? 'in ' + dur(mins) : d === 1 ? 'tomorrow at 09:15' : DOW[(p.dow + d) % 7] + ' at 09:15'}` };
}
const simulated = () => !state.live && S.market && S.market.source === 'demo';
const simClock = () => fT.format(Date.UTC(2000, 0, 1, 3, 45) + simMinute() * 60000);
// First item of the tape: is the market open, and for how long (or the simulated session's clock).
function renderClock() {
  const el = $('#tape .clk'); if (!el || !S.market) return;
  const sim = simulated(), k = sim ? { open: simMinute() < 375 } : nseClock();
  el.classList.toggle('open', k.open);
  const html = sim ? `<i class="dot"></i><span>Simulated session</span><b class="num">${simClock()}</b>`
    : `<i class="dot"></i><span>${esc(k.text.replace(/,.*/, ''))}</span><span class="n">${esc(k.text.replace(/^[^,]*, /, ''))}</span>`;
  if (el.dataset.k !== html) { el.dataset.k = html; el.innerHTML = html; }
}
// The tape is built once and then updated in place, so a changed price can flash.
function renderTape() {
  const tape = $('#tape');
  const ids = U.indices.filter((ix) => S.idxSnaps[ix.id]).map((ix) => ix.id).join(',');
  if (tape.dataset.ids !== ids) {
    tape.dataset.ids = ids;
    tape.innerHTML = '<div class="tk clk"></div>' + U.indices.filter((ix) => S.idxSnaps[ix.id]).map((ix) => `<div class="tk" data-id="${esc(ix.id)}"><span class="n">${esc(ix.name)}</span><span class="tsp"></span><span class="p num"></span><span class="c num"></span></div>`).join('')
      + '<div class="tk ad"></div><div class="tk st"></div>';
  }
  for (const el of $$('.tk[data-id]', tape)) {
    const id = el.dataset.id, s = S.idxSnaps[id]; if (!s) continue;
    const pEl = $('.p', el), cEl = $('.c', el), was = S.tapePx[id];
    pEl.textContent = F(s.price); cEl.textContent = P(s.pct); cEl.className = 'c num ' + cls(s.pct);
    if (was != null && was !== s.price) { pEl.classList.remove('fl-up', 'fl-dn'); void pEl.offsetWidth; pEl.classList.add(s.price > was ? 'fl-up' : 'fl-dn'); }
    S.tapePx[id] = s.price;
    const d = S.intra[id], day = d ? A.lastSession(d.candles, 1).map((x) => x[4]) : [];
    $('.tsp', el).innerHTML = day.length > 1 ? sparkSVG(day, 54, 18, s.pct >= 0 ? 'var(--up)' : 'var(--down)', s.prevClose) : '';
  }
  const all = Object.values(S.snaps), up = all.filter((s) => s.pct > 0).length, dn = all.filter((s) => s.pct < 0).length;
  $('.ad', tape).innerHTML = `<span class="n">Advances</span><span class="num up">${up}</span><span class="abar mini" aria-hidden="true"><i style="flex:${up};background:var(--up)"></i><i style="flex:${dn};background:var(--down)"></i></span><span class="num down">${dn}</span><span class="n">Declines</span>`;
  let st;
  if (simulated()) st = ''; // the clock at the start of the tape shows the simulated time
  else {
    const when = A.marketStatus().open || S.market.source === 'demo' ? `Updated ${fTS.format(S.market.asOf)} IST` : `NSE closed, checked ${fTS.format(S.checkedAt || Date.now())} IST`;
    const left = Math.max(0, Math.ceil(((S.nextAt || Date.now()) - Date.now()) / 1000));
    st = `<span class="n">${esc(when)}</span><span class="n">· next refresh in <span data-next-in class="num">${left}s</span></span><button class="btn tiny" data-refresh title="Refresh now">Refresh</button>`;
  }
  const stEl = $('.st', tape);
  stEl.hidden = !st;
  if (stEl.dataset.k !== st) { stEl.dataset.k = st; stEl.innerHTML = st; }
  renderClock();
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
  if (S.view === 'home') renderHome();
  if (S.modalSym) renderModal(false);
  const ib = q.indices && q.indices[S.idx], ic = S.idxCandles;
  if (S.view === 'sentiment' && ib && ic && ic.length) { // move the forming intraday candle with the live price
    const k = ic[ic.length - 1];
    if (A.istDateKey(k[0]) === A.istDateKey(ib[0])) { k[4] = ib[4]; k[2] = Math.max(k[2], ib[4]); k[3] = Math.min(k[3], ib[4]); S.idxChart.draw(); }
  }
});

// ---------------- dashboard ----------------
const refreshHome = once('home', async () => {
  await marketReady();
  await Promise.allSettled([refreshPicks(), refreshStockPicks(), refreshIntra()]);
  renderHome();
});
const skel = (n, c) => Array.from({ length: n }, () => `<div class="${c} skel"></div>`).join('');
const fDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' });
function goIndex(id) {
  S.idx = id; savePrefs();
  $$('#idx-pick button').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  location.hash = '#sentiment';
}
function goSector(i) {
  if (S.sq) { S.sq = ''; $('#sec-q').value = ''; U.sectors.forEach((_, j) => updateCard(j)); searchNote(); }
  location.hash = '#sectors';
  setTimeout(() => {
    const c = $(`.card[data-i="${i}"]`); if (!c) return;
    c.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    c.classList.remove('hl'); void c.offsetWidth; c.classList.add('hl');
  }, 80);
}
function renderHome() {
  if (S.view !== 'home') return;
  if (!S.market) { // first load
    $('#home-idx').innerHTML = skel(U.indices.length, 'icard');
    $('#home-breadth').innerHTML = skel(1, 'skel-b'); $('#home-picks').innerHTML = skel(4, 'skel-row'); $('#home-spicks').innerHTML = skel(4, 'skel-row');
    $('#home-sectors').innerHTML = skel(12, 'stile'); ['#home-gain', '#home-lose', '#home-active'].forEach((id) => { $(id).innerHTML = skel(6, 'skel-row'); });
    return;
  }
  const all = Object.values(S.snaps), up = all.filter((x) => x.pct > 0).length, dn = all.filter((x) => x.pct < 0).length;
  const nf = S.idxSnaps.NIFTY, vix = S.idxSnaps.VIX;
  const secs = S.sums.filter((x, i) => x.n && !isBroad(U.sectors[i])).sort((a, b) => b.avg - a.avg);
  const res = S.picks, sp = S.spicks, nBuy = (r) => (r ? r.picks.filter((q) => q.inWindow).length : 0), nAll = (r) => (r ? r.picks.length : 0);
  const buy = nBuy(res) + nBuy(sp), watch = nAll(res) + nAll(sp) - buy;
  $('#home-title').textContent = nf ? `Nifty 50 ${nf.pct >= 0 ? 'up' : 'down'} ${Math.abs(nf.pct).toFixed(2)}% at ${F(nf.price)}, with ${up} of ${all.length} stocks advancing` : `${up} of ${all.length} stocks advancing`;
  $('#home-sub').textContent = `${fDay.format(Date.now())}. ${simulated() ? `Simulated session at ${simClock()}; prices are made up so you can try every screen.` : nseClock().text + '.'} Indices, breadth, sectors, movers and the latest signals in one place.`;
  const best = secs[0], bias = res ? res.indices.reduce((a, r) => a + Math.sign(r.score >= R.minScore ? 1 : r.score <= -R.minScore ? -1 : 0), 0) : 0;
  $('#home-figs').innerHTML = [
    fig('Advance : decline', `${up} : ${dn}`, `${Math.round((up / (all.length || 1)) * 100)}% advancing`, up >= dn ? 'up' : 'down'),
    best ? fig('Sectors up', `${secs.filter((x) => x.avg > 0).length} of ${secs.length}`, `best ${best.name} ${P(best.avg)}`, cls(best.avg)) : '',
    vix ? fig('India VIX', F(vix.price), P(vix.pct), cls(vix.pct)) : '',
    fig('Option picks', res ? (buy ? `${buy} to buy` : watch ? `${watch} to watch` : 'None now') : '…', res ? (nAll(res) + nAll(sp) ? `${nAll(res)} index · ${nAll(sp)} stock` : bias > 0 ? 'indices lean bullish' : bias < 0 ? 'indices lean bearish' : 'no clear index trend') : 'reading option chains', bias > 0 ? 'up' : bias < 0 ? 'down' : ''),
  ].join('');
  renderHomeIdx(); renderBreadth(all); renderHomePicks(); renderHomeStockPicks(); renderSectorTiles(secs); renderMovers(all); renderHomeSwing();
}
function renderHomeIdx() {
  $('#home-idx').innerHTML = U.indices.map((ix) => {
    const s = S.idxSnaps[ix.id], d = S.intra[ix.id], day = d ? A.lastSession(d.candles, 1) : [];
    if (!s) return '';
    const inp = S.picks && S.picks.inputs.find((x) => x.id === ix.id), sent = inp && inp.sentiment;
    const chip = sent ? `<span class="tag ${sent.score >= 20 ? 'bull' : sent.score <= -20 ? 'bear' : 'watch'}" data-tip="Index sentiment on 5-minute candles, −100 to +100">${esc(sent.label)} ${A.signed(sent.score)}</span>`
      : ix.tickerOnly ? '<span class="tag watch" data-tip="India VIX: the volatility the option market expects over the next 30 days">Volatility</span>' : '';
    const lo = Math.min(s.low, ...day.map((x) => x[3])), hi = Math.max(s.high, ...day.map((x) => x[2]));
    const at = hi > lo ? ((s.price - lo) / (hi - lo)) * 100 : 50;
    const tag = ix.tickerOnly ? 'div' : 'button';
    return `<${tag} class="icard ${s.pct >= 0 ? 'bull' : 'bear'}"${ix.tickerOnly ? '' : ` data-idx="${esc(ix.id)}" aria-label="${esc(ix.name)}: open its sentiment"`}>
      <div class="ic-h"><span class="ic-n">${esc(ix.name)}</span>${chip}</div>
      <div class="ic-p num">${esc(F(s.price))}</div>
      <div class="ic-c num ${cls(s.pct)}">${esc(chg2(s.chg))} (${esc(P(s.pct))})</div>
      ${areaSpark(day.map((x) => x[4]), { ref: s.prevClose, up: s.pct >= 0, key: 'ix-' + ix.id, times: day.map((x) => x[0]), name: ix.name })}
      <div class="rbar" data-tip="${esc(`Day range ${F(lo)} to ${F(hi)}\nPrevious close ${F(s.prevClose)}`)}"><div class="rt"><i style="left:${at.toFixed(1)}%"></i></div><div class="rl num"><span>${esc(F(lo, lo >= 1000 ? 0 : 2))}</span><span class="note">day range</span><span>${esc(F(hi, hi >= 1000 ? 0 : 2))}</span></div></div>
    </${tag}>`;
  }).join('');
}
// Advancers against decliners, then how far stocks moved: a histogram of today's change in 1% steps.
// Buckets: below −3%, −3 to −2, ..., 0 to +1 (a stock at exactly 0% counts here), ..., +3% and above.
const BUCKETS = [[-Infinity, -3], [-3, -2], [-2, -1], [-1, 0], [0, 1], [1, 2], [2, 3], [3, Infinity]];
const bucketOf = (p) => BUCKETS.findIndex(([, b]) => p < b);
const HIST = [100, 80, 62, 46, 46, 62, 80, 100].map((k, i) => `color-mix(in srgb,var(--${i < 4 ? 'down' : 'up'}) ${k}%,var(--neutral))`);
function renderBreadth(all) {
  const up = all.filter((x) => x.pct > 0).length, dn = all.filter((x) => x.pct < 0).length, fl = all.length - up - dn;
  const cnt = BUCKETS.map(() => 0);
  for (const x of all) cnt[bucketOf(x.pct)]++;
  const mx = Math.max(1, ...cnt), word = (a, b) => (a === -Infinity ? 'down more than 3%' : b === Infinity ? 'up 3% or more' : a < 0 ? `down ${-b}% to ${-a}%` : `up ${a}% to ${b}%`);
  $('#home-breadth-n').textContent = `${all.length} stocks tracked`;
  $('#home-breadth').innerHTML = `<div class="hb-top">
      <div><span class="fig-k">Advancing</span><b class="fig-v up">${up}</b></div>
      <div><span class="fig-k">Declining</span><b class="fig-v down">${dn}</b></div>
      <div><span class="fig-k">Unchanged</span><b class="fig-v">${fl}</b></div>
      <div><span class="fig-k">A/D ratio</span><b class="fig-v">${dn ? (up / dn).toFixed(2) : '–'}</b></div></div>
    <div class="abar" role="img" aria-label="${up} advancing, ${fl} unchanged, ${dn} declining"><i style="flex:${up};background:var(--up)"></i>${fl ? `<i style="flex:${fl};background:var(--neutral)"></i>` : ''}<i style="flex:${dn};background:var(--down)"></i></div>
    <div class="hist" role="img" aria-label="Stocks by change today">${cnt.map((c, i) => `<div class="hc" data-tip="${esc(`${c} ${c === 1 ? 'stock' : 'stocks'} ${word(...BUCKETS[i])}`)}"><b class="num">${c || ''}</b><i style="height:${((c / mx) * 100).toFixed(1)}%;background:${HIST[i]}"></i></div>`).join('')}</div>
    <div class="hist-x" aria-hidden="true">${['−3%', '−2%', '−1%', '0', '+1%', '+2%', '+3%'].map((t, i) => `<span style="left:${(((i + 1) / 8) * 100).toFixed(2)}%">${t}</span>`).join('')}</div>`;
}
function renderHomePicks() {
  const el = $('#home-picks'), res = S.picks;
  if (!res) { el.innerHTML = skel(4, 'skel-row'); return; }
  const src = [...new Set(res.inputs.filter((x) => x.chain).map((x) => x.chain.source))][0];
  const tagEl = $('#home-picks-src'); tagEl.hidden = !src; if (src) srcTag('#home-picks-src', src);
  if (res.picks.length) { el.innerHTML = hpRows(res.picks, '#picks') + hpNote(R); return; }
  el.innerHTML = `<p class="hp-none">No index option to buy yet. Each index's sentiment against the ±${R.minScore} a pick needs:</p>` + hpLean(res, res.indices, '#picks');
}
const hpNote = (rules) => `<p class="note">Bars run from the stop loss to the target; the white mark is the price now. New entries ${win(rules)}.</p>`;
const hpRows = (picks, href) => picks.map((q, i) => `<a class="hp-row" href="${href}">
      <span class="rank">${i + 1}</span>
      <span class="hp-n"><b>${esc(q.symbol)} ${esc(F(q.k, q.k % 1 ? 2 : 0))} ${q.side}</b><small class="note">${esc(fExp(q.expiry))} · ${q.moneyness} · score ${q.score}</small></span>
      <span class="hp-p num">${esc(inr(q.ltp))}<small class="${cls(q.ltpChg)}">${esc(chg2(q.ltpChg))}</small></span>
      <span class="tag ${q.inWindow ? (q.dir > 0 ? 'bull' : 'bear') : 'watch'}">${q.inWindow ? `Buy ${q.dir > 0 ? 'call' : 'put'}` : 'Watch'}</span>
      ${ladder(q, false)}</a>`).join('');
// Rows of sentiment against the ±minScore a pick needs, and what each is waiting on.
const hpLean = (res, rows, href) => rows.map((r) => {
  const x = res.inputs.find((y) => y.id === r.id), rd = readiness(x, r, res.rules);
  const why = r.picks ? `${r.picks} ${sideWord(r.dir, r.picks)}` : rd.gate ? rd.gate.short : 'Outranked';
  return `<a class="hp-idx" href="${href}"><b>${esc(r.name)}</b><span class="num ${cls(r.score >= 20 ? 1 : r.score <= -20 ? -1 : 0)}">${A.signed(r.score)}</span>${sentGauge(r.score, (x.prevScores || [])[0])}<span class="note">${esc(why)}</span></a>`;
}).join('');
function renderHomeStockPicks() {
  const el = $('#home-spicks'), res = S.spicks;
  if (!res) { el.innerHTML = skel(4, 'skel-row'); $('#home-spicks-n').textContent = 'shortlisting F&O movers…'; return; }
  $('#home-spicks-n').textContent = `${res.inputs.length} of ${res.fno} F&O stocks checked`;
  if (res.picks.length) { el.innerHTML = hpRows(res.picks, '#stocks') + hpNote(res.rules); return; }
  el.innerHTML = res.indices.length ? `<p class="hp-none">No stock option to buy yet. The day's top F&O movers, with sentiment against the ±${R.minScore} a pick needs:</p>` + hpLean(res, res.indices.slice(0, 6), '#stocks')
    : `<p class="hp-none">No F&O stock has moved ${SR.minMove}% or more today yet.</p>`;
}
function renderSectorTiles(secs) {
  $('#home-sectors').innerHTML = secs.map((x) => {
    const i = S.sums.indexOf(x);
    return `<button class="stile" data-sec="${i}" style="background:${heat(x.avg * 2)}" data-tip="${esc(`${x.name}\n${x.up} up, ${x.down} down, ${x.flat} flat\nTurnover ${crore(x.turnover)}`)}">
      <span class="st-n">${esc(x.name)}</span><span class="st-v num">${esc(P(x.avg))}</span>
      <span class="st-b"><span class="abar mini"><i style="flex:${x.up}"></i><i style="flex:${x.n - x.up}"></i></span><small class="num">${x.up}/${x.n} up</small></span></button>`;
  }).join('');
}
function renderMovers(all) {
  const rows = (list, vol) => list.map((r) => {
    const c = S.market.stocks[r.sym], cl = c ? c.slice(-20).map((x) => x[4]) : [];
    return `<button class="mv" data-sym="${esc(r.sym)}"><span class="mv-n"><b>${esc(r.sym)}</b><small class="note">${esc(primary[r.sym] || '')}</small></span>
      <span class="mv-s">${sparkSVG(cl, 64, 26, cl.at(-1) >= cl[0] ? 'var(--up)' : 'var(--down)')}</span>
      <span class="mv-v num">${esc(inr(r.price))}${vol ? `<small class="note">${r.rvol.toFixed(1)}x usual vol</small>` : ''}</span>
      <span class="chg" style="background:${heat(r.pct)}">${esc(P(r.pct))}</span></button>`;
  }).join('') || '<p class="empty">None today.</p>';
  const by = [...all].sort((a, b) => b.pct - a.pct);
  $('#home-gain').innerHTML = rows(by.filter((x) => x.pct > 0).slice(0, 6));
  $('#home-lose').innerHTML = rows(by.filter((x) => x.pct < 0).reverse().slice(0, 6));
  $('#home-active').innerHTML = rows([...all].sort((a, b) => b.rvol - a.rvol).slice(0, 6), true);
}
function renderHomeSwing() {
  if (!S.swing) return;
  const seen = new Set(), list = [];
  const kinds = SW.map((s) => S.swing[s.k].map((x) => ({ x, s, kind: s.k === 'rev' ? '' : s.k === 'bo10' ? '10d ' : '50d ' }))).flat()
    .sort((a, b) => a.x.barsAgo - b.x.barsAgo || Math.abs(b.x.since) - Math.abs(a.x.since));
  for (const k of kinds) { if (seen.has(k.x.sym)) continue; seen.add(k.x.sym); list.push(k); if (list.length >= 10) break; }
  $('#home-swing').innerHTML = list.length ? list.map((k) => swingCard(k.x, k.s, k.kind)).join('') : '<p class="empty">No setups in the last five sessions.</p>';
}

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
    <div class="tbl-wrap"><table class="tbl"><thead><tr>${COLS.map((c) => `<th><button data-k="${c.k}">${c.t}</button></th>`).join('')}</tr></thead><tbody></tbody></table></div></div>`).join('');
  const root = $('#sec-cards');
  root.addEventListener('click', (e) => {
    const card = e.target.closest('.card'); if (!card) return;
    const i = +card.dataset.i, th = e.target.closest('th button'), tr = e.target.closest('tbody tr[data-sym]');
    if (th) { const k = th.dataset.k, cur = S.sort[i] || { k: 'rvol', dir: -1 }; S.sort[i] = { k, dir: cur.k === k ? -cur.dir : k === 'sym' ? 1 : -1 }; updateCard(i); }
    if (tr) openModal(tr.dataset.sym);
  });
}
// One search box filters every sector table; sectors with no match are hidden while it is in use.
function searchNote() {
  const q = S.sq, el = $('#sec-q-note');
  if (!q) { el.textContent = 'Sorted by relative volume. Tap a column to sort, a row for the chart.'; return; }
  const hits = new Set(), secs = $$('.card:not([hidden])', $('#sec-cards')).length;
  for (const s of S.sums) for (const r of s.rows) if (r.sym.includes(q)) hits.add(r.sym);
  el.textContent = hits.size ? `${hits.size} ${hits.size === 1 ? 'stock' : 'stocks'} matching “${q}”, in ${secs} ${secs === 1 ? 'sector' : 'sectors'}` : `No stock matches “${q}”`;
}
function updateCards(sorted) {
  const rank = new Map(sorted.map((s, k) => [s.name, k]));
  U.sectors.forEach((s, i) => { $(`.card[data-i="${i}"]`).style.order = s.fno ? -1 : rank.has(s.name) ? rank.get(s.name) : 99; updateCard(i); });
  if (S.sq) searchNote();
}
function updateCard(i) {
  const card = $(`.card[data-i="${i}"]`), sum = S.sums[i];
  if (!card || !sum) return;
  const av = $('.avg', card); av.textContent = P(sum.avg); av.className = 'avg num ' + cls(sum.avg);
  $('.bu', card).style.cssText = `width:${(sum.up / (sum.n || 1)) * 100}%;background:var(--up)`;
  $('.bd', card).style.cssText = `width:${(sum.down / (sum.n || 1)) * 100}%;background:var(--down);margin-left:auto`;
  $('.bcount .up', card).textContent = `${sum.up} up (${Math.round((sum.up / (sum.n || 1)) * 100)}%)`;
  $('.bcount .down', card).textContent = `${sum.down} down (${Math.round((sum.down / (sum.n || 1)) * 100)}%)`;
  const so = S.sort[i] || { k: 'rvol', dir: -1 }, q = S.sq || '';
  $$('th button', card).forEach((b) => { if (b.dataset.k === so.k) b.setAttribute('aria-sort', so.dir > 0 ? 'ascending' : 'descending'); else b.removeAttribute('aria-sort'); b.textContent = COLS.find((c) => c.k === b.dataset.k).t + (b.dataset.k === so.k ? (so.dir > 0 ? ' ↑' : ' ↓') : ''); });
  const rows = sum.rows.filter((r) => !q || r.sym.includes(q)).sort((a, b) => (so.k === 'sym' ? a.sym.localeCompare(b.sym) : a[so.k] - b[so.k]) * so.dir);
  card.hidden = !!q && !rows.length;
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
    lines: [{ values: A.ema(cl, 20), color: 'var(--s1)', label: 'EMA 20' }, { values: A.ema(cl, 50), color: 'var(--s2)', label: 'EMA 50' }],
    levels: hh(10) === hh(50) && ll(10) === ll(50) ? [{ price: hh(50), color: 'var(--up)', label: '10 and 50d high' }, { price: ll(50), color: 'var(--down)', label: '10 and 50d low' }]
      : [hh(10) !== hh(50) && { price: hh(10), color: 'var(--up-soft)', label: '10d high' }, ll(10) !== ll(50) && { price: ll(10), color: 'var(--down-soft)', label: '10d low' }, { price: hh(50), color: 'var(--up)', label: hh(10) === hh(50) ? '10 and 50d high' : '50d high' }, { price: ll(50), color: 'var(--down)', label: ll(10) === ll(50) ? '10 and 50d low' : '50d low' }].filter(Boolean),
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
  S.idxChart.set({ candles, keepView: key === S.lastIdxKey, lines: [{ values: vw, color: 'var(--s1)', label: candles.some((x) => x[5] > 0) ? 'VWAP' : 'Session avg' }, { values: A.ema(candles.map((x) => x[4]), 21), color: 'var(--s2)', label: 'EMA 21', width: 1.2 }] });
  S.lastIdxKey = key;
  const dial = $('#dial'), W = Math.max(280, Math.min(420, dial.clientWidth || 320));
  dial.innerHTML = gaugeSVG(sent.score, W, 200) + `<div class="dial-v"><b class="${cls(sent.score >= 20 ? 1 : sent.score <= -20 ? -1 : 0)}">${esc(sent.label)}</b><span class="note">Score ${A.signed(sent.score)} on a −100 to +100 scale</span></div>`;
  $('#factors').innerHTML = sent.factors.map((f) => {
    const na = f.vote === null, v = na ? 0 : f.vote, w = Math.abs(v) * 50;
    return `<li><span>${esc(f.name)}<span class="d">${esc(f.detail)}</span></span><span class="vote" aria-hidden="true"><i style="${v >= 0 ? 'left' : 'right'}:50%;width:${w}%;background:var(--${v >= 0 ? 'up' : 'down'});border-radius:${v >= 0 ? '0 4px 4px 0' : '4px 0 0 4px'}"></i></span><span class="vv ${cls(v)}">${na ? 'n/a' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2)}</span></li>`;
  }).join('');
  renderOI(opt, os, ix);
});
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
  const lakh = (x) => A.nf(0, 1).format(x / 1e5) + ' L';
  $('#oi').innerHTML = `<div class="oi-h"><span>Put OI, support</span><span style="text-align:center">Strike</span><span>Call OI, resistance</span></div>` + rows.map((r) => {
    const tip = `Strike ${r.k}\nPut OI ${lakh(r.peOI)} (${r.peChg >= 0 ? '+' : '−'}${lakh(Math.abs(r.peChg || 0))})\nCall OI ${lakh(r.ceOI)} (${r.ceChg >= 0 ? '+' : '−'}${lakh(Math.abs(r.ceChg || 0))})`;
    return `<div class="oi-r ${r.k === st[ai].k ? 'atm' : ''} ${os && r.k === os.maxPain ? 'mp' : ''}" data-tip="${esc(tip)}"><div class="oi-l"><i style="width:${((r.peOI || 0) / mx) * 100}%"></i></div><span class="k">${esc(F(r.k, 0))}</span><div class="oi-c"><i style="width:${((r.ceOI || 0) / mx) * 100}%"></i></div></div>`;
  }).join('');
  $('#oi-stats').innerHTML = !os ? '' : [
    ['Put-call ratio', os.pcr.toFixed(2)], ['Max pain', F(os.maxPain, 0)], ['Total put OI', lakh(os.totalPE)], ['Total call OI', lakh(os.totalCE)],
    ['Support (put OI)', os.support.map((k) => F(k, 0)).join(', ')], ['Resistance (call OI)', os.resistance.map((k) => F(k, 0)).join(', ')],
  ].map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') + `<p>${esc(ix.name)} at ${esc(F(opt.underlying))}. Blue strike is at the money; outlined strike is max pain. OI in lakhs for the nearest expiry.</p>`;
}

// ---------------- intraday index candles ----------------
// 5-minute candles of an index, shared by the tape, the dashboard and Index picks: one request per index every few seconds.
const intraMemo = {};
function intraday(id) {
  const m = intraMemo[id];
  if (m && Date.now() - m.at < 3000) return m.p;
  const p = getIndexCandles(id, '5m').then((r) => { S.intra[id] = r; return r; });
  intraMemo[id] = { at: Date.now(), p };
  p.catch(() => { delete intraMemo[id]; });
  return p;
}
const refreshIntra = once('intra', async () => {
  await Promise.allSettled(U.indices.map((ix) => intraday(ix.id)));
  if (S.market) renderTape();
});

// ---------------- top picks ----------------
// For each index: 5-minute candles and the nearest expiry's chain give the sentiment (as on the Index sentiment
// screen); the chain of the expiry to trade (the next one on an expiry day) gives the strikes to rank.
// One input for optionPicks: completed 5-minute candles, the sentiment (with the breadth of `breadthName` and the
// put-call ratio of the nearest chain), the scores of the bars before, and the chain of the expiry to trade.
const usable = (o) => !!(o && !o.unavailable && o.strikes && o.strikes.length);
async function pickInput(id, name, breadthName) {
  const [cd, near] = await Promise.all([intraday(id), getOptions(id)]);
  const os = usable(near) ? A.optionsSummary(near) : null;
  const sec = S.sums.find((s) => s.name === breadthName);
  // Completed bars only, as in the backtest: while the session runs, the last 5-minute bar is still forming.
  const c = sessionOn() && cd.candles.length ? cd.candles.slice(0, -1) : cd.candles;
  const opts = { breadth: sec ? { up: sec.up, down: sec.down } : null, options: os };
  const sentiment = A.sentiment(c, opts);
  const prevScores = Array.from({ length: R.confirm - 1 }, (_, j) => A.sentiment(c.slice(0, -(j + 1)), opts).score);
  const asOf = c.length ? c[c.length - 1][0] + 300000 : Date.now();
  let chain = usable(near) ? near : null;
  const exp = chain && A.tradeExpiry(chain.expiries && chain.expiries.length ? chain.expiries : [chain.expiry], Date.now(), R.rollDays);
  if (exp && exp !== chain.expiry) { const next = await getOptions(id, exp); if (usable(next)) chain = next; }
  return { id, name, candles: c, source: cd.source, sentiment, prevScores, asOf, os, chain, reason: chain ? '' : (near && near.reason) || 'Option chain unavailable.' };
}
// When each index or stock first qualified in its direction: the backtest takes a pick as it appears, not one that
// has been showing for an hour.
function trackSince(store, rows) {
  const now = Date.now(), live = new Set();
  for (const r of rows) if (r.dir) { const k = `${r.id}:${r.dir > 0 ? 'CE' : 'PE'}`; live.add(k); store[k] ||= now; }
  for (const k of Object.keys(store)) if (!live.has(k)) delete store[k];
}
const refreshPicks = once('picks', async () => {
  await marketReady();
  const inputs = await Promise.all(U.indices.filter((x) => !x.tickerOnly).map((ix) => pickInput(ix.id, ix.name, ix.breadth)));
  S.picks = { at: Date.now(), inputs, rules: R, ...A.optionPicks(inputs) };
  trackSince(S.pickSince, S.picks.indices);
  if (S.view === 'picks') renderPicks();
  if (S.view === 'star') star.update();
  if (S.view === 'home') renderHome();
});
// Stock picks: rank every F&O stock on today's bar, then give the strongest (and any pinned) the full check.
const SR = A.STOCK_RULES, SRULES = A.STOCK_PICK_RULES; // stocks: the index rules with an 11:00 entry cut-off
const refreshStockPicks = once('spicks', async () => {
  await marketReady();
  if (!S.market) return;
  const fno = fnoList(), sectorAvg = Object.fromEntries(S.sums.map((x) => [x.name, x.avg]));
  const short = A.stockShortlist(S.market.stocks, S.snaps, { fno: [...fno], sectorOf: primary, sectorAvg, n: SR.shortlist });
  const pins = S.pinned.filter((x) => fno.has(x) && !short.some((y) => y.sym === x));
  const inputs = await Promise.all([...short.map((x) => x.sym), ...pins].map((sym) => pickInput(sym, sym, primary[sym])));
  S.spicks = { at: Date.now(), short, pins, fno: fno.size, inputs, rules: SRULES, ...A.optionPicks(inputs, { max: SR.max, perIndex: SR.perStock, rules: SRULES }) };
  trackSince(S.stockSince, S.spicks.indices);
  if (S.view === 'stocks') renderStockPicks();
  if (S.view === 'star') star.update();
  if (S.view === 'home') renderHome();
});
const rerunStockPicks = () => { if (S.busy.spicks) setTimeout(rerunStockPicks, 400); else refreshStockPicks(); };
const R = A.PICK_RULES;
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const win = (rules = R) => `${hhmm(rules.entryFrom)}–${hhmm(rules.entryTo)} IST`;
// Is a session running now (live), or in the simulation?
const sessionOn = () => (state.live && S.market && S.market.source !== 'demo' ? A.marketStatus().open : !state.live && simMinute() < 375);
const rr = (q) => (q.ltp > q.sl ? ((q.target - q.ltp) / (q.ltp - q.sl)).toFixed(1) + ' : 1' : '–');
function daysLeft(iso) {
  const d = Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(A.istDateKey(Date.now()) + 'T00:00:00Z')) / 86400000);
  return d <= 0 ? 'expires today' : d === 1 ? '1 day left' : `${d} days left`;
}
// What an index needs before it gets picks, in the order optionPicks checks it. Agreement is judged against the
// way the score leans, so a near miss shows which vote is holding it back.
const AGREE = { ribbon: ['Trend ribbon agrees', 'Ribbon disagrees'], breadth: ['Member breadth agrees', 'Breadth disagrees'] };
const isIndex = (id) => U.indices.some((ix) => ix.id === id);
function readiness(x, r, rules = R) {
  const m = rules.minScore, sc = r.score, lean = Math.sign(sc), dir = sc >= m ? 1 : sc <= -m ? -1 : 0;
  const votes = x.sentiment && x.sentiment.factors ? Object.fromEntries(x.sentiment.factors.map((f) => [f.key, f.vote])) : {};
  const prev = (x.prevScores || [])[0], bars = (x.candles || []).length;
  const at = A.istParts(x.asOf || Date.now()).min, inWin = at >= rules.entryFrom && at <= rules.entryTo;
  const vote = (v) => (v == null ? 'n/a' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2));
  const checks = [
    { label: 'Option chain loaded', state: x.chain ? 'ok' : 'no', short: 'No option chain' },
    { label: 'At least 30 five-minute bars', state: bars >= 30 ? 'ok' : 'no', detail: String(bars), short: 'Too few bars yet' },
    { label: `Sentiment beyond ±${m}`, state: dir ? 'ok' : 'no', detail: A.signed(sc), short: `Inside ±${m}` },
    { label: `Held for ${rules.confirm} bars in a row`, state: !dir ? 'na' : rules.confirm < 2 || (Number.isFinite(prev) && prev * dir >= m) ? 'ok' : 'no', detail: Number.isFinite(prev) ? `before ${A.signed(prev)}` : '', short: 'Not held long enough' },
    ...rules.agree.map((k) => {
      const ok = lean && votes[k] != null && votes[k] * lean > 0;
      // VWAP needs volume; index candles without it use the session's average price instead
      const avg = (x.candles || []).some((b) => b[5] > 0) ? 'VWAP' : 'session average';
      const txt = k === 'vwap' ? [lean < 0 ? `Below ${avg}` : `Above ${avg}`, `Wrong side of ${avg}`]
        : k === 'breadth' && !isIndex(x.id) ? ['Sector breadth agrees', 'Sector disagrees'] : AGREE[k] || [k, k + ' disagrees'];
      return { label: txt[0], state: !lean ? 'na' : ok ? 'ok' : 'no', detail: vote(votes[k]), short: txt[1] };
    }),
  ];
  const gate = checks.find((c) => c.state !== 'ok');
  checks.push({ label: `Entry hours ${hhmm(rules.entryFrom)}–${hhmm(rules.entryTo)}`, state: inWin ? 'ok' : 'no', detail: hhmm(at), short: 'Outside entry hours', window: true });
  return { checks, gate, inWin };
}
// Sentiment from −100 to +100 with the pick zones beyond ±minScore shaded; the faint mark is the bar before.
function sentGauge(score, prev) {
  const pos = (v) => ((Math.max(-100, Math.min(100, v)) + 100) / 2).toFixed(1), z = (100 - R.minScore) / 2;
  return `<div class="sgauge" data-tip="${esc(`Sentiment ${A.signed(score)}${Number.isFinite(prev) ? `, the bar before ${A.signed(prev)}` : ''}\nPicks need it beyond ±${R.minScore} (the shaded ends)`)}"><i class="zb" style="width:${z}%"></i><i class="zu" style="width:${z}%"></i><i class="c"></i>${Number.isFinite(prev) ? `<i class="m pm" style="left:${pos(prev)}%"></i>` : ''}<i class="m" style="left:${pos(score)}%"></i></div>`;
}
// The option's trade on one line: stop loss, the price now, the profit-lock step and the target.
function ladder(q, labels = true) {
  const span = q.target - q.sl || 1, pos = (v) => Math.max(0, Math.min(100, ((v - q.sl) / span) * 100));
  const now = pos(q.ltp), lk = q.lock && q.lock.at > q.ltp && q.lock.at < q.target ? pos(q.lock.at) : null;
  const track = `<div class="lad-t"><i class="r" style="width:${now.toFixed(1)}%"></i><i class="g"></i>${lk != null ? `<i class="lk" style="left:${lk.toFixed(1)}%" data-tip="${esc(`Profit lock: once the option reaches ${inr(q.lock.at)}, move the stop up to ${inr(q.lock.sl)}`)}"></i>` : ''}<i class="mk" style="left:${now.toFixed(1)}%"></i></div>`;
  if (!labels) return `<div class="lad slim" aria-hidden="true">${track}</div>`;
  return `<div class="lad" role="img" aria-label="${esc(`Stop loss ${inr(q.sl)}, now ${inr(q.ltp)}, target ${inr(q.target)}`)}">
    <div class="lad-n"><span style="left:${Math.max(16, Math.min(84, now)).toFixed(1)}%">Now <b class="num">${esc(inr(q.ltp))}</b></span></div>${track}
    <div class="lad-e"><span><span class="note">Stop loss</span> <b class="num down">${esc(inr(q.sl))}</b></span><span><span class="note">Target</span> <b class="num up">${esc(inr(q.target))}</b></span></div></div>`;
}
const PARTS = [['trendFit', 'Trend', 'Trend strength', 35], ['shiftFit', 'OI', 'OI shift near the money', 15], ['flow', 'Flow', "The option's own build-up", 15], ['liq', 'Liq', 'Liquidity', 10], ['deltaFit', 'Δ', 'Delta near 0.5', 10], ['roomFit', 'Room', 'Room to the next OI wall', 10], ['ivFit', 'IV', 'IV against the at-the-money strike', 5]];
// Each segment is as wide as the part's weight and filled by how much of it the option earned.
function scoreBar(q) {
  const parts = PARTS.map(([k, short, name, w]) => ({ short, name, w, f: Math.max(0, Math.min(1, (q.parts && q.parts[k]) || 0)) }));
  return `<div class="sb" role="img" aria-label="${esc(parts.map((p) => `${p.name} ${Math.round(p.f * p.w)} of ${p.w}`).join(', '))}">${parts.map((p) => `<span style="flex:${p.w}" data-tip="${esc(`${p.name}: ${Math.round(p.f * p.w)} of ${p.w}`)}"><i style="width:${(p.f * 100).toFixed(0)}%"></i></span>`).join('')}</div>
    <p class="sb-l">${parts.map((p) => `<span>${p.short} <b>${Math.round(p.f * p.w)}</b>/${p.w}</span>`).join(' · ')}</p>`;
}
const sideWord = (dir, n) => (dir > 0 ? (n > 1 ? 'calls' : 'call') : (n > 1 ? 'puts' : 'put'));

// Pick cards, shared by Index picks, Stock picks and Star pick. since: when each index or stock first qualified that
// way. extra(q): more on the card, above its score (Star pick: the star score and its checks).
function pickCards(picks, since, extra = () => '') {
  return picks.map((q, i) => {
    const call = q.dir > 0, name = chainName(q.id), prev = q.ltpChg != null ? q.ltp - q.ltpChg : NaN, lk = q.lock, t0 = !simulated() && since[`${q.id}:${q.side}`];
    const lv = (x) => F(x, q.spot >= 1000 ? 0 : 2); // index levels in points, stock prices to the paisa
    return `<article class="pk ${call ? 'bull' : 'bear'}">
      <div class="pk-h"><span class="rank" aria-label="Rank ${i + 1}">${i + 1}</span><div><div class="pk-s">${esc(q.symbol)} ${esc(F(q.k, q.k % 1 ? 2 : 0))} ${q.side}</div><div class="note">${esc(fExp(q.expiry))}, ${esc(daysLeft(q.expiry))} · ${q.moneyness}${t0 ? ` · since ${esc(fT.format(t0))}` : ''}</div></div><span class="tag ${q.inWindow ? (call ? 'bull' : 'bear') : 'watch'}">${q.inWindow ? `Buy ${call ? 'call' : 'put'}` : 'Watch'}</span></div>
      <div class="pk-px"><span class="fig-v">${esc(inr(q.ltp))}</span><span class="num ${cls(q.ltpChg)}">${esc(chg2(q.ltpChg))}${prev > 0 ? ` (${esc(P((q.ltpChg / prev) * 100))})` : ''}</span><span class="rr" data-tip="Reward to risk: the gain at the target against the loss at the stop">R:R <b>${esc(rr(q))}</b></span></div>
      ${ladder(q)}
      <p class="note">Also exit if ${esc(name)} ${call ? 'falls below' : 'rises above'} ${esc(lv(q.idxStop))}. Its target is ${esc(lv(q.idxTarget))}; now ${esc(lv(q.spot))}.${lk ? ` Once it reaches ${esc(lv(lk.idx))} (option about ${esc(inr(lk.at))}), move the stop up to ${esc(inr(lk.sl))} (${esc(name)} ${esc(lv(lk.idxStop))}).` : ''} Close by ${esc(hhmm(R.exitAt))} if neither is hit.${q.lot ? ` One lot of ${esc(q.lot.toLocaleString('en-IN'))} costs about ₹${esc(Math.round(q.ltp * q.lot).toLocaleString('en-IN'))}.` : ''}</p>
      ${extra(q)}<div class="pk-sc"><div class="pk-sch"><span>Score <b>${q.score}</b> / 100</span><span class="note">delta ${q.delta.toFixed(2)}${q.iv ? ` · IV ${q.iv.toFixed(1)}%` : ''}</span></div>${scoreBar(q)}</div>
      <ul class="pk-why">${q.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      <button class="btn" data-chain="${esc(q.id)}" data-exp="${esc(q.expiry)}">Open option chain</button>
    </article>`;
  }).join('');
}
const offHours = (picks, rules = R) => (picks.length && !picks.some((q) => q.inWindow) ? `<p class="pk-off">New entries only between ${hhmm(rules.entryFrom)} and ${hhmm(rules.entryTo)} IST. Outside those hours these picks are to watch, not to buy: ${rules === SRULES ? `in the stock backtest, picks taken after ${hhmm(rules.entryTo)} lost money` : 'in the backtest, early and late entries won less often'}.</p>` : '');
const emptyPicks = (title, text, rules = R) => `<div class="pk-empty"><div class="radar" aria-hidden="true"><i></i></div><div><h3>${esc(title)}</h3><p>${esc(text)}</p><p class="note">Next check in <span data-next-in class="num">${Math.max(0, Math.ceil(((S.nextAt || Date.now()) - Date.now()) / 1000))}s</span> · new entries ${esc(win(rules))}</p></div></div>`;
// One card per index or stock: price, sentiment against the ±minScore it needs, and every check it must pass.
// extra(r): more lines under the header (stocks: their sector and why they were shortlisted).
function readyCards(rows, inputs, picks, extra = () => '', rules = R) {
  return rows.map((r) => {
    const x = inputs.find((y) => y.id === r.id), sn = S.idxSnaps[r.id] || S.snaps[r.id], rd = readiness(x, r, rules);
    const go = r.picks > 0, side = r.dir > 0 ? 'bull' : 'bear';
    const watch = go && !picks.some((q) => q.id === r.id && q.inWindow);
    const out = go ? `${r.picks} ${sideWord(r.dir, r.picks)} in the list${watch ? `, to watch (outside ${win(rules)})` : ''}` : isIndex(r.id) ? r.why : r.why.replace('member breadth', 'sector breadth');
    return `<article class="rd${go ? ' go ' + side : ''}">
      <div class="rd-h">${isIndex(r.id) ? `<b>${esc(r.name)}</b>` : `<button class="rd-sym" data-sym="${esc(r.id)}" title="Daily chart">${esc(r.name)}</button>`}<span class="num">${sn ? esc(F(sn.price)) : '–'}</span><span class="num ${sn ? cls(sn.pct) : ''}">${sn ? esc(P(sn.pct)) : ''}</span></div>${extra(r)}
      <div class="rd-s"><span class="${cls(r.score >= 20 ? 1 : r.score <= -20 ? -1 : 0)}">${esc(r.label)} <b class="num">${A.signed(r.score)}</b></span>${sentGauge(r.score, (x.prevScores || [])[0])}</div>
      <ul class="ck">${rd.checks.map((c) => `<li class="${c.state}"><span>${esc(c.label)}</span>${c.detail ? `<span class="d num">${esc(c.detail)}</span>` : ''}</li>`).join('')}</ul>
      <p class="rd-out ${go ? (r.dir > 0 ? 'up' : 'down') : ''}">${esc(out)}</p>
      <div class="note">PCR ${x.os && Number.isFinite(x.os.pcr) ? x.os.pcr.toFixed(2) : '–'} · expiry ${x.chain ? esc(fExp(x.chain.expiry)) : '–'}${x.chain && x.chain.lot ? ` · lot ${esc(x.chain.lot.toLocaleString('en-IN'))}` : ''}</div>
    </article>`;
  }).join('');
}
const pickFig = (res, picks) => {
  const srcs = [...new Set(res.inputs.filter((x) => x.chain).map((x) => srcName(x.chain.source)))];
  return [fig('Strikes scored', String(res.candidates), `${picks.length} picked`), fig('Option data', srcs.join(', ') || '–', `checked ${fTS.format(res.at)} IST`)].join('');
};

// ---- Index picks: one index (Nifty 50 unless you choose another) or all four ----
const PK_IDX = [['NIFTY', 'Nifty 50'], ['BANKNIFTY', 'Bank Nifty'], ['FINNIFTY', 'Fin Nifty'], ['SENSEX', 'Sensex'], ['all', 'All indices']];
function indexView() {
  const res = S.picks, sel = S.pkIdx;
  if (sel === 'all' || !res.inputs.some((x) => x.id === sel)) return { ...res, sel: 'all' };
  const inputs = res.inputs.filter((x) => x.id === sel); // one index: its best strikes, up to four
  return { ...res, inputs, ...A.optionPicks(inputs, { perIndex: 4 }), sel };
}
function renderPicks() {
  if (!S.picks) return;
  const res = indexView(), { picks, indices, inputs } = res;
  const one = res.sel !== 'all' ? (PK_IDX.find((x) => x[0] === res.sel) || [])[1] : '';
  const noun = one ? `${one} option` : 'index option';
  const bull = indices.filter((r) => r.score >= R.minScore).length, bear = indices.filter((r) => r.score <= -R.minScore).length;
  const buy = picks.filter((q) => q.inWindow).length, n = picks.length;
  $('#pk-title').textContent = buy ? `Top ${buy === 1 ? noun : `${buy} ${noun}s`} to buy now` : n ? `${n === 1 ? `One ${noun}` : `${n} ${noun}s`} to watch` : `No ${noun} to buy right now`;
  const vix = S.idxSnaps.VIX, r0 = indices[0];
  $('#pk-figs').innerHTML = [
    one && r0 ? fig(`${one} sentiment`, `${r0.label} ${A.signed(r0.score)}`, `picks need beyond ±${R.minScore}`, cls(r0.score >= R.minScore ? 1 : r0.score <= -R.minScore ? -1 : 0))
      : fig('Index bias', bull && bear ? (bull > bear ? 'Mostly bullish' : bear > bull ? 'Mostly bearish' : 'Mixed') : bull ? 'Bullish' : bear ? 'Bearish' : 'Neutral', `${bull} up, ${bear} down, ${indices.length - bull - bear} neutral`, cls(bull - bear)),
    vix ? fig('India VIX', F(vix.price), P(vix.pct), cls(vix.pct)) : '',
    pickFig(res, picks),
  ].join('');
  const none = inputs.every((x) => !x.chain) ? `No option chain loaded. ${inputs[0] ? inputs[0].reason : ''}`
    : indices.every((r) => / is inside ±/.test(r.why)) ? `${one ? `${one} has` : 'No index has'} ${one ? 'no' : 'a'} clear direction, so there is nothing to buy. Picks appear when sentiment holds beyond +${R.minScore} or −${R.minScore} with trend, VWAP and breadth agreeing.`
      : `${one || 'No index'} ${one ? 'does not pass' : 'passes'} every check yet. The read below shows which check ${one ? 'it is' : 'each one is'} waiting on.`;
  $('#pk-list').innerHTML = picks.length ? offHours(picks) + pickCards(picks, S.pickSince) : emptyPicks(one ? `Watching ${one}` : `Watching ${indices.length} indices`, none);
  $('#pk-idx').innerHTML = readyCards(indices, inputs, picks);
  $('#pk-idx-h').textContent = one ? `${one} read` : 'Index read';
}

// ---- Stock picks ----
function renderPins() {
  $('#sp-pins').innerHTML = S.pinned.length ? S.pinned.map((x) => `<span class="chip">${esc(x)}<button data-unpin="${esc(x)}" aria-label="Unpin ${esc(x)}">×</button></span>`).join('') : '<span class="note">None pinned. Pinned stocks are checked every minute even when they are not among today’s top movers.</span>';
}
// How the rules did on stocks: the summary `node backtest.js --stocks --save` writes to public/backtest-stocks.json.
let stockBt = null;
function showStockBacktest() {
  stockBt ||= fetch('backtest-stocks.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  stockBt.then((b) => {
    const el = $('#sp-bt');
    if (!b || !b.all || !b.all.trades || !Array.isArray(b.halves)) { el.hidden = true; return; }
    if (el.dataset.at === String(b.at)) return;
    el.dataset.at = String(b.at); el.hidden = false;
    const pc = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(1) + '%' : '–');
    const day = (k) => fD.format(Date.parse(k + 'T12:00:00+05:30')), a = b.all, net = a.perTrade;
    $('#sp-bt-n').textContent = `${day(b.from)} to ${fExp(b.to)}, ${b.sessions} sessions, modelled premiums`;
    $('#sp-bt-figs').innerHTML = [
      fig('Trades', String(a.trades), `${b.stocks} F&O stocks`),
      fig('Won after costs', a.netWinRate.toFixed(1) + '%', `${a.netWins} of ${a.trades}`),
      fig('Net per trade', pc(net), 'of the premium paid', cls(Math.abs(net) < 0.05 ? 0 : net)),
      fig('Profit factor', a.profitFactor == null ? '–' : a.profitFactor.toFixed(2), 'gross wins ÷ gross losses'),
    ].join('');
    const verdict = Math.abs(net) < 0.5 ? `about broke even after costs (${pc(net)} of the premium a trade)` : net > 0 ? `made ${pc(net)} of the premium a trade after costs` : `lost ${pc(-net).slice(1)} of the premium a trade after costs`;
    const rule = (b.cutoffs || []).find((x) => x.rule), other = (b.cutoffs || []).find((x) => !x.rule), h = b.halves.filter((x) => x.trades);
    const cutoff = rule && other ? ` New entries stop at ${rule.label} IST; allowing them until ${other.label} ${other.perTrade < 0 ? 'lost' : 'made'} ${pc(Math.abs(other.perTrade)).slice(1)} a trade.` : '';
    const halves = h.length === 2 ? ` In the two halves of the period: ${pc(h[0].perTrade)} and ${pc(h[1].perTrade)} a trade.` : '';
    $('#sp-bt-say').textContent = `Taking every new stock pick ${verdict}: ${a.netWinRate.toFixed(0)}% of ${a.trades} trades won.${cutoff}${halves}`;
    const groups = [['By side', [['Calls', b.calls], ['Puts', b.puts]]], ['By half of the period', h.map((x) => [x.label, x])],
      ...(rule && other ? [['Last new entry, IST', [[`${rule.label}, the rule`, rule], [other.label, other]]]] : [])];
    const mx = Math.max(0.1, ...groups.flatMap(([, l]) => l.map(([, x]) => Math.abs(x.perTrade || 0))));
    $('#sp-bt-rows').innerHTML = groups.map(([h, list]) => `<div class="jg-h">${esc(h)}</div>` + list.map(([k, x]) => `<div class="jg" data-tip="${esc(`${k}\n${x.trades} trades, ${x.netWins} won after costs\nNet ${pc(x.perTrade)} of the premium a trade\nProfit factor ${x.profitFactor == null ? '–' : x.profitFactor.toFixed(2)}\nExits: ${x.target} at target, ${x.lock} at the locked stop, ${x.stop} at the stop, ${x.time} at 15:15`)}">
      <span class="jg-k">${esc(k)}</span><span class="jg-bar"><i class="${x.perTrade >= 0 ? 'pos' : 'neg'}" style="width:${((Math.abs(x.perTrade) / mx) * 50).toFixed(1)}%"></i></span>
      <b class="num ${cls(x.perTrade)}">${pc(x.perTrade)}</b><span class="note">${x.trades} · ${Math.round(x.netWinRate)}% won</span></div>`).join('')).join('');
    $('#sp-bt-how').textContent = `Every F&O stock replayed at each 5-minute close with this screen's own shortlist, sentiment and pick rules, taking each new pick. Past option prices are not freely available, so premiums are modelled: the at-the-money strike, priced at India VIX times each stock's 20-day volatility against Nifty's (median IV ${b.ivMedian}%), with ${(b.cost * 100).toFixed(1)}% costs and slippage each side. ${rule ? `The ${rule.label} cut-off was chosen on these same weeks, so treat the result as optimistic; ` : ''}a few weeks is a small sample. Rerun with: node backtest.js --stocks --save`;
  });
}
function renderStockPicks() {
  const res = S.spicks; if (!res) return;
  const { picks, indices, inputs, short, pins } = res;
  const buy = picks.filter((q) => q.inWindow).length, n = picks.length;
  $('#sp-title').textContent = buy ? `Top ${buy === 1 ? 'stock option' : buy + ' stock options'} to buy now` : n ? `${n === 1 ? 'One stock option' : n + ' stock options'} to watch` : 'No stock option to buy right now';
  const up = short.filter((x) => x.dir > 0).length, dn = short.length - up;
  $('#sp-figs').innerHTML = [
    fig('Stocks checked', String(inputs.length), `top ${short.length} movers of ${res.fno} F&O${pins.length ? `, ${pins.length} pinned` : ''}`),
    fig('Movers', `${up} up · ${dn} down`, `moving ${SR.minMove}% or more`, cls(up - dn)),
    pickFig(res, picks),
  ].join('');
  const none = !inputs.length ? `No F&O stock has moved ${SR.minMove}% or more today yet.`
    : inputs.every((x) => !x.chain) ? `No stock option chain loaded. ${inputs[0].reason}`
      : 'None of the shortlisted stocks passes every check yet. The cards below show which check each one is waiting on.';
  $('#sp-cards').innerHTML = picks.length ? offHours(picks, res.rules) + pickCards(picks, S.stockSince) : emptyPicks(`Watching ${inputs.length} F&O stocks`, none, res.rules);
  const sh = Object.fromEntries(short.map((x) => [x.sym, x]));
  // Shortlisted first in rank order, then pinned; within that, stocks with picks first.
  const order = indices.map((r, i) => ({ r, i })).sort((a, b) => (b.r.picks > 0) - (a.r.picks > 0) || a.i - b.i).map((o) => o.r);
  $('#sp-read').innerHTML = order.length ? readyCards(order, inputs, picks, (r) => {
    const x = sh[r.id];
    return `<div class="rd-m note">${esc(primary[r.id] || '')}${x ? ` · move score <b class="num">${x.score}</b>: ${esc([x.rangePos >= 0.7 ? 'near the day high' : x.rangePos <= 0.3 ? 'near the day low' : 'mid-range', `${x.rvol.toFixed(1)}x volume`, x.trend ? `${x.dir > 0 ? 'above' : 'below'} 20-day EMA` : `${x.dir > 0 ? 'below' : 'above'} 20-day EMA`].join(', '))}` : ' · <span class="chip mini">Pinned</span>'}</div>`;
  }, res.rules) : '<p class="empty">Nothing to check yet.</p>';
  renderPins();
}

// ---------------- order flow ----------------
const M5 = 300000;
const refreshFlow = once('flow', async () => {
  await marketReady();
  S.flowRaw = await getFlow(!S.market || S.market.source === 'demo');
  buildFlow();
  if (S.view === 'flow') renderFlow();
  if (S.view === 'star') star.update();
  if (S.view === 'books') books.update();
  // While the server is still fetching candles for every stock, check back sooner than the usual minute.
  if (S.flowRaw.source !== 'demo' && S.flowRaw.covered < S.flowRaw.total) setTimeout(() => { if (S.view === 'flow') refreshFlow(); }, 5000);
});
// Read every stock: price and change from the live snapshot when it is for the same session as the candles.
function buildFlow() {
  const raw = S.flowRaw; if (!raw) return;
  const reads = [];
  for (const [sym, x] of Object.entries(raw.stocks || {})) {
    const c = x.c || [], day = A.lastSession(c);
    if (!day.length) continue;
    const dk = A.istDateKey(day[0][0]), sn = S.snaps[sym], same = sn && A.istDateKey(sn.t) === dk;
    const before = c.filter((b) => A.istDateKey(b[0]) < dk);
    const ref = same ? sn.prevClose : before.length ? before[before.length - 1][4] : day[0][1];
    const price = same ? sn.price : day[day.length - 1][4], pct = (price / ref - 1) * 100;
    const r = A.flowRead({ sym, candles: c, price, pct, rvol: sn ? sn.rvol : 0, oi: x.oi, prevOi: x.prevOi, tbq: x.tbq, tsq: x.tsq, atp: x.atp });
    Object.assign(r, { ref, day, sector: primary[sym] || '', raw: x });
    reads.push(r);
  }
  const dk = reads.length ? A.istDateKey(reads[0].day[0][0]) : '';
  S.flow = { at: Date.now(), src: raw.source, feed: raw.feed, total: raw.total, covered: raw.covered, reads, map: new Map(reads.map((r) => [r.sym, r])), dk };
}
const flowRows = () => (S.flow ? S.flow.reads.filter((r) => !S.flSec || (sectorOf[r.sym] || []).includes(S.flSec)) : []);
const obRank = (r) => (!r.ob ? 99 : r.ob.status === 'in' ? 0 : r.ob.status === 'near' ? 1 + r.ob.dist : 5 + r.ob.dist);
const FL_SORT = {
  move: (a, b) => Math.abs(b.pct) - Math.abs(a.pct),
  score: (a, b) => b.score - a.score || Math.abs(b.pct) - Math.abs(a.pct),
  block: (a, b) => obRank(a) - obRank(b) || b.score - a.score,
};
const SIG = [['vwap', 'VWAP'], ['poc', 'Busiest price'], ['buy', 'Share bought'], ['oi', 'Futures OI'], ['book', 'Bids vs offers']];
function sigState(r, k) { const g = r.sig[k]; return !g ? 'na' : !r.dir || !g.vote ? 'mid' : g.vote === r.dir ? 'ok' : 'no'; }
function pickFlow(sym, scroll) {
  S.flSym = sym; S.fan.sel = sym; S.fan.draw();
  $$('#fl-bull .ft, #fl-bear .ft, #fl-board [data-fl]').forEach((t) => t.classList.toggle('on', t.dataset.fl === sym));
  renderInspector();
  if (scroll) { const el = $('#fl-insp'), r = el.getBoundingClientRect(); if (r.top < 60 || r.top > innerHeight * 0.6) el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
}

function renderFlow() {
  const f = S.flow;
  if (!f) return;
  const all = flowRows(), up = all.filter((r) => r.dir > 0), dn = all.filter((r) => r.dir < 0);
  const today = f.dk === A.istDateKey(Date.now()) || simulated(), where = S.flSec ? ` in ${S.flSec}` : '';
  $('#fl-title').textContent = !f.covered ? 'Loading order flow…'
    : `${up.length > dn.length * 1.3 ? 'Buyers lead' : dn.length > up.length * 1.3 ? 'Sellers lead' : 'Evenly split'}: ${up.length} F&O stocks up, ${dn.length} down${where}`;
  const n = { long: 0, short: 0, cover: 0, unwind: 0 }, hasOi = all.some((r) => r.sig.oi);
  for (const r of all) if (r.buildup) n[r.buildup.key]++;
  const inZ = all.filter((r) => r.ob && r.ob.status === 'in').length, near = all.filter((r) => r.ob && r.ob.status === 'near').length;
  $('#fl-figs').innerHTML = [
    fig('Up : down', `${up.length} : ${dn.length}`, `${all.length} F&O stocks${where}`, cls(up.length - dn.length)),
    fig('Futures build-up', hasOi ? `${n.long} long · ${n.short} short` : '–', hasOi ? `${n.cover} covering · ${n.unwind} unwinding` : f.src === 'yahoo' ? 'needs Upstox' : 'loading OI'),
    fig('Order blocks', `${inZ} inside one`, `${near} within ${A.OB_RULES.near}%`),
    fig('Data', srcName(f.src) + (f.feed === 'stream' ? ', ticks' : ''), f.covered < f.total ? `loading ${f.covered} of ${f.total}` : `${f.total} stocks · ${fTS.format(f.at)} IST`),
  ].join('');
  // sector filter: the select lists every industry sector with F&O members
  const secs = new Map();
  for (const r of S.flow.reads) { if (!r.sector) continue; const x = secs.get(r.sector) || { n: 0, up: 0, dn: 0, sum: 0 }; x.n++; x.sum += r.pct; if (r.dir > 0) x.up++; if (r.dir < 0) x.dn++; secs.set(r.sector, x); }
  const secRows = [...secs.entries()].map(([name, x]) => ({ name, ...x, avg: x.sum / x.n })).sort((a, b) => b.avg - a.avg);
  const sel = $('#fl-sec'), opts = ['', ...secRows.map((x) => x.name).sort()];
  if (sel.dataset.opts !== opts.join('|')) { sel.innerHTML = opts.map((o) => `<option value="${esc(o)}">${o ? esc(o) : 'All sectors'}</option>`).join(''); sel.dataset.opts = opts.join('|'); }
  sel.value = S.flSec;
  $('#fl-secs').innerHTML = secRows.map((x) => `<button class="fs${x.name === S.flSec ? ' on' : ''}" data-flsec="${esc(x.name)}" aria-pressed="${x.name === S.flSec}">
      <span class="fs-n">${esc(x.name)}</span><span class="abar mini" aria-hidden="true"><i style="flex:${x.up}"></i><i style="flex:${x.n - x.up - x.dn}" class="fl"></i><i style="flex:${x.dn}"></i></span>
      <span class="num ${cls(x.avg)}">${esc(P(x.avg))}</span></button>`).join('');
  // fan
  const side = S.flSide, fanRows = all.filter((r) => side === 'all' || (side === 'bull' ? r.dir > 0 : r.dir < 0));
  const x0 = all.length ? all[0].day[0][0] : Date.now(), live = !simulated();
  const series = fanRows.map((r) => {
    const d = r.day, pts = [[d[0][0], (d[0][1] / r.ref - 1) * 100]];
    d.forEach((b, i) => { const end = i === d.length - 1 && live && today ? Math.min(b[0] + M5, Math.max(b[0] + 60000, Date.now())) : b[0] + M5; pts.push([end, i === d.length - 1 ? r.pct : (b[4] / r.ref - 1) * 100]); });
    return { sym: r.sym, pts, bar: r.score / 100, dir: r.dir };
  });
  $('#fl-fan-n').textContent = `${fanRows.length} stocks${today ? '' : `, session of ${fD.format(x0)}`}`;
  if (!S.flSym || !S.flow.map.has(S.flSym)) S.flSym = '';
  // tiles: strongest first by the chosen sort, 20 a side unless expanded
  const sort = FL_SORT[S.flSort] || FL_SORT.move;
  for (const [key, rows, label] of [['bull', up, 'Bullish'], ['bear', dn, 'Bearish']]) {
    const panel = $(`#fl-${key}`).closest('.panel'), shown = side === 'all' || side === key;
    panel.hidden = !shown;
    if (!shown) continue;
    const list = [...rows].sort(sort), cap = S.flMore[key] ? list.length : 20;
    $(`#fl-${key}-h`).textContent = `${label} (${rows.length})`;
    $(`#fl-${key}-n`).textContent = { move: 'Biggest moves first', score: 'Highest flow score first', block: 'Nearest an order block first' }[S.flSort];
    $(`#fl-${key}`).innerHTML = list.length ? list.slice(0, cap).map(flTile).join('') + (list.length > cap ? `<button class="btn ft-more" data-flmore="${key}">Show all ${list.length}</button>` : '')
      : `<p class="empty">${f.covered ? `No F&O stock is ${key === 'bull' ? 'up' : 'down'} today${where}.` : 'Loading…'}</p>`;
  }
  if (!S.flSym) { const first = [...(side === 'bear' ? dn : up.length ? up : dn)].sort(sort)[0]; S.flSym = first ? first.sym : ''; }
  renderBoard(up, dn, sort);
  // the board's fan runs to the latest bar, so its lines end at the split column
  const xEnd = Math.max(x0 + 3600000, ...series.map((z) => z.pts[z.pts.length - 1][0]));
  S.fan.set({ series, x0, x1: Math.min(xEnd, x0 + (A.SESSION_CLOSE - A.SESSION_OPEN) * 60000), sel: S.flSym });
  $$('#fl-bull .ft, #fl-bear .ft, #fl-board [data-fl]').forEach((t) => t.classList.toggle('on', t.dataset.fl === S.flSym));
  renderInspector();
}

// ---- flow board: ranked tiles each side and a setup card for the top two ----
const SORT_WORD = { move: 'biggest move', score: 'flow score', block: 'nearest an order block' };
function renderBoard(up, dn, sort) {
  const side = S.flSide, one = side !== 'all', phone = matchMedia('(max-width:600px)').matches;
  const per = (one ? 24 : 12) / (phone ? 2 : 1), cardsPer = one ? 4 : 2;
  const lists = { bull: [...up].sort(sort), bear: [...dn].sort(sort) }, cards = [];
  for (const [key, id] of [['bull', 'bb'], ['bear', 'bs']]) {
    const shown = side === 'all' || side === key, list = lists[key];
    $(`#fl-${id}-w`).hidden = !shown;
    if (!shown) { $(`#fl-${id}`).innerHTML = ''; continue; }
    $(`#fl-${id}-n`).textContent = list.length ? `${list.length} stocks · top ${Math.min(per, list.length)} by ${SORT_WORD[S.flSort] || SORT_WORD.move}` : '';
    $(`#fl-${id}`).innerHTML = list.length ? list.slice(0, per).map((r, i) => boardTile(r, i + 1)).join('') : `<p class="note">${S.flow.covered ? `No F&O stock is ${key === 'bull' ? 'up' : 'down'}${S.flSec ? ` in ${esc(S.flSec)}` : ''} today.` : 'Loading…'}</p>`;
    list.slice(0, cardsPer).forEach((r, i) => cards.push(setupCard(r, i + 1)));
  }
  $('#fl-cards').innerHTML = cards.join('') || '<p class="note">No setups yet.</p>';
  requestAnimationFrame(drawLinks);
}
function flTip(r) {
  const ob = r.ob, st = SIG.map(([k, n]) => [n, sigState(r, k)]);
  return `${r.sym}${r.sector ? ' · ' + r.sector : ''}\n${P(r.pct)} at ${inr(r.price)} · flow score ${r.score}${r.buildup ? '\n' + r.buildup.label : ''}\n${st.map(([n, s]) => `${s === 'ok' ? '✓' : s === 'no' ? '✗' : '–'} ${n}`).join('\n')}${ob ? `\n${ob.dir > 0 ? 'Bullish' : 'Bearish'} block ${F(ob.bot)}–${F(ob.top)}, ${ob.status === 'in' ? 'price inside' : `${ob.dist.toFixed(2)}% away`}` : ''}`;
}
function boardTile(r, rank) {
  const b = r.buildup;
  return `<button class="ft fbt ${r.dir > 0 ? 'bull' : 'bear'}${r.sym === S.flSym ? ' on' : ''}" data-fl="${esc(r.sym)}" data-tip="${esc(flTip(r))}">
    <span class="fbt-h"><b>${esc(r.sym)}</b><span class="fbt-r num" aria-label="Rank ${rank}">${String(rank).padStart(2, '0')}</span></span>
    <span class="fbt-m"><span class="num ${cls(r.pct)}">${esc(P(r.pct))}</span>${b ? `<span class="fbt-b ${b.dir > 0 ? 'up' : 'down'}">${esc(b.label)}</span>` : `<span class="note">score ${r.score}</span>`}</span>
    ${profileSVG(r, { w: 140, h: 20 })}
  </button>`;
}
// Levels for a stock on the board, worked out once per order-flow read.
function levelsOf(r) {
  if (r.lv !== undefined) return r.lv;
  const prev = A.lastSession(r.raw.c.filter((b) => A.istDateKey(b[0]) < A.istDateKey(r.day[0][0])));
  const d = S.market && S.market.stocks && S.market.stocks[r.sym];
  let atrD = NaN;
  if (d && d.length > 15) { const past = A.istDateKey(d[d.length - 1][0]) >= A.istDateKey(r.day[0][0]) ? d.slice(0, -1) : d; atrD = A.atr(past, 14).at(-1); }
  r.lv = A.flowLevels({ dir: r.dir, price: r.price, day: r.day, prev, prof: r.prof, vwap: r.vwap, blocks: r.blocks, atrD });
  return r.lv;
}
// Today's price on 5-minute closes with VWAP (dashed), the order-block zone (shaded) and the card's levels. The plot
// stretches to the card; the level labels sit beside it as text so they never stretch with it.
function levelChart(r, lv) {
  const pw = 230, h = 58, day = r.day, closes = day.map((b) => b[4]);
  const levels = lv ? [...lv.res.map((x, i) => ({ ...x, k: `R${i + 1}`, c: 'var(--downt)' })), ...lv.sup.map((x, i) => ({ ...x, k: `S${i + 1}`, c: 'var(--upt)' }))] : [];
  const vw = A.vwap(day).map((v, i) => (day[i][5] > 0 ? v : NaN));
  let lo = Math.min(...day.map((b) => b[3])), hi = Math.max(...day.map((b) => b[2]));
  for (const v of [...levels.map((x) => x.price), ...(lv && lv.zone ? [lv.zone.top, lv.zone.bot] : [])]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.06 || hi * 0.001; lo -= pad; hi += pad;
  const n = Math.max(2, day.length), x = (i) => (i / (n - 1)) * (pw - 6) + 2, y = (v) => 3 + ((hi - v) / (hi - lo)) * (h - 6);
  const out = [];
  if (lv && lv.zone) out.push(`<rect x="0" width="${pw}" y="${y(lv.zone.top).toFixed(1)}" height="${Math.max(1.5, y(lv.zone.bot) - y(lv.zone.top)).toFixed(1)}" fill="var(--${lv.zone.dir > 0 ? 'up' : 'down'})" fill-opacity=".16"/>`);
  // the plot stretches to the card's width, so strokes keep their own width and the dot is a round line cap
  for (const l of levels) out.push(`<line x1="0" x2="${pw}" y1="${y(l.price).toFixed(1)}" y2="${y(l.price).toFixed(1)}" stroke="${l.c}" stroke-opacity=".7" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>`);
  const line = (vals, attrs) => { const pts = vals.map((v, i) => (Number.isFinite(v) ? `${x(i).toFixed(1)},${y(v).toFixed(1)}` : '')).filter(Boolean); return pts.length > 1 ? `<polyline fill="none" points="${pts.join(' ')}" vector-effect="non-scaling-stroke" ${attrs}/>` : ''; };
  out.push(line(vw, 'stroke="var(--s1)" stroke-width="1.2" stroke-dasharray="4 3"'));
  out.push(line(closes, `stroke="var(--${r.dir < 0 ? 'down' : 'up'})" stroke-width="1.6" stroke-linejoin="round"`));
  const ex = x(closes.length - 1).toFixed(1), ey = y(r.price).toFixed(1);
  out.push(`<line x1="${ex}" x2="${ex}" y1="${ey}" y2="${ey}" stroke="var(--ink)" stroke-width="5.5" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`);
  const notes = levels.map((l) => ({ yy: y(l.price), t: `${l.k} ${F(l.price)}`, c: l.c })).sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < notes.length; i++) notes[i].yy = Math.max(notes[i].yy, notes[i - 1].yy + 11);
  const over = notes.length ? notes[notes.length - 1].yy - (h - 4) : 0;
  if (over > 0) for (const nn of notes) nn.yy -= over;
  return `<span class="sc2-ch" aria-hidden="true"><svg viewBox="0 0 ${pw} ${h}" width="100%" height="${h}" preserveAspectRatio="none">${out.join('')}</svg>
    <span class="sc2-ll">${notes.map((nn) => `<span style="top:${(nn.yy - 6).toFixed(1)}px;color:${nn.c}">${esc(nn.t)}</span>`).join('')}</span></span>`;
}
function setupCard(r, rank) {
  const lv = levelsOf(r), upSide = r.dir > 0, chg = r.price - r.ref, o = r.raw || {};
  const lvl = (x) => (x ? F(x.price) : '–'), z = lv && lv.zone ? `${F(lv.zone.bot)}–${F(lv.zone.top)}` : 'none near';
  const cells = upSide ? [['Support 1', lvl(lv && lv.sup[0]), lv && lv.sup[0]], ['Block zone', z], ['Resistance 1', lvl(lv && lv.res[0]), lv && lv.res[0]], ['Resistance 2', lvl(lv && lv.res[1]), lv && lv.res[1]]]
    : [['Resistance 1', lvl(lv && lv.res[0]), lv && lv.res[0]], ['Block zone', z], ['Support 1', lvl(lv && lv.sup[0]), lv && lv.sup[0]], ['Support 2', lvl(lv && lv.sup[1]), lv && lv.sup[1]]];
  const oiD = o.oi > 0 && o.prevOi > 0 ? o.oi - o.prevOi : NaN;
  const oi = Number.isFinite(r.oiChg) ? `OI ${P(r.oiChg)}${Number.isFinite(oiD) ? ` (${oiD > 0 ? '+' : ''}${short(oiD, false)})` : ''}` : S.flow.src === 'upstox' ? 'OI loading' : 'OI needs Upstox';
  const rr = lv && Number.isFinite(lv.rr) ? `R:R <b>1 : ${lv.rr >= 10 ? Math.round(lv.rr) : lv.rr.toFixed(1)}</b>` : 'R:R –';
  const risk = lv && Number.isFinite(lv.risk) ? `risk ${lv.risk.toFixed(1)}%` : '';
  const rrTip = lv && lv.stop && lv.target ? `\nStop at ${lv.stop.name.toLowerCase()} ${F(lv.stop.price)}, target at ${lv.target.name.toLowerCase()} ${F(lv.target.price)}` : '';
  return `<button class="sc2 ${upSide ? 'bull' : 'bear'}${r.sym === S.flSym ? ' on' : ''}" data-fl="${esc(r.sym)}" data-tip="${esc(flTip(r) + rrTip)}">
    <span class="sc2-h"><span class="sc2-rk num" aria-label="Rank ${rank}">${String(rank).padStart(2, '0')}</span><b class="sc2-s">${esc(r.sym)}</b><span class="note">${esc(r.sector || '')}</span><span class="sc2-tag">${upSide ? 'Bullish' : 'Bearish'} <b class="num">${r.score}</b></span></span>
    <span class="sc2-px"><span class="sc2-pct num ${cls(r.pct)}">${esc(P(r.pct))}</span><span class="num">${esc(inr(r.price))}</span><span class="num ${cls(chg)}">${esc(chg2(chg))}</span><span class="sc2-rr">${rr}</span></span>
    ${levelChart(r, lv)}
    <span class="sc2-lv">${cells.map(([k, v, l]) => `<span${l ? ` title="${esc(l.name)}"` : ''}><span class="note">${esc(k)}</span><b class="num">${esc(v)}</b></span>`).join('')}</span>
    <span class="sc2-f"><span>${r.buildup ? `<b class="${r.buildup.dir > 0 ? 'up' : 'down'}">${esc(r.buildup.label)}</b> · ` : ''}${esc(oi)}</span><span>${risk}</span></span>
  </button>`;
}
// Curves from each ranked stock's bar in the split column to its row of tiles. Only drawn when the fan sits to the
// left of the tiles (not on narrow screens, where the board stacks).
function drawLinks() {
  const svg = $('#fl-links');
  if (!svg) return;
  const g = svg.parentElement, fanEl = $('#fl-fan'), tilesEl = $('.fb-tiles', g);
  const tiles = $$('#fl-bb [data-fl], #fl-bs [data-fl]').filter((t) => t.offsetParent);
  const gb = g.getBoundingClientRect(), fb = fanEl.getBoundingClientRect(), tl = tilesEl.getBoundingClientRect().left;
  if (!S.flow || !tiles.length || !gb.width || tl < fb.right + 8) { svg.innerHTML = ''; return; }
  svg.setAttribute('viewBox', `0 0 ${gb.width.toFixed(0)} ${gb.height.toFixed(0)}`);
  const paths = [];
  for (const t of tiles) {
    const sym = t.dataset.fl, e = S.fan.endOf(sym);
    if (!e) continue;
    const tb = t.getBoundingClientRect(), x0 = fb.left - gb.left + e.x, y0 = fb.top - gb.top + e.y;
    const x1 = tl - gb.left - 2, y1 = tb.top - gb.top + tb.height / 2, dx = Math.max(16, (x1 - x0) * 0.55);
    paths.push({ on: sym === S.flSym || sym === S.fan.hov, c: t.classList.contains('bull') ? 'up' : 'down', d: `M${x0.toFixed(1)} ${y0.toFixed(1)}C${(x0 + dx).toFixed(1)} ${y0.toFixed(1)} ${(x1 - dx).toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`, x1, y1 });
  }
  paths.sort((a, b) => a.on - b.on);
  svg.innerHTML = paths.map((p) => `<path class="${p.c}${p.on ? ' on' : ''}" d="${p.d}"/>`).join('')
    + [...new Map(paths.map((p) => [`${p.c}${Math.round(p.y1)}`, p])).values()].map((p) => `<circle class="${p.c}" cx="${p.x1.toFixed(1)}" cy="${p.y1.toFixed(1)}" r="2.5"/>`).join('');
}

// Volume at price as a small SVG: bought (green) then sold (red) per row, value area bright, the busiest row outlined,
// VWAP dashed, the order block boxed and the last price marked on the right. labels: price notes in a right gutter.
function profileSVG(r, { w = 200, h = 92, labels = false } = {}) {
  const p = r.prof;
  if (!p) return `<div class="ft-p none note" style="height:${h}px">No volume yet</div>`;
  let lo = p.lo, hi = p.hi;
  const take = (v) => { if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
  const ob = r.ob && r.ob.status !== 'away' ? r.ob : null;
  take(r.price); take(r.vwap); if (ob) { take(ob.top); take(ob.bot); }
  const gut = labels ? 92 : 0, pw = w - gut - 9, y = (v) => 3 + ((hi - v) / (hi - lo || 1)) * (h - 6);
  const max = Math.max(...p.rows.map((x) => x.vol)) || 1, out = [];
  if (ob) out.push(`<rect x="0" y="${y(ob.top).toFixed(1)}" width="${pw}" height="${Math.max(1, y(ob.bot) - y(ob.top)).toFixed(1)}" fill="var(--${ob.dir > 0 ? 'up' : 'down'})" fill-opacity=".13" stroke="var(--${ob.dir > 0 ? 'up' : 'down'})" stroke-opacity=".75" stroke-width="1"/>`);
  p.rows.forEach((row, i) => {
    if (!row.vol) return;
    const y0 = y(row.hi), hh = Math.max(1, y(row.lo) - y0 - (h >= 150 ? 2 : 1)), bw = (row.vol / max) * pw, bb = bw * (row.buy / row.vol);
    const op = i >= p.vaI[0] && i <= p.vaI[1] ? 1 : 0.42;
    out.push(`<g opacity="${op}"><rect x="0" y="${y0.toFixed(1)}" width="${bb.toFixed(1)}" height="${hh.toFixed(1)}" fill="var(--up)"/><rect x="${bb.toFixed(1)}" y="${y0.toFixed(1)}" width="${(bw - bb).toFixed(1)}" height="${hh.toFixed(1)}" fill="var(--down)"/></g>`);
    if (i === p.pocI) out.push(`<rect x=".5" y="${(y0 - 0.5).toFixed(1)}" width="${Math.max(2, bw - 1).toFixed(1)}" height="${(hh + 1).toFixed(1)}" fill="none" stroke="var(--ink)" stroke-width="1"/>`);
  });
  if (Number.isFinite(r.vwap)) out.push(`<line x1="0" x2="${pw}" y1="${y(r.vwap).toFixed(1)}" y2="${y(r.vwap).toFixed(1)}" stroke="var(--s1)" stroke-width="1.5" stroke-dasharray="4 3"/>`);
  const yp = y(r.price);
  out.push(`<path d="M${pw + 8} ${(yp - 4).toFixed(1)}L${pw + 2} ${yp.toFixed(1)}L${pw + 8} ${(yp + 4).toFixed(1)}Z" fill="var(--ink)"/>`);
  if (labels) {
    const notes = [[r.price, `Now ${F(r.price)}`, 'var(--ink)'], [p.poc, `POC ${F(p.poc)}`, 'var(--muted)'], [r.vwap, `VWAP ${F(r.vwap)}`, 'var(--muted)']]
      .filter(([v]) => Number.isFinite(v)).map(([v, t, c]) => ({ yy: y(v), t, c })).sort((a, b) => a.yy - b.yy);
    for (let i = 1; i < notes.length; i++) notes[i].yy = Math.max(notes[i].yy, notes[i - 1].yy + 14);
    for (const n of notes) out.push(`<text x="${pw + 12}" y="${Math.min(h - 3, n.yy + 4).toFixed(1)}" fill="${n.c}" font-size="11">${esc(n.t)}</text>`);
  }
  // Tiles stretch to their width (bars only); the labelled version keeps its shape so the text is not distorted.
  return labels ? `<svg class="ft-p" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="max-width:100%;height:auto" aria-hidden="true">${out.join('')}</svg>`
    : `<svg class="ft-p" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">${out.join('')}</svg>`;
}
function flTile(r) {
  const b = r.buildup, ob = r.ob, st = SIG.map(([k, n]) => [n, sigState(r, k)]);
  return `<button class="ft ${r.dir > 0 ? 'bull' : 'bear'}${r.sym === S.flSym ? ' on' : ''}" data-fl="${esc(r.sym)}" data-tip="${esc(flTip(r))}">
    <span class="ft-h"><b>${esc(r.sym)}</b><span class="num ${cls(r.pct)}">${esc(P(r.pct))}</span></span>
    <span class="ft-m"><span class="num">${esc(inr(r.price))}</span>${b ? `<span class="bu ${b.dir > 0 ? 'up' : 'down'}">${esc(b.label)}</span>` : ''}</span>
    ${profileSVG(r)}
    <span class="ft-f"><span class="dots" aria-label="${r.agree} of ${r.avail} signals agree">${st.map(([, s2]) => `<i class="${s2}"></i>`).join('')}</span><span class="note">score <b class="num">${r.score}</b></span>${ob && ob.status !== 'away' ? `<span class="obc ${ob.status}">${ob.status === 'in' ? 'In block' : 'Near block'}</span>` : ''}</span>
  </button>`;
}
function renderInspector() {
  const el = $('#fl-insp'), r = S.flow && S.flow.map.get(S.flSym);
  if (!r) { el.hidden = true; return; }
  el.hidden = false;
  if (!$('#fl-chart')) {
    el.innerHTML = `<div class="ph" id="fl-i-h"></div><div class="insp"><div class="insp-c chart" id="fl-chart"></div><div class="insp-p" id="fl-i-p"></div><div class="insp-k" id="fl-i-k"></div></div>`;
    S.flChart = new CandleChart($('#fl-chart'), { label: 'Selected stock, 5-minute candles with order blocks' });
  }
  const call = r.dir >= 0, sideW = r.dir > 0 ? 'bullish' : r.dir < 0 ? 'bearish' : '';
  $('#fl-i-h').innerHTML = `<h2>${esc(r.sym)} <span class="num ${cls(r.pct)}">${esc(P(r.pct))}</span></h2><span class="note">${esc(r.sector)} · ${esc(inr(r.price))}${r.buildup ? ' · ' + esc(r.buildup.label) : ''}</span>
    <span class="insp-b">${fnoList().has(r.sym) ? `<button class="btn" data-flchain="${esc(r.sym)}">Option chain</button>` : ''}<button class="btn" data-fldaily="${esc(r.sym)}">Daily chart</button></span>`;
  // chart: both sessions, VWAP, the unbroken blocks nearest the price and the busiest price
  const c = r.raw.c, vw = A.vwap(c), live = r.blocks.filter((b) => !b.broken).sort((a, b) => Math.abs((a.top + a.bot) / 2 - r.price) - Math.abs((b.top + b.bot) / 2 - r.price)).slice(0, 3);
  S.flChart.set({
    candles: c, lines: [{ values: vw.map((v, i) => (A.istDateKey(c[i][0]) === A.istDateKey(c[c.length - 1][0]) ? v : NaN)), color: 'var(--s1)', label: 'VWAP', width: 1.5 }],
    zones: live.map((b) => ({ from: b.i, top: b.top, bot: b.bot, color: b.dir > 0 ? 'var(--up)' : 'var(--down)', label: `${b.dir > 0 ? 'Bullish' : 'Bearish'} block${b.tests ? `, tested ${b.tests}×` : ''}` })),
    levels: r.prof ? [{ price: r.prof.poc, color: 'var(--muted)', label: 'Busiest price today' }] : [],
  });
  $('#fl-i-p').innerHTML = `<div class="fig-k">Volume at price today</div>${profileSVG(r, { w: 300, h: 260, labels: true })}<div class="note">${r.prof ? `${Math.round(r.prof.buyPct)}% bought, estimated from candles` : ''}</div>`;
  const s = r.sig, ok = (k) => sigState(r, k), above = (k) => (s[k].vote > 0 ? 'Above' : s[k].vote < 0 ? 'Below' : 'At');
  const checks = [
    s.vwap ? [ok('vwap'), `${above('vwap')} VWAP`, inr(s.vwap.value)] : ['na', 'VWAP', 'no volume yet'],
    s.poc ? [ok('poc'), `${above('poc')} the busiest price`, inr(s.poc.value)] : ['na', 'Busiest price', 'no volume yet'],
    s.buy ? [ok('buy'), `${Math.round(s.buy.value)}% bought (estimate)`, `needs ${call ? '≥' + A.FLOW_RULES.buyLean : '≤' + (100 - A.FLOW_RULES.buyLean)}%`] : ['na', 'Share bought', 'no volume yet'],
    s.oi ? [ok('oi'), r.buildup ? r.buildup.label : 'Futures OI flat', `OI ${P(s.oi.value)}`] : ['na', 'Futures build-up', S.flow.src === 'upstox' ? 'loading' : 'needs Upstox'],
    s.book ? [ok('book'), s.book.value >= 1 ? `Bids ${s.book.value.toFixed(2)}× offers` : `Offers ${(1 / s.book.value).toFixed(2)}× bids`, 'waiting to trade'] : ['na', 'Bids vs offers', S.flow.src === 'upstox' ? 'loading' : 'needs Upstox'],
  ];
  const ob = r.ob, obLine = !r.dir ? '' : ob ? (ob.status === 'in' ? `Inside a ${sideW} block ${F(ob.bot)}–${F(ob.top)}` : `${ob.dist.toFixed(2)}% from a ${sideW} block ${F(ob.bot)}–${F(ob.top)}`) + (ob.tests ? `, tested ${ob.tests}×` : ', not yet tested') : `No unbroken ${sideW} block`;
  const tk = r.raw.tick, tkLine = tk && tk.buy + tk.sell > 0 ? `<p class="note">Live ticks since ${fT.format(tk.since)}: ${Math.round((tk.buy / (tk.buy + tk.sell)) * 100)}% of volume on upticks.</p>` : '';
  $('#fl-i-k').innerHTML = `<div class="pk-sch"><span>Flow score <b>${r.score}</b> / 100</span><span class="note">${r.agree} of ${r.avail} signals agree${sideW ? ` with the ${sideW} move` : ''}</span></div>
    <div class="flsb" aria-hidden="true"><i style="width:${r.score}%;background:var(--${r.dir < 0 ? 'down' : 'up'})"></i></div>
    <ul class="ck">${checks.map(([st, l, d]) => `<li class="${st === 'mid' ? 'na' : st}"><span>${esc(l)}</span><span class="d num">${esc(d)}</span></li>`).join('')}
    ${obLine ? `<li class="${ob && ob.status !== 'away' ? 'ok' : 'na'}"><span>${esc(obLine)}</span></li>` : ''}</ul>${tkLine}`;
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
    rail.innerHTML = shown.length ? shown.map((x) => swingCard(x, s)).join('') : '<p class="empty">Nothing matches right now.</p>';
  }
}
function swingCard(x, s, kind = '') {
  let h = 0; for (const ch of x.sym) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const col = x.dir > 0 ? 'var(--up)' : 'var(--down)';
  return `<button class="sc" data-sym="${esc(x.sym)}">
    <div class="top"><span class="av" style="background:hsl(${h} 38% 34%)">${esc(x.sym.slice(0, 2))}</span><div><div class="s">${esc(x.sym)}</div><div class="sec">${esc(x.sector)}</div></div></div>
    ${sparkSVG(x.closes, 176, 40, col, x.level)}
    <div class="row"><span class="num">${esc(fD.format(x.t))}, ${x.barsAgo === 0 ? 'today' : x.barsAgo === 1 ? '1 session ago' : x.barsAgo + ' sessions ago'}</span></div>
    <div class="row"><span class="tag ${x.dir > 0 ? 'bull' : 'bear'}">${esc(kind)}${x.dir > 0 ? s.up : s.dn}</span>${x.barsAgo === 0 ? '<span class="new">New</span>' : `<span class="num ${cls(x.since)}" title="Change since the signal">${esc(P(x.since))}</span>`}</div>
    <div class="row"><span class="note">Signal close</span><span class="num">${esc(inr(x.price))}</span></div></button>`;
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
