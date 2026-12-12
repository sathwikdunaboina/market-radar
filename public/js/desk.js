// F&O desk screens: Strategy builder, Volatility and OI & futures (under the Options tab), Positions and Journal.
// app.js hands over what they share with the rest of the page through initDesk(ctx).
import * as A from './analytics.js';
import { $, $$, esc, fT, fD, cls, P, F, fig, fExp, fExpShort, qty, srcTag, kv, rs } from './ui.js';
import {
  state, getOptions, getIndexCandles, getStraddle, getTerm, getVol, getOiHistory, getSweep, getFutures, getParticipants, getPositions, getMargin,
  getRiskAlerts, saveRiskAlert, deleteRiskAlert, getJournal, saveTrades, deleteTrade,
} from './data.js';
import { LineChart, PayoffChart, short } from './charts.js';

const DAY = 86400000;
let C; // { S, U, showChain, openModal, toast, pushAlert, fnoList }
const charts = [];
const keep = (c) => { charts.push(c); return c; };
const busy = {};
const once = (key, fn) => async (...a) => { if (busy[key]) return; busy[key] = true; try { await fn(...a); } catch (e) { console.error(key, e); } finally { busy[key] = false; } };
// Results that change slowly are kept for a while between refreshes.
const memo = new Map();
async function memoized(key, ms, fn) {
  const m = memo.get(key);
  if (m && Date.now() - m.at < ms) return m.v;
  const v = await fn();
  if (v && !v.unavailable) memo.set(key, { at: Date.now(), v });
  return v;
}
const ok = (x) => !!x && !x.unavailable;
const hasChain = (ch) => ok(ch) && Array.isArray(ch.strikes) && ch.strikes.length > 0;
const today = () => A.istDateKey(Date.now());

// ---------- preferences ----------
const PREF = 'mr-desk';
const D = {
  stSym: 'NIFTY', stExp: '', stLegs: null, stLegsSym: '', stTmpl: '', stLot: {}, cap: 500000, risk: 2, stop: 0,
  voSym: 'NIFTY', scanSort: 'rich', oiSym: 'NIFTY', oiWin: 'day', spF: 'all', psUnd: '', jrRange: 'all', jrSetup: '', jrBy: 'setup',
};
const PREF_KEYS = Object.keys(D);
try { Object.assign(D, JSON.parse(localStorage.getItem(PREF) || '{}')); } catch { /* storage unavailable */ }
const save = () => { try { localStorage.setItem(PREF, JSON.stringify(Object.fromEntries(PREF_KEYS.map((k) => [k, D[k]])))); } catch { /* ignore */ } };

// ---------- shared bits ----------
const GROUPS = {
  options: [['chain', 'Chain'], ['strategy', 'Strategy builder'], ['vol', 'Volatility'], ['oi', 'OI & futures']],
  desk: [['positions', 'Positions'], ['journal', 'Journal']],
};
// Which top tab each screen sits under.
export const VIEW_GROUP = { chain: 'chain', strategy: 'chain', vol: 'chain', oi: 'chain', positions: 'positions', journal: 'positions' };
export const DESK_VIEWS = ['strategy', 'vol', 'oi', 'positions', 'journal'];
export function markSubnav(view) {
  $$('.subnav a').forEach((a) => { const on = a.dataset.sv === view; a.classList.toggle('on', on); a.setAttribute('aria-current', on ? 'page' : 'false'); });
}
const indexIds = () => C.U.indices.filter((x) => !x.tickerOnly).map((x) => x.id);
const nameOf = (id) => { const ix = C.U.indices.find((x) => x.id === id); return ix ? ix.name : id; };
const isIndex = (id) => C.U.indices.some((x) => x.id === id);
const lotFallback = (id) => { const ix = C.U.indices.find((x) => x.id === id); return ix && ix.lot ? ix.lot : null; };
const snapOf = (id) => C.S.idxSnaps[id] || C.S.snaps[id] || null;
const dailyOf = (id) => (C.S.market && ((C.S.market.indices || {})[id] || (C.S.market.stocks || {})[id])) || [];
const signed = (x, d = 1) => (Number.isFinite(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) : '–');
const pct1 = (x) => (Number.isFinite(x) ? x.toFixed(1) + '%' : '–');
const k0 = (k) => (Number.isFinite(k) ? F(k, k % 1 ? 2 : 0) : '–');
// Rupee prices to the paisa: option premiums trade in 5-paise ticks, so 0.65 stays 0.65 rather than 0.6500.
const px = (x) => (Number.isFinite(x) ? A.nf(2).format(x) : '–');
const istMs = (date, time = '15:30') => Date.parse(`${date}T${time}:00+05:30`);
// Tooltips for the canvas charts (they draw their own hover guide, so the page's [data-tip] handler leaves them alone).
const tipFor = (fmtY) => (h, e) => {
  if (!h) { C.S.hideTip(); return; }
  C.S.showTip([h.label, ...h.rows.filter((r) => r.y != null).map((r) => `${r.name}  ${fmtY(r.y)}`)].join('\n'), e);
};
function lineChart(sel, opts) {
  const el = $(sel);
  el.dataset.ownTip = '';
  return keep(new LineChart(el, { onHover: tipFor(opts.tipFmt || opts.yFmt || ((v) => F(v))), ...opts }));
}
// A legend row above a chart: [[name, colour, dashed?]].
function legend(chartSel, items) {
  const el = $(chartSel);
  let lg = el.previousElementSibling;
  if (!lg || !lg.classList.contains('lg-row')) { lg = document.createElement('div'); lg.className = 'lg-row'; el.before(lg); }
  lg.innerHTML = items.map(([n, c, dash]) => `<span><i class="${dash ? 'dash' : ''}" style="--c:${c}"></i>${esc(n)}</span>`).join('');
}
// Index buttons plus a box for any F&O stock, shared by Strategy builder and Volatility.
function symbolPicker(segSel, inputSel, current, onPick) {
  const seg = $(segSel), inp = inputSel && $(inputSel);
  seg.innerHTML = indexIds().map((id) => `<button data-id="${esc(id)}">${esc(nameOf(id))}</button>`).join('');
  const mark = (v) => {
    $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.id === v));
    if (inp && document.activeElement !== inp) inp.value = isIndex(v) ? '' : v;
  };
  seg.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) { mark(b.dataset.id); onPick(b.dataset.id); } });
  if (inp) {
    const pick = () => {
      const v = inp.value.trim().toUpperCase();
      if (!v) return;
      if (C.fnoList().has(v) || indexIds().includes(v)) { inp.classList.remove('bad'); mark(v); onPick(v); } else inp.classList.add('bad');
    };
    inp.addEventListener('change', pick);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
    inp.addEventListener('input', () => inp.classList.remove('bad'));
  }
  mark(current);
  return mark;
}
function segSet(sel, attr, current, onPick) {
  const el = $(sel);
  const mark = (v) => $$('button', el).forEach((b) => { const on = b.dataset[attr] === String(v); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  el.addEventListener('click', (e) => { const b = e.target.closest('button[data-' + attr + ']'); if (!b) return; mark(b.dataset[attr]); onPick(b.dataset[attr]); });
  mark(current);
  return mark;
}
function fillSelect(sel, options, value) {
  const el = $(sel), html = options.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
  if (value != null) el.value = String(value);
}
const table = (sel, head, rows, empty = 'Nothing to show yet.') => {
  $(sel).innerHTML = rows.length
    ? `<thead><tr>${head.map((h) => (Array.isArray(h) ? `<th class="${h[1]}">${esc(h[0])}</th>` : `<th>${esc(h)}</th>`)).join('')}</tr></thead><tbody>${rows.join('')}</tbody>`
    : `<tbody><tr><td class="empty">${esc(empty)}</td></tr></tbody>`;
};
const focusedIn = (sel) => { const el = $(sel), a = document.activeElement; return !!(el && a && a !== document.body && el.contains(a)); };

// Grouped bars by strike, drawn as SVG at the container's width (redrawn when it resizes). Bars start at zero, so
// negative values hang below the axis. spec: {cats, series: [{name, vals, color}], hi (index to mark), fmt, tip(i),
// label, height, empty}
function bars(el, spec) {
  el._spec = spec;
  if (!el._ro) { el._ro = new ResizeObserver(() => { if (el._w !== el.clientWidth) drawBars(el); }); el._ro.observe(el); }
  drawBars(el);
}
function niceStep(range, target) {
  const raw = range / Math.max(1, target), p = 10 ** Math.floor(Math.log10(raw || 1)), m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}
function drawBars(el) {
  const sp = el._spec, W = el.clientWidth;
  el._w = W;
  if (!sp || !W) return;
  if (!sp.cats.length || !sp.series.length) { el.innerHTML = `<p class="empty">${esc(sp.empty || 'No data yet.')}</p>`; return; }
  const H = sp.height || 240, n = sp.cats.length, ns = sp.series.length, fmtV = sp.fmt || ((v) => short(v, false));
  let lo = 0, hi = 0;
  for (const s of sp.series) for (const v of s.vals) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (hi === lo) hi = lo + 1;
  const padT = 8, padB = 22, step = niceStep(hi - lo, Math.max(3, Math.floor((H - padT - padB) / 40)));
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const ticks = []; for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  const padL = Math.max(...ticks.map((v) => fmtV(v).length)) * 7 + 10, w = W - padL - 4, h = H - padT - padB;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * h, cw = w / n, x0 = (i) => padL + i * cw;
  const bw = Math.max(1.5, Math.min(14, (cw - 4) / ns - 2)), every = Math.max(1, Math.ceil(52 / cw));
  const labW = Math.max(...sp.cats.map((c) => String(c).length)) * 6.6, hiX = sp.hi >= 0 && sp.hi < n ? x0(sp.hi) + cw / 2 : null;
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(sp.label || 'Bar chart')}">`;
  for (const v of ticks) s += `<line x1="${padL}" x2="${W - 4}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="${v === 0 ? 'ax' : 'gr'}"/><text x="${padL - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="tk">${esc(fmtV(v))}</text>`;
  const y0 = y(0);
  for (let i = 0; i < n; i++) {
    const cx = x0(i) + cw / 2, start = cx - (ns * bw + (ns - 1) * 2) / 2;
    if (i === sp.hi) s += `<rect x="${x0(i).toFixed(1)}" y="${padT}" width="${cw.toFixed(1)}" height="${h}" class="hl"/>`;
    sp.series.forEach((se, j) => {
      const v = se.vals[i];
      if (!Number.isFinite(v) || v === 0) return;
      const xx = start + j * (bw + 2), top = Math.min(y(v), y0), hh = Math.max(1, Math.abs(y(v) - y0)), r = Math.min(3, bw / 2, hh);
      // rounded at the end away from zero, square on the axis
      const d = v > 0
        ? `M${xx},${top + hh}V${top + r}Q${xx},${top} ${xx + r},${top}H${xx + bw - r}Q${xx + bw},${top} ${xx + bw},${top + r}V${top + hh}Z`
        : `M${xx},${top}V${top + hh - r}Q${xx},${top + hh} ${xx + r},${top + hh}H${xx + bw - r}Q${xx + bw},${top + hh} ${xx + bw},${top + hh - r}V${top}Z`;
      s += `<path d="${d}" style="fill:${se.color}"/>`;
    });
    if (i === sp.hi || (i % every === 0 && (hiX == null || Math.abs(cx - hiX) > labW + 4))) {
      const half = String(sp.cats[i]).length * 3.3, anchor = cx + half > W - 2 ? 'end' : cx - half < padL ? 'start' : 'middle', tx = anchor === 'end' ? W - 2 : anchor === 'start' ? padL : cx;
      s += `<text x="${tx.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" class="tk${i === sp.hi ? ' on' : ''}">${esc(sp.cats[i])}</text>`;
    }
    if (sp.tip) s += `<rect x="${x0(i).toFixed(1)}" y="${padT}" width="${cw.toFixed(1)}" height="${h}" class="hit" data-tip="${esc(sp.tip(i))}"/>`;
  }
  el.innerHTML = s + '</svg>';
}

// =====================================================================================================
// Strategy builder
// =====================================================================================================
const st = { chain: null, err: '', atm: null, spot: NaN, lot: 1, days: 0, iv: 0, margin: null, marginKey: '', marginTimer: 0, stats: null, size: null, tLabel: 'Today' };
let payChart, stMark;
const legs = () => (D.stLegsSym === D.stSym && Array.isArray(D.stLegs) ? D.stLegs : []);
const setLegs = (list, tmpl = '') => { D.stLegs = list; D.stLegsSym = D.stSym; D.stTmpl = tmpl; save(); };
// Put ready-built legs (from Book picks) in the strategy builder; it shows them when #strategy opens.
export function loadStrategy(sym, expiry, list) {
  D.stSym = sym; D.stExp = expiry || ''; st.chain = null; st.days = 0;
  setLegs(list.map((l) => ({ ...l, ltp: l.price })));
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
function buildStrategyView() {
  const groups = [...new Set(A.STRATEGIES.map((s) => s.view))];
  $('#st-tmpl').innerHTML = groups.map((g) => `<div class="tg"><span class="tg-l">${esc(g)}</span>${A.STRATEGIES.filter((s) => s.view === g).map((s) => `<button data-t="${esc(s.id)}">${esc(s.name)}</button>`).join('')}</div>`).join('');
  stMark = symbolPicker('#st-idx', '#st-sym', D.stSym, (v) => {
    if (v === D.stSym) return;
    const tmpl = D.stTmpl || 'iron-condor';
    D.stSym = v; D.stExp = ''; st.chain = null; st.days = 0;
    setLegs(null, tmpl); // rebuilt from the same ready-made strategy once the chain loads
    refreshStrategy();
  });
  $('#st-exp').addEventListener('change', (e) => { D.stExp = e.target.value; save(); st.days = 0; refreshStrategy(true); });
  $('#st-lot').addEventListener('change', (e) => {
    const n = Math.round(+e.target.value);
    if (!(n > 0)) { e.target.value = st.lot; return; }
    D.stLot[D.stSym] = n; st.lot = n; legs().forEach((l) => { l.lot = n; }); save(); renderStrategy();
  });
  $('#st-tmpl').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) applyTemplate(b.dataset.t); });
  const days = $('#st-days'), iv = $('#st-iv');
  days.addEventListener('input', () => { st.days = +days.value; renderStrategy(); });
  iv.addEventListener('input', () => { st.iv = +iv.value; renderStrategy(); });
  for (const [id, key] of [['#sz-cap', 'cap'], ['#sz-risk', 'risk'], ['#sz-stop', 'stop']]) {
    const el = $(id);
    el.value = D[key] || '';
    el.addEventListener('input', () => { const v = +el.value; D[key] = Number.isFinite(v) && v >= 0 ? v : 0; save(); renderSize(); });
  }
  $('#sz-apply').addEventListener('click', () => {
    const s = st.size;
    if (!s || !(s.lots > 0)) return;
    legs().forEach((l) => { l.lots = Math.round((l.lots / s.base) * s.lots); });
    D.stTmpl = ''; save(); renderStrategy(true);
    C.toast(`Legs resized: ${s.lots}× the base size.`);
  });
  $('#st-add').addEventListener('click', () => {
    if (!st.chain || !st.atm) return;
    const l = A.chainLeg(st.chain, st.atm.k, 'CE', 1, { lots: 1, lot: st.lot });
    if (!l) return;
    setLegs([...legs(), { ...l, ltp: l.price }]); renderStrategy(true);
  });
  $('#st-clear').addEventListener('click', () => { setLegs([]); renderStrategy(true); });
  const tbl = $('#st-legs');
  const legAt = (e) => { const tr = e.target.closest('tr[data-i]'); return tr ? [legs()[+tr.dataset.i], +tr.dataset.i] : [null, -1]; };
  tbl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    const [l, i] = legAt(e); if (!l) return;
    if (b.dataset.f === 'side') l.side = -l.side;
    if (b.dataset.f === 'del') legs().splice(i, 1);
    D.stTmpl = ''; save(); renderStrategy(true);
  });
  tbl.addEventListener('change', (e) => {
    const f = e.target.dataset.f; if (!f) return;
    const [l] = legAt(e); if (!l) return;
    if (f === 'lots') { const n = Math.round(+e.target.value); if (n >= 0) l.lots = n; }
    if (f === 'price') { const p = +e.target.value; if (Number.isFinite(p) && p >= 0) l.price = p; }
    if (f === 'type' || f === 'k') {
      const type = f === 'type' ? e.target.value : l.type, k = f === 'k' ? +e.target.value : (l.k ?? (st.atm && st.atm.k));
      const ch = st.chain && st.chain.expiry === l.expiry ? st.chain : null, x = ch && A.chainLeg(ch, k, type, l.side, { lots: l.lots, lot: l.lot });
      if (x) Object.assign(l, { type, k: x.k, price: x.price, ltp: x.price, iv: x.iv, key: x.key });
      else Object.assign(l, { type, k: type === 'FUT' ? null : k });
    }
    D.stTmpl = ''; save(); renderStrategy(true);
  });
  payChart = keep(new PayoffChart($('#st-pay'), {
    onHover: (h, e) => {
      if (!h) { C.S.hideTip(); return; }
      C.S.showTip(`At ${F(h.price, 0)} (${P((h.price / h.spot - 1) * 100)} from spot)\nAt expiry  ${rs(h.exp, true)}\n${st.tLabel}  ${rs(h.at, true)}`, e);
    },
  }));
  $('#st-pay').dataset.ownTip = '';
}
function applyTemplate(id) {
  if (!st.chain) { C.toast('The option chain has not loaded yet.'); return; }
  const list = A.buildStrategy(id, st.chain, { lots: 1, lot: st.lot }).map((l) => ({ ...l, ltp: l.price }));
  setLegs(list, id); st.days = 0; renderStrategy(true);
}
const refreshStrategy = once('strategy', async (expChanged = false) => {
  const sym = D.stSym, exp = D.stExp;
  stMark(sym);
  const ch = await getOptions(sym, exp || undefined);
  if (sym !== D.stSym || exp !== D.stExp) { setTimeout(() => refreshStrategy(expChanged), 0); return; }
  if (!hasChain(ch)) { st.chain = null; st.err = (ch && ch.reason) || 'Option chain unavailable.'; renderStrategy(); return; }
  st.chain = { sym, ...ch }; st.err = '';
  st.atm = A.atmStats(ch);
  st.spot = st.atm ? st.atm.spot : (snapOf(sym) || {}).price;
  st.lot = D.stLot[sym] || ch.lot || lotFallback(sym) || 1;
  // keep the legs' market prices and IVs current (entry prices stay as typed)
  for (const l of legs()) {
    if (l.expiry !== ch.expiry) continue;
    const x = A.chainLeg(ch, l.k, l.type, l.side, { lots: l.lots, lot: l.lot });
    if (x) { l.ltp = x.price; if (x.iv) l.iv = x.iv; if (x.key) l.key = x.key; }
  }
  if (D.stLegsSym !== sym || !Array.isArray(D.stLegs)) applyTemplate(D.stTmpl || 'iron-condor');
  else if (expChanged && D.stTmpl) applyTemplate(D.stTmpl);
  else renderStrategy();
});
// Price range for a payoff chart: wide enough for the strikes and a few standard deviations either side of spot.
function strategyRange(list, spot, em) {
  const ks = list.filter((l) => l.k > 0).map((l) => l.k), kLo = Math.min(spot, ...ks), kHi = Math.max(spot, ...ks);
  const half = Math.max(2.6 * em, spot * 0.03, (kHi - kLo) * 0.8);
  return { lo: Math.max(0, Math.min(spot - half, kLo - half * 0.35)), hi: Math.max(spot + half, kHi + half * 0.35) };
}
function renderStrategy(legsChanged = false) {
  const sym = D.stSym, name = nameOf(sym), ch = st.chain, list = legs(), live = list.filter((l) => l.lots > 0);
  $('#st-title').textContent = `${name} strategy builder`;
  $$('#st-tmpl [data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === D.stTmpl));
  if (!ch) {
    payChart.set({ empty: st.err || 'Loading the option chain…' });
    $('#st-figs').innerHTML = ''; $('#st-stats').innerHTML = ''; $('#st-src').hidden = true; $('#st-pay-n').textContent = '';
    table('#st-legs', [], [], st.err || 'Loading…');
    st.stats = null; renderSize();
    return;
  }
  fillSelect('#st-exp', (ch.expiries && ch.expiries.length ? ch.expiries : [ch.expiry]).map((e) => [e, fExp(e)]), ch.expiry);
  if (document.activeElement !== $('#st-lot')) $('#st-lot').value = st.lot;
  srcTag('#st-src', ch.source);
  const now = Date.now(), spot = st.spot, a = st.atm, sn = snapOf(sym);
  const exp = A.firstExpiry(live) || ch.expiry, tE = A.expiryTime(exp), dLeft = Math.max(0, (tE - now) / DAY);
  const em = a && a.iv > 0 ? A.expectedMove(spot, a.iv, dLeft) : 0;
  $('#st-figs').innerHTML = [
    fig(name, F(spot), sn ? P(sn.pct) : '', sn ? cls(sn.pct) : ''),
    a && a.iv > 0 ? fig('ATM IV', a.iv.toFixed(1) + '%', `strike ${k0(a.k)}`) : '',
    em ? fig('1σ move to expiry', `±${F(em, 0)}`, `±${(em / spot * 100).toFixed(1)}% by ${fExpShort(exp)}`) : '',
    fig('Days left', dLeft < 1 ? 'Expiry day' : F(dLeft, 1), fExp(exp)),
  ].join('');
  // date and IV sliders
  const daysEl = $('#st-days'), maxD = Math.max(0, Math.floor(dLeft));
  daysEl.max = maxD; daysEl.disabled = maxD === 0;
  if (st.days > maxD) st.days = maxD;
  daysEl.value = st.days;
  const t = Math.min(now + st.days * DAY, tE - 3600e3);
  st.tLabel = st.days === 0 ? 'Today' : `On ${fD.format(t)}`;
  $('#st-days-v').textContent = st.days === 0 ? 'Today' : `${fD.format(t)} (+${st.days}d)`;
  $('#st-iv').value = st.iv;
  $('#st-iv-v').textContent = `${st.iv > 0 ? '+' : st.iv < 0 ? '−' : ''}${Math.abs(st.iv)} pts`;
  const stats = live.length ? A.strategyStats(live, { spot, now, iv: a && a.iv > 0 ? a.iv : 15 }) : null;
  st.stats = stats;
  const tmpl = D.stTmpl && A.STRATEGIES.find((s) => s.id === D.stTmpl);
  $('#st-pay-h').textContent = live.length ? `Payoff, ${tmpl ? tmpl.name.toLowerCase() : 'your legs'}` : 'Payoff';
  $('#st-pay-n').textContent = `lot ${st.lot}`;
  if (stats) {
    const { lo, hi } = strategyRange(live, spot, em);
    payChart.set({ ...A.payoffCurve(live, { lo, hi, n: 240, t, ivShift: st.iv }), spot, breakevens: stats.breakevens, band: em ? { lo: spot - em, hi: spot + em } : null, tLabel: st.tLabel });
  } else payChart.set({ empty: 'Pick a ready-made strategy above, or add a leg.' });
  renderStats(stats, exp);
  if (legsChanged || !focusedIn('#st-legs')) renderLegs(list, spot, now);
  renderSize();
  queueMargin();
}
function renderStats(stats, exp) {
  $('#st-stats-n').textContent = stats ? `at expiry ${fExpShort(exp)}` : '';
  if (!stats) { $('#st-stats').innerHTML = '<p class="empty">No legs yet.</p>'; return; }
  const live = legs().filter((l) => l.lots > 0), spot = st.spot, g = stats.greeks;
  const mtm = live.reduce((acc, l) => acc + (Number.isFinite(l.ltp) && l.type !== 'FUT' ? A.legQty(l) * (l.ltp - l.price) : 0), 0);
  const be = stats.breakevens.length ? stats.breakevens.map((b) => `${F(b, 0)} (${P((b / spot - 1) * 100)})`).join(', ') : 'none';
  $('#st-stats').innerHTML = kv([
    ['Net premium', `${stats.debit ? 'Paid' : 'Received'} ${rs(Math.abs(stats.net))}`],
    ['Max profit', stats.profitUnlimited ? 'Unlimited' : rs(stats.maxProfit, true), stats.maxProfit > 0 ? 'up' : ''],
    ['Max loss', stats.lossUnlimited ? 'Unlimited' : rs(stats.maxLoss, true), stats.maxLoss < 0 || stats.lossUnlimited ? 'down' : ''],
    ['Reward to risk', Number.isFinite(stats.rr) ? `${stats.rr.toFixed(2)} : 1` : '–'],
    ['Breakevens', be],
    ['Chance of profit', `${stats.pop.toFixed(0)}%`, '', 'Model estimate: the underlying as lognormal at the at-the-money IV'],
    ['P&L at last prices', rs(mtm, true), cls(Math.round(mtm)), 'Against the entry prices in the legs table'],
    ['Delta', `${signed(g.delta, 1)} units`, '', 'Profit in ₹ for a 1-point rise in the underlying'],
    ['Gamma', `${signed(g.gamma, 3)} per point`, '', 'How much delta changes for a 1-point move'],
    ['Theta', `${rs(g.theta, true)} a day`, cls(Math.round(g.theta)), 'Time decay over one calendar day at today\'s IV'],
    ['Vega', `${rs(g.vega, true)} per IV point`, '', 'P&L if every leg\'s IV rises by one point'],
    marginRow(live),
  ]);
}
function marginRow(live) {
  const m = st.margin;
  if (!live.length) return null;
  if (live.every((l) => l.side > 0 && l.type !== 'FUT')) return ['Margin', `${rs(live.reduce((a, l) => a + A.legQty(l) * l.price, 0))} (premium)`, '', 'Buying options needs only the premium'];
  if (m && Number.isFinite(m.value)) return ['Margin (Upstox)', rs(m.value) + (m.partial ? ' + legs without a contract' : ''), '', 'SPAN plus exposure from Upstox, after hedge benefit'];
  if (m && m.error) return ['Margin', 'Not available', '', m.error];
  const upstox = state.live && state.health && state.health.upstox && state.health.upstox.connected;
  return ['Margin', upstox ? 'Checking…' : 'Connect Upstox for the exact figure', 'muted', 'Selling options or futures needs SPAN and exposure margin, which only the broker can calculate exactly'];
}
function queueMargin() {
  const live = legs().filter((l) => l.lots > 0);
  const priced = live.filter((l) => l.key), key = priced.map((l) => `${l.key}:${l.side * l.lots * l.lot}`).join(',');
  if (key === st.marginKey) return;
  st.marginKey = key; st.margin = null;
  clearTimeout(st.marginTimer);
  if (!priced.length || live.every((l) => l.side > 0 && l.type !== 'FUT')) return;
  st.marginTimer = setTimeout(async () => {
    const r = await getMargin(priced.map((l) => ({ key: l.key, qty: l.lots * l.lot, side: l.side })));
    if (key !== st.marginKey || !r) return;
    st.margin = r.error ? { error: r.error } : { value: Number.isFinite(r.final) ? r.final : r.required, partial: priced.length < live.length };
    renderStats(st.stats, A.firstExpiry(live) || (st.chain && st.chain.expiry));
    renderSize();
  }, 600);
}
function renderLegs(list, spot, now) {
  const ch = st.chain, strikes = ch ? ch.strikes.map((r) => r.k).sort((a, b) => a - b) : [];
  // One expiry for every leg: name it once in the header and drop the column, so the table fits beside the side panel.
  const oneExp = list.length > 0 && list.every((l) => l.expiry === list[0].expiry);
  $('#st-legs-n').textContent = list.length ? `${list.length} ${list.length === 1 ? 'leg' : 'legs'}${oneExp ? ', expiry ' + fExpShort(list[0].expiry) : ''}` : '';
  const rows = list.map((l, i) => {
    const q = A.legQty(l), opt = l.type !== 'FUT', T = Math.max(0, A.yearsLeft(l.expiry, now));
    const delta = opt ? q * A.bsGreeks(spot, l.k, T, Math.max(0.5, l.iv || 15) / 100, l.type === 'CE').delta : q;
    const pnl = Number.isFinite(l.ltp) ? q * (l.ltp - l.price) : NaN;
    const ks = ch && l.expiry === ch.expiry ? strikes : [l.k];
    const kSel = opt ? `<select data-f="k" aria-label="Strike">${ks.map((k) => `<option value="${k}"${k === l.k ? ' selected' : ''}>${k0(k)}</option>`).join('')}</select>` : '<span class="note">–</span>';
    return `<tr data-i="${i}">
      <td><button class="side ${l.side > 0 ? 'buy' : 'sell'}" data-f="side" title="Switch between buy and sell">${l.side > 0 ? 'Buy' : 'Sell'}</button></td>
      <td><select data-f="type" aria-label="Type">${['CE', 'PE', 'FUT'].map((x) => `<option${x === l.type ? ' selected' : ''}>${x}</option>`).join('')}</select></td>
      <td>${kSel}</td>
      ${oneExp ? '' : `<td class="nowrap">${esc(fExpShort(l.expiry))}</td>`}
      <td class="num"><input data-f="lots" class="num" type="number" min="0" step="1" value="${l.lots}" aria-label="Lots"></td>
      <td class="num"><input data-f="price" class="num" type="number" min="0" step="0.05" value="${l.price}" aria-label="Entry price"></td>
      <td class="num">${px(l.ltp)}</td>
      <td class="num">${opt && l.iv ? l.iv.toFixed(1) : '–'}</td>
      <td class="num">${signed(delta, 1)}</td>
      <td class="num ${cls(Math.round(pnl))}">${rs(pnl, true)}</td>
      <td><button class="x" data-f="del" aria-label="Remove leg">×</button></td></tr>`;
  });
  table('#st-legs', ['Side', 'Type', 'Strike', ...(oneExp ? [] : ['Expiry']), ['Lots', 'num'], ['Entry ₹', 'num'], ['Last', 'num'], ['IV %', 'num'], ['Delta', 'num'], ['P&L', 'num'], ''], rows, 'No legs. Pick a ready-made strategy above or add a leg.');
}
function renderSize() {
  const live = legs().filter((l) => l.lots > 0), stats = st.stats;
  const out = $('#sz-out'), btn = $('#sz-apply');
  if (!live.length || !stats) { out.innerHTML = '<p class="empty">Build a strategy to size it.</p>'; btn.disabled = true; st.size = null; return; }
  const base = live.reduce((g, l) => gcd(g, l.lots), 0) || 1;
  const lossBase = !stats.lossUnlimited && stats.maxLoss < 0 ? -stats.maxLoss / base : NaN;
  const stop = D.stop > 0 ? D.stop : NaN, useStop = Number.isFinite(stop) && !(stop > lossBase);
  const lossPerLot = useStop ? stop : lossBase;
  const allLong = live.every((l) => l.side > 0 && l.type !== 'FUT');
  const marginBase = allLong ? live.reduce((a, l) => a + A.legQty(l) * l.price, 0) / base : st.margin && Number.isFinite(st.margin.value) ? st.margin.value / base : NaN;
  const s = A.sizeLots({ capital: D.cap, riskPct: D.risk, lossPerLot, marginPerLot: marginBase });
  st.size = { ...s, base };
  const perLeg = live.every((l) => l.lots === base);
  btn.disabled = !(s.lots > 0) || !Number.isFinite(lossPerLot);
  $('#sz-stop-l').classList.toggle('need', stats.lossUnlimited && !(D.stop > 0));
  out.innerHTML = kv([
    ['Risk budget', `${rs(s.budget)} (${D.risk}% of ${short(D.cap)})`],
    ['Loss per unit', Number.isFinite(lossPerLot) ? `${rs(lossPerLot)} ${useStop ? '(your stop)' : '(max loss)'}` : 'Unlimited: set a stop-loss', Number.isFinite(lossPerLot) ? '' : 'warn', perLeg ? 'One lot of each leg' : 'One unit of the legs at their ratio'],
    ['Margin per unit', Number.isFinite(marginBase) ? rs(marginBase) : 'Unknown', '', allLong ? 'Premium paid' : 'From Upstox when connected'],
    ['Allowed by risk', Number.isFinite(lossPerLot) && Number.isFinite(s.byRisk) ? String(s.byRisk) : '–'],
    ['Allowed by capital', Number.isFinite(s.byMargin) ? String(s.byMargin) : '–'],
    ['Suggested size', Number.isFinite(lossPerLot) ? (perLeg ? `${s.lots} ${s.lots === 1 ? 'lot' : 'lots'} per leg` : `${s.lots}× the legs`) : '–', s.lots > 0 && Number.isFinite(lossPerLot) ? 'strong' : 'warn', s.limit ? `Limited by ${s.limit === 'risk' ? 'the risk budget' : 'capital and margin'}` : ''],
  ]);
}

// =====================================================================================================
// Volatility
// =====================================================================================================
const vo = { exp: '', strike: null, sweep: null };
let emChart, sdChart, smileChart, termChart, histChart, voMark;
function buildVolView() {
  voMark = symbolPicker('#vo-idx', '#vo-sym', D.voSym, (v) => { if (v === D.voSym) return; D.voSym = v; vo.exp = ''; vo.strike = null; save(); refreshVol(); });
  $('#vo-exp').addEventListener('change', (e) => { vo.exp = e.target.value; vo.strike = null; refreshVol(); });
  $('#vo-strike').addEventListener('change', (e) => { vo.strike = +e.target.value; refreshVol(); });
  segSet('#vo-scan-sort', 's', D.scanSort, (v) => { D.scanSort = v; save(); renderScan(); });
  $('#vo-scan').addEventListener('click', (e) => {
    const r = e.target.closest('[data-sym]'); if (!r) return;
    D.voSym = r.dataset.sym; vo.exp = ''; vo.strike = null; save(); voMark(D.voSym); refreshVol();
    $('#v-vol').scrollIntoView({ behavior: 'smooth' });
  });
  const ivF = (v) => v.toFixed(1) + '%';
  emChart = lineChart('#vo-chart', { label: 'Price today against the expected move', x: 'time', yFmt: (v) => F(v, 0), tipFmt: (v) => F(v, 2) });
  sdChart = lineChart('#vo-straddle', { label: 'At-the-money straddle through today', x: 'time', yFmt: (v) => '₹' + F(v, Math.abs(v) >= 100 ? 0 : 2), tipFmt: (v) => '₹' + F(v, 2) });
  smileChart = lineChart('#vo-smile', { label: 'Implied volatility by strike', x: 'num', yFmt: ivF, xFmt: (v) => F(v, 0) });
  termChart = lineChart('#vo-term', { label: 'At-the-money IV by expiry', x: 'num', yFmt: ivF });
  histChart = lineChart('#vo-hist', { label: 'Implied and realised volatility history', x: 'date', yFmt: ivF });
}
const refreshVol = once('vol', async () => {
  const sym = D.voSym, exp = vo.exp, strike = vo.strike;
  voMark(sym);
  const slow = state.live ? 120000 : 15000;
  const [ch, sd, term, vol, sw, candles] = await Promise.all([
    getOptions(sym, exp || undefined),
    getStraddle(sym, exp || undefined, strike),
    memoized('term:' + sym, slow, () => getTerm(sym)),
    memoized('vol:' + sym, state.live ? 600000 : 60000, () => getVol(sym)),
    getSweep(),
    getIndexCandles(sym, '5m').catch(() => ({ candles: [] })),
  ]);
  if (sym !== D.voSym || exp !== vo.exp || strike !== vo.strike) { setTimeout(refreshVol, 0); return; }
  vo.sweep = ok(sw) ? sw : null;
  renderVol({ sym, ch, sd, term, vol, candles: A.lastSession(candles.candles || [], 1) });
  renderScan();
});
function renderVol({ sym, ch, sd, term, vol, candles }) {
  const name = nameOf(sym);
  $('#vo-title').textContent = `${name} volatility`;
  if (!hasChain(ch)) {
    const why = (ch && ch.reason) || 'Option chain unavailable.';
    $('#vo-figs').innerHTML = ''; $('#vo-em').innerHTML = `<p class="empty">${esc(why)}</p>`;
    for (const c of [emChart, sdChart, smileChart, termChart, histChart]) c.set({ empty: why });
    $('#vo-rank').innerHTML = ''; $('#vo-src').hidden = true;
    return;
  }
  fillSelect('#vo-exp', (ch.expiries && ch.expiries.length ? ch.expiries : [ch.expiry]).map((e) => [e, fExp(e)]), ch.expiry);
  srcTag('#vo-src', ch.source);
  const a = A.atmStats(ch), sn = snapOf(sym), spot = a ? a.spot : sn && sn.price, iv = a && a.iv > 0 ? a.iv : NaN;
  const prev = sn && sn.prevClose > 0 ? sn.prevClose : spot, days = a ? a.days : 0;
  const dayMove = Number.isFinite(iv) ? prev * (iv / 100) / Math.sqrt(252) : NaN, expMove = Number.isFinite(iv) ? A.expectedMove(spot, iv, days) : NaN;
  // IV now for the rank: the at-the-money IV of the first expiry at least a week away, as recorded each day
  const tp = ok(term) ? term.points || [] : [], ivNow = (tp.find((p) => p.days >= 7) || tp[tp.length - 1] || {}).iv || iv;
  const hist = ok(vol) ? (vol.hist || []).filter((d) => d[0] !== vol.session) : [], rk = A.ivRank(hist.map((d) => d[1]), ivNow);
  const vix = ok(vol) ? vol.vix || [] : [], vixNow = C.S.idxSnaps.VIX ? C.S.idxSnaps.VIX.price : vix.length ? vix[vix.length - 1][1] : NaN;
  const vr = vix.length > 20 ? A.ivRank(vix.slice(0, -1).map((d) => d[1]), vixNow) : null;
  const daily = dailyOf(sym), closes = daily.map((c) => c[4]), hv = A.histVol(closes, 20);
  const enough = rk && rk.n >= 10, rank = vr || (enough ? rk : null);
  $('#vo-figs').innerHTML = [
    fig(name, F(spot), sn ? P(sn.pct) : '', sn ? cls(sn.pct) : ''),
    fig('ATM IV', pct1(iv), a ? `strike ${k0(a.k)}, ${fExpShort(ch.expiry)}` : ''),
    rank ? fig(vr ? 'VIX rank' : 'IV rank', rank.rank.toFixed(0), `${rank.pct.toFixed(0)}th percentile`) : fig('IV ÷ HV', Number.isFinite(hv) && ivNow ? (ivNow / hv).toFixed(2) : '–', `HV 20 days ${pct1(hv)}`),
    fig('1σ to expiry', Number.isFinite(expMove) ? `±${F(expMove, 0)}` : '–', Number.isFinite(expMove) ? `±${(expMove / spot * 100).toFixed(1)}%, ${days < 1 ? 'today' : F(days, 1) + ' days'}` : ''),
  ].join('');
  // expected move: today's price path against the one-sigma lines
  const path = candles.map((c) => [c[0] + 300000, c[4]]);
  emChart.set({
    series: [{ name, pts: path, color: 'var(--s1)' }],
    hlines: Number.isFinite(dayMove) ? [
      { y: prev, label: 'Previous close', color: 'var(--axis)' },
      { y: prev + dayMove, label: '+1σ today', color: 'var(--s2)' }, { y: prev - dayMove, label: '−1σ today', color: 'var(--s2)' },
      ...(days <= 10 && Number.isFinite(expMove) ? [{ y: spot + expMove, label: '+1σ to expiry', color: 'var(--s3)' }, { y: spot - expMove, label: '−1σ to expiry', color: 'var(--s3)' }] : []),
    ] : [],
    empty: 'No price data for today yet.',
  });
  $('#vo-em-h').textContent = `Expected move, ${fExpShort(ch.expiry)} expiry`;
  $('#vo-em').innerHTML = a ? kv([
    ['At-the-money strike', k0(a.k)],
    ['Straddle', `₹${px(a.straddle)} (${(a.straddle / spot * 100).toFixed(2)}% of spot)`, '', 'Call plus put at the at-the-money strike'],
    ['Straddle breakevens', `${F(a.k - a.straddle, 0)} – ${F(a.k + a.straddle, 0)}`, '', 'A straddle bought now profits at expiry outside this range'],
    ['1σ today', Number.isFinite(dayMove) ? `${F(prev - dayMove, 0)} – ${F(prev + dayMove, 0)} (±${(dayMove / prev * 100).toFixed(2)}%)` : '–', '', 'One session at the at-the-money IV, from the previous close'],
    ['1σ to expiry', Number.isFinite(expMove) ? `${F(spot - expMove, 0)} – ${F(spot + expMove, 0)}` : '–', '', 'About two chances in three of ending inside, under the model'],
    ['2σ to expiry', Number.isFinite(expMove) ? `${F(spot - 2 * expMove, 0)} – ${F(spot + 2 * expMove, 0)}` : '–', '', 'About 95% under the model; real markets have fatter tails'],
    ['Time to expiry', days < 1 ? `${F(days * 24, 1)} hours` : `${F(days, 1)} days`],
  ]) : '<p class="empty">No at-the-money strike.</p>';
  // straddle through the day
  if (ok(sd)) {
    fillSelect('#vo-strike', (sd.strikes || []).map((k) => [k, k === sd.atm ? `${k0(k)} (ATM)` : k0(k)]), sd.strike);
    const p = sd.pts || [], str = p.map((x) => [x[0] + 300000, x[1] + x[2]]);
    sdChart.set({
      series: [{ name: 'Straddle', pts: str, color: 'var(--s1)', width: 2.25 }, { name: 'Call', pts: p.map((x) => [x[0] + 300000, x[1]]), color: 'var(--s2)', width: 1.5 }, { name: 'Put', pts: p.map((x) => [x[0] + 300000, x[2]]), color: 'var(--s3)', width: 1.5 }],
      empty: sd.source === 'recorded' || !p.length ? 'The server records this strike from when it starts; check back in a few minutes.' : 'No data yet.',
    });
    legend('#vo-straddle', [['Straddle', 'var(--s1)'], ['Call', 'var(--s2)'], ['Put', 'var(--s3)']]);
    if (str.length) {
      const o = str[0][1], l = str[str.length - 1][1], lo = Math.min(...str.map((x) => x[1])), hi = Math.max(...str.map((x) => x[1]));
      $('#vo-sd-n').textContent = `opened ₹${px(o)}, now ₹${px(l)} (${P((l / o - 1) * 100)}), range ₹${px(lo)}–₹${px(hi)}`;
    } else $('#vo-sd-n').textContent = '';
    $('#vo-sd-h').textContent = sd.strike === sd.atm ? 'ATM straddle today' : `${k0(sd.strike)} straddle today`;
  } else { sdChart.set({ empty: (sd && sd.reason) || 'Straddle unavailable.' }); $('#vo-sd-n').textContent = ''; }
  // smile
  const sm = A.ivSmile(ch);
  if (sm) {
    const near = (pts) => pts.filter(([k]) => Math.abs(k / sm.spot - 1) <= (isIndex(sym) ? 0.06 : 0.15));
    smileChart.set({ series: [{ name: 'Calls', pts: near(sm.calls), color: 'var(--s1)' }, { name: 'Puts', pts: near(sm.puts), color: 'var(--s2)' }], vlines: [{ x: sm.spot, label: 'Spot', color: 'var(--accent)' }] });
    legend('#vo-smile', [['Calls', 'var(--s1)'], ['Puts', 'var(--s2)']]);
    $('#vo-smile-n').textContent = Number.isFinite(sm.rr25) ? `25Δ put − call ${signed(sm.rr25, 1)} pts` : '';
  } else smileChart.set({ empty: 'No IV in this chain.' });
  // term structure
  if (tp.length) {
    const byDays = new Map(tp.map((p) => [p.days, p]));
    termChart.xFmt = (v) => (byDays.has(v) ? fExpShort(byDays.get(v).expiry) : `${Math.round(v)}d`);
    termChart.set({ series: [{ name: 'ATM IV', pts: tp.filter((p) => p.iv > 0).map((p) => [p.days, p.iv]), color: 'var(--s1)', dots: true }] });
    const f0 = tp[0], f1 = tp.find((p) => p.days >= 20) || tp[tp.length - 1];
    $('#vo-term-n').textContent = tp.length < 2 ? '' : f0.iv > f1.iv + 0.5 ? 'Inverted: near-term IV above later expiries' : f1.iv > f0.iv + 0.5 ? 'Normal: IV rises with time' : 'Flat';
  } else { termChart.set({ empty: (term && term.reason) || 'Term structure unavailable.' }); $('#vo-term-n').textContent = ''; }
  // rank and history
  $('#vo-rank').innerHTML = kv([
    ['ATM IV, expiry a week or more away', pct1(ivNow)],
    enough ? ['IV rank', `${rk.rank.toFixed(0)} of 100`, rk.rank >= 70 ? 'down' : rk.rank <= 30 ? 'up' : '', `Over ${rk.n} recorded days: 0 is the lowest, 100 the highest`] : ['IV rank', `Needs 10+ recorded days (${hist.length} so far)`, 'muted'],
    enough ? ['IV percentile', `${rk.pct.toFixed(0)}%`, '', 'Share of recorded days with lower IV'] : null,
    enough ? ['Recorded range', `${rk.lo.toFixed(1)}% – ${rk.hi.toFixed(1)}%`] : null,
    ['HV 20 days', pct1(hv), '', 'Annualised volatility of the last 20 daily closes'],
    ['IV ÷ HV', Number.isFinite(hv) && ivNow ? (ivNow / hv).toFixed(2) : '–', '', 'Above 1: options price more movement than the stock has shown lately'],
    vr ? ['India VIX', F(vixNow), '', '30-day expected volatility of Nifty'] : null,
    vr ? ['VIX rank, 1 year', `${vr.rank.toFixed(0)} of 100`, vr.rank >= 70 ? 'down' : vr.rank <= 30 ? 'up' : ''] : null,
    vr ? ['VIX percentile, 1 year', `${vr.pct.toFixed(0)}%`] : null,
  ]);
  $('#vo-rank-n').textContent = hist.length ? `recorded since ${fD.format(istMs(hist[0][0]))}` : 'recording starts with the server';
  const hvPts = A.hvSeries(closes, 20).map((v, i) => [daily[i + 20] ? daily[i + 20][0] : NaN, v]).filter((p) => Number.isFinite(p[0]));
  const series = [
    vix.length ? { name: 'India VIX', pts: vix.map((d) => [istMs(d[0]), d[1]]), color: 'var(--s1)' } : null,
    hist.length ? { name: 'ATM IV', pts: hist.map((d) => [istMs(d[0]), d[1]]), color: vix.length ? 'var(--s3)' : 'var(--s1)' } : null,
    hvPts.length ? { name: 'HV 20', pts: hvPts, color: 'var(--s2)' } : null,
  ].filter(Boolean);
  histChart.set({ series, empty: 'History builds up as the server records each day.' });
  legend('#vo-hist', series.map((s) => [s.name, s.color]));
}
function renderScan() {
  const sw = vo.sweep, atm = sw ? sw.atm || {} : {};
  const rows = Object.entries(atm).filter(([s, x]) => !isIndex(s) && x.iv > 0).map(([s, x]) => {
    const hv = A.histVol(dailyOf(s).map((c) => c[4]), 20);
    return { s, ...x, hv, ivhv: hv > 0 ? x.iv / hv : NaN, ranked: Number.isFinite(x.rank) && x.n >= 20 };
  });
  const byRank = rows.length > 0 && rows.filter((r) => r.ranked).length >= rows.length / 2, dir = D.scanSort === 'cheap' ? 1 : -1;
  const key = (r) => (byRank ? (r.ranked ? r.rank : NaN) : r.ivhv);
  rows.sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (!Number.isFinite(ka)) return Number.isFinite(kb) ? 1 : 0;
    if (!Number.isFinite(kb)) return -1;
    return dir * (ka - kb);
  });
  $('#vo-scan-n').textContent = sw ? `${sw.done || 0} of ${sw.total || 0} chains checked, by ${byRank ? 'IV rank' : 'IV ÷ HV'}` : '';
  table('#vo-scan', ['Stock', ['ATM IV', 'num'], ['IV rank', 'num'], ['IV ÷ HV', 'num'], ['Straddle', 'num'], 'Expiry'], rows.slice(0, 30).map((r) => `<tr data-sym="${esc(r.s)}" class="click" tabindex="0">
    <td><b>${esc(r.s)}</b></td><td class="num">${r.iv.toFixed(1)}%</td><td class="num">${r.ranked ? r.rank.toFixed(0) : '–'}</td>
    <td class="num ${r.ivhv > 1.3 ? 'down' : r.ivhv < 0.8 ? 'up' : ''}">${Number.isFinite(r.ivhv) ? r.ivhv.toFixed(2) : '–'}</td>
    <td class="num">${Number.isFinite(r.straddle) && r.spot ? (r.straddle / r.spot * 100).toFixed(1) + '%' : '–'}</td><td class="nowrap">${esc(fExpShort(r.expiry))}</td></tr>`),
  sw ? 'The sweep has not reached any stocks yet.' : 'The option sweep is not running.');
}

// =====================================================================================================
// OI & futures
// =====================================================================================================
const oi = { ch: null, err: '', hist: null, fut: null, part: null, sweep: null };
let pcrChart, totChart, partChart, oiMark;
function buildOiView() {
  oiMark = symbolPicker('#oi-idx', null, D.oiSym, (v) => { if (v === D.oiSym) return; D.oiSym = v; save(); refreshOi(); });
  segSet('#oi-win', 'w', D.oiWin, (v) => { D.oiWin = v; save(); renderOi(); });
  segSet('#oi-sp-f', 'f', D.spF, (v) => { D.spF = v; save(); renderSpurts(); });
  $('#oi-ua').addEventListener('click', (e) => { const r = e.target.closest('[data-chain]'); if (r) C.showChain(r.dataset.chain, r.dataset.exp); });
  $('#oi-sp').addEventListener('click', (e) => { const r = e.target.closest('[data-sym]'); if (r) C.openModal(r.dataset.sym); });
  pcrChart = lineChart('#oi-pcr', { label: 'Put-call ratio through the session', x: 'time', yFmt: (v) => v.toFixed(2) });
  totChart = lineChart('#oi-tot', { label: 'Total call and put open interest', x: 'time', yFmt: (v) => short(v, false) });
  partChart = lineChart('#oi-part', { label: 'Long share of index futures by participant', x: 'date', yFmt: (v) => v.toFixed(0) + '%' });
}
const refreshOi = once('oi', async () => {
  const sym = D.oiSym;
  oiMark(sym);
  const [ch, hist, fut, part, sw] = await Promise.all([
    getOptions(sym), getOiHistory(sym), getFutures(),
    memoized('participants', state.live ? 600000 : 60000, () => getParticipants()), getSweep(),
  ]);
  if (sym !== D.oiSym) { setTimeout(refreshOi, 0); return; }
  Object.assign(oi, { ch: hasChain(ch) ? ch : null, err: (ch && ch.reason) || '', hist: ok(hist) ? hist : null, fut: ok(fut) ? fut : null, part: ok(part) ? part : null, sweep: ok(sw) ? sw : null });
  renderOi();
});
// OI change by strike over the chosen window. "Since yesterday" is the chain's own change; the shorter windows come
// from the recorder's snapshots (the latest against the one at the start of the window).
function oiChange(ch, rows) {
  if (D.oiWin === 'day') return { ce: rows.map((r) => r.ceChg), pe: rows.map((r) => r.peChg), note: 'Against yesterday\'s close, from the option chain.' };
  const snaps = (oi.hist && oi.hist.snaps || []).filter((s) => s.exp === ch.expiry);
  if (snaps.length < 2) return { ce: [], pe: [], note: 'The shorter windows use the server\'s snapshots of this chain, which start when the server does.' };
  const last = snaps[snaps.length - 1], want = D.oiWin === 'open' ? snaps[0].t : last.t - +D.oiWin * 60000;
  let base = snaps[0];
  for (const s of snaps) if (s.t <= want) base = s;
  const at = (s, k, p) => { const j = s.k.indexOf(k); return j >= 0 ? s[p + 'OI'][j] : NaN; };
  const late = base.t > want + 120000;
  return {
    ce: rows.map((r) => at(last, r.k, 'ce') - at(base, r.k, 'ce')), pe: rows.map((r) => at(last, r.k, 'pe') - at(base, r.k, 'pe')),
    note: `From ${fT.format(base.t)} to ${fT.format(last.t)} IST${late ? ' (recording started after the window began)' : ''}.`,
  };
}
function renderOi() {
  const sym = D.oiSym, name = nameOf(sym), ch = oi.ch, sn = snapOf(sym);
  $('#oi-title').textContent = `${name} open interest and futures`;
  const snaps = oi.hist ? oi.hist.snaps || [] : [];
  if (!ch) {
    for (const id of ['#oi-bars', '#oi-gex']) bars($(id), { cats: [], series: [], empty: oi.err || 'Option chain unavailable.' });
    $('#oi-figs').innerHTML = partFig(); $('#oi-gex-kv').innerHTML = ''; $('#oi-bars-n').textContent = ''; $('#oi-src2').hidden = true;
    $('#oi-expiry').innerHTML = ''; table('#oi-futs', [], [], oi.err || 'Option chain unavailable.'); $('#oi-exp-n').textContent = '';
  } else {
    const rows = [...ch.strikes].sort((a, b) => a.k - b.k), spot = ch.underlying > 0 ? ch.underlying : (sn || {}).price, ai = A.atmIndex(rows, spot);
    const win = rows.slice(Math.max(0, ai - 12), ai + 13), hiI = win.indexOf(rows[ai]), os = A.optionsSummary(ch), chg = oiChange(ch, win);
    srcTag('#oi-src2', ch.source);
    const unit = ch.source === 'nse' ? ' contracts' : '';
    const winName = { day: 'since yesterday', open: 'since the open', 60: 'in the last hour', 15: 'in the last 15 minutes' }[D.oiWin];
    $('#oi-chg-h').textContent = `Change in OI by strike, ${winName}`;
    bars($('#oi-bars'), {
      label: 'Change in open interest by strike', cats: chg.ce.length ? win.map((r) => k0(r.k)) : [], hi: hiI,
      series: [{ name: 'Calls', vals: chg.ce, color: 'var(--down)' }, { name: 'Puts', vals: chg.pe, color: 'var(--up)' }], empty: chg.note,
      tip: (i) => `${k0(win[i].k)}${i === hiI ? ' (at the money)' : ''}\nCalls ${qty(chg.ce[i], true)}${unit}, OI ${qty(win[i].ceOI)}\nPuts ${qty(chg.pe[i], true)}${unit}, OI ${qty(win[i].peOI)}`,
    });
    const best = (vals, side) => { let b = -1; vals.forEach((v, i) => { if ((side === 'ce' ? win[i].k >= spot : win[i].k <= spot) && Number.isFinite(v) && (b < 0 || v > vals[b])) b = i; }); return b >= 0 && vals[b] > 0 ? b : -1; };
    const bc = best(chg.ce, 'ce'), bp = best(chg.pe, 'pe');
    $('#oi-bars-n').textContent = chg.ce.length ? [chg.note, bc >= 0 ? `Most calls added at ${k0(win[bc].k)} (${qty(chg.ce[bc], true)}): resistance.` : '', bp >= 0 ? `Most puts added at ${k0(win[bp].k)} (${qty(chg.pe[bp], true)}): support.` : ''].filter(Boolean).join(' ') : '';
    // gamma
    const gx = A.gammaExposure(ch, { mult: ch.source === 'nse' ? ch.lot || lotFallback(sym) || 1 : 1 });
    if (gx) {
      const gw = gx.rows.filter((r) => win.some((w) => w.k === r.k)), gi = gw.findIndex((r) => r.k === rows[ai].k);
      bars($('#oi-gex'), { label: 'Net gamma exposure by strike', cats: gw.map((r) => k0(r.k)), hi: gi, series: [{ name: 'Net gamma', vals: gw.map((r) => r.net), color: 'var(--s1)' }], fmt: (v) => short(v),
        tip: (i) => `${k0(gw[i].k)}\nNet ${short(gw[i].net)} per 1% move\nCalls ${short(gw[i].call)}, puts ${short(gw[i].put)}` });
      $('#oi-gex-kv').innerHTML = kv([
        ['Total, ₹ per 1% move', short(gx.net), gx.net >= 0 ? 'up' : 'down', gx.net >= 0 ? 'Positive: dealer hedging tends to damp moves' : 'Negative: dealer hedging tends to speed moves up'],
        ['Flip level', gx.flip ? `${F(gx.flip, 0)} (${P((gx.flip / spot - 1) * 100)})` : 'Not within ±6%', '', 'Where total gamma changes sign, an estimate'],
        ['Call wall', gx.callWall ? k0(gx.callWall) : '–', '', 'Strike with the most call gamma'],
        ['Put wall', gx.putWall ? k0(gx.putWall) : '–', '', 'Strike with the most put gamma'],
      ]);
    }
    const pcr = os && Number.isFinite(os.pcr) ? os.pcr : NaN, first = snaps.find((s) => s.exp === ch.expiry);
    $('#oi-figs').innerHTML = [
      fig(name, F(spot), sn ? P(sn.pct) : '', sn ? cls(sn.pct) : ''),
      fig('Put-call ratio', Number.isFinite(pcr) ? pcr.toFixed(2) : '–', first ? `${first.pcr.toFixed(2)} at ${fT.format(first.t)}` : pcr > 1.2 ? 'puts heavy' : pcr < 0.7 ? 'calls heavy' : 'balanced'),
      os ? fig('Max pain', F(os.maxPain, 0), `${P((os.maxPain / spot - 1) * 100)} from spot`) : '',
      partFig(),
    ].join('');
    renderExpiry(ch, spot, os);
  }
  // through the session
  const sx = ch ? snaps.filter((s) => s.exp === ch.expiry) : snaps;
  const pcrs = sx.map((s) => s.pcr), nearOne = pcrs.length && Math.min(...pcrs) < 1.12 && Math.max(...pcrs) > 0.88;
  pcrChart.set({ series: [{ name: 'PCR', pts: sx.map((s) => [s.t, s.pcr]), color: 'var(--s1)' }], hlines: nearOne ? [{ y: 1, color: 'var(--axis)' }] : [], empty: 'Snapshots start when the server does.' });
  totChart.set({ series: [{ name: 'Call OI', pts: sx.map((s) => [s.t, s.ce]), color: 'var(--down)' }, { name: 'Put OI', pts: sx.map((s) => [s.t, s.pe]), color: 'var(--up)' }], empty: ' ' });
  // The panel holds two charts, so each gets a key: on a phone the end labels are dropped and nothing else names the line.
  legend('#oi-pcr', [['Put-call ratio', 'var(--s1)']]);
  legend('#oi-tot', [['Call OI', 'var(--down)'], ['Put OI', 'var(--up)']]);
  $('#oi-sess-n').textContent = sx.length ? `${sx.length} snapshots since ${fT.format(sx[0].t)} IST` : (oi.hist && oi.hist.error) || '';
  renderParticipants();
  renderSpurts();
  renderUnusual();
}
function renderExpiry(ch, spot, os) {
  const sym = D.oiSym, row = oi.fut && (oi.fut.rows || []).find((r) => r.sym === sym), cs = row ? row.contracts || [] : [], now = Date.now();
  const days = Math.max(0, (A.expiryTime(ch.expiry) - now) / DAY), near = cs[0], nearDays = near ? Math.max(0, (A.expiryTime(near.expiry) - now) / DAY) : NaN;
  const cy = near ? A.carry(near.ltp, spot, nearDays) : null, roll = cs.length > 1 ? A.rolloverPct(cs[0].oi, cs[1].oi, cs[2] && cs[2].oi) : NaN, a = A.atmStats(ch);
  $('#oi-exp-n').textContent = `options ${fExpShort(ch.expiry)}${near ? `, futures ${fExpShort(near.expiry)}` : ''}`;
  $('#oi-expiry').innerHTML = kv([
    ['Option expiry', days < 1 ? 'Today' : `${fExp(ch.expiry)}, ${F(days, 1)} days`],
    a ? ['ATM straddle', `₹${px(a.straddle)} at ${k0(a.k)}`] : null,
    os ? ['Max pain', `${F(os.maxPain, 0)} (${P((os.maxPain / spot - 1) * 100)})`, '', 'Strike where option buyers as a whole would lose the most at expiry'] : null,
    near ? ['Near future', `${F(near.ltp)} (${fExpShort(near.expiry)})`] : ['Futures', oi.fut ? 'No contract found' : 'Futures data unavailable', 'muted'],
    cy ? ['Basis', `${signed(cy.basis, 1)} (${signed(cy.basisPct, 2)}%)`, cy.basis >= 0 ? '' : 'down', 'Futures minus spot; a discount often means heavy shorting'] : null,
    cy && Number.isFinite(cy.annual) ? ['Cost of carry', `${cy.annual.toFixed(1)}% a year`, '', 'Basis annualised; near the interest rate is normal'] : null,
    Number.isFinite(roll) ? ['Rollover', `${roll.toFixed(1)}%`, '', 'Share of futures OI already in later months'] : null,
  ]);
  table('#oi-futs', ['Contract', ['Price', 'num'], ['Basis', 'num'], ['Carry a year', 'num'], ['OI', 'num']], cs.map((c) => {
    const d = Math.max(0, (A.expiryTime(c.expiry) - now) / DAY), x = A.carry(c.ltp, spot, d);
    return `<tr><td class="nowrap">${esc(fExpShort(c.expiry))}${c.main ? ' <span class="note">near</span>' : ''}</td><td class="num">${F(c.ltp)}</td><td class="num">${x ? signed(x.basis, 1) : '–'}</td><td class="num">${x && Number.isFinite(x.annual) ? x.annual.toFixed(1) + '%' : '–'}</td><td class="num">${qty(c.oi)}</td></tr>`;
  }), oi.fut ? 'No futures for this index.' : 'Futures data unavailable.');
}
const PART_COLS = [['FII', 'var(--s1)'], ['Pro', 'var(--s2)'], ['Client', 'var(--s3)']];
function partFig() {
  const days = oi.part ? oi.part.days || [] : [];
  if (!days.length) return '';
  const v = A.participantView(days[days.length - 1]).FII, p = days.length > 1 ? A.participantView(days[days.length - 2]).FII : null;
  return v ? fig('FII long, index futures', pct1(v.longPct), p ? `${signed(v.longPct - p.longPct, 1)} pts on the day` : fD.format(istMs(days[days.length - 1].date)), p ? cls(v.longPct - p.longPct) : '') : '';
}
function renderParticipants() {
  const pt = oi.part, days = pt ? pt.days || [] : [];
  srcTag('#oi-part-src', pt && days.length ? pt.source || 'nse' : null);
  if (!days.length) {
    partChart.set({ empty: pt && pt.error ? `NSE did not answer: ${pt.error}` : 'NSE publishes this each evening; it appears once the server has fetched it.' });
    table('#oi-part-t', [], [], 'No participant data yet.');
    $('#oi-part-n').textContent = '';
    return;
  }
  const views = days.map((d) => [d, A.participantView(d)]);
  partChart.set({ series: PART_COLS.map(([who, c]) => ({ name: who, color: c, pts: views.filter(([, v]) => v[who]).map(([d, v]) => [istMs(d.date), v[who].longPct]) })), hlines: [{ y: 50, color: 'var(--axis)' }] });
  legend('#oi-part', PART_COLS);
  const [ld, lv] = views[views.length - 1], pv = views.length > 1 ? views[views.length - 2][1] : {};
  $('#oi-part-n').textContent = `session of ${fD.format(istMs(ld.date))}, published in the evening`;
  table('#oi-part-t', ['Who', ['Long %', 'num'], ['Day', 'num'], ['Net futures', 'num'], ['Net calls', 'num'], ['Net puts', 'num']], ['FII', 'Pro', 'Client', 'DII'].filter((w) => lv[w]).map((w) => {
    const v = lv[w], d = pv[w] ? v.longPct - pv[w].longPct : NaN;
    return `<tr><td><b>${w}</b></td><td class="num">${pct1(v.longPct)}</td><td class="num ${cls(d)}">${signed(d, 1)}</td><td class="num ${cls(v.net)}">${qty(v.net, true)}</td><td class="num ${cls(v.callNet)}">${qty(v.callNet, true)}</td><td class="num ${cls(v.putNet)}">${qty(v.putNet, true)}</td></tr>`;
  }));
}
function renderSpurts() {
  const rows = oi.fut ? (oi.fut.rows || []).filter((r) => r.kind === 'stock') : [];
  const base = (r) => (D.oiWin === '15' ? r.oi15 : D.oiWin === '60' ? r.oi60 : r.prevOi);
  const list = rows.map((r) => {
    const sn = C.S.snaps[r.sym], pct = sn ? sn.pct : NaN, b = base(r), oc = b > 0 && r.oi > 0 ? (r.oi / b - 1) * 100 : NaN, bu = A.oiBuildup(pct, oc);
    const near = (r.contracts || [])[0], cy = near && sn ? A.carry(near.ltp, sn.price, Math.max(0, (A.expiryTime(near.expiry) - Date.now()) / DAY)) : null;
    return { ...r, pct, oc, bu, price: sn ? sn.price : r.spot, cy };
  }).filter((r) => Number.isFinite(r.oc) && (D.spF === 'all' || (r.bu && r.bu.key === D.spF))).sort((a, b) => Math.abs(b.oc) - Math.abs(a.oc));
  const winName = { day: 'yesterday\'s close', open: 'yesterday\'s close', 60: 'an hour ago', 15: '15 minutes ago' }[D.oiWin];
  $('#oi-sp-n').textContent = rows.length ? `futures OI against ${winName}, ${list.length} stocks` : '';
  table('#oi-sp', ['Stock', ['Price', 'num'], ['Change', 'num'], ['Futures OI', 'num'], ['OI change', 'num'], 'Build-up', ['Basis', 'num']], list.slice(0, 30).map((r) => `<tr data-sym="${esc(r.sym)}" class="click" tabindex="0">
    <td><b>${esc(r.sym)}</b></td><td class="num">${F(r.price)}</td><td class="num ${cls(r.pct)}">${P(r.pct)}</td><td class="num">${qty(r.oi)}</td>
    <td class="num ${cls(r.oc)}">${signed(r.oc, 1)}%</td><td>${r.bu ? `<span class="tag ${r.bu.dir > 0 ? 'bull' : 'bear'}">${esc(r.bu.label)}</span>` : '–'}</td>
    <td class="num">${r.cy ? signed(r.cy.basisPct, 2) + '%' : '–'}</td></tr>`),
  oi.fut ? (oi.fut.error || 'No stock futures match.') : 'Futures data unavailable.');
}
function renderUnusual() {
  const sw = oi.sweep, list = sw ? sw.unusual || [] : [];
  const srcName = sw && sw.source ? { upstox: 'Upstox', demo: 'simulated', nse: 'NSE' }[sw.source] || sw.source : '';
  $('#oi-ua-n').textContent = sw ? `${sw.done || 0} of ${sw.total || 0} chains checked${srcName ? ', ' + srcName : ''}` : '';
  table('#oi-ua', ['Contract', ['Last', 'num'], ['OI added', 'num'], ['Volume', 'num'], ['Traded', 'num'], 'Build-up', ['Score', 'num']], list.slice(0, 30).map((u) => `<tr data-chain="${esc(u.sym)}" data-exp="${esc(u.expiry || '')}" class="click" tabindex="0" data-tip="${esc(`${u.sym} ${k0(u.k)} ${u.side}, ${fExp(u.expiry)}\n${P(u.moneyness)} from spot\n${[u.jump ? 'OI jump' : '', u.spike ? 'volume spike' : ''].filter(Boolean).join(' and ')}\nClick for the option chain`)}">
    <td class="nowrap"><b>${esc(u.sym)}</b> ${k0(u.k)} <span class="${u.side === 'CE' ? 'down' : 'up'}">${u.side}</span> <span class="note">${esc(fExpShort(u.expiry))}</span></td>
    <td class="num">${px(u.ltp)} <span class="${cls(u.ltpChg)}">${Number.isFinite(u.ltpChg) && u.ltp - u.ltpChg > 0 ? P((u.ltpChg / (u.ltp - u.ltpChg)) * 100) : ''}</span></td>
    <td class="num">${Number.isFinite(u.oiPct) ? '+' + u.oiPct.toFixed(0) + '%' : '–'}</td><td class="num">${u.volX.toFixed(1)}× median</td><td class="num">${short(u.turnover)}</td>
    <td>${u.buildup ? esc(u.buildup) : '–'}</td><td class="num"><b>${u.score}</b></td></tr>`),
  sw ? 'Nothing unusual so far today.' : 'The option sweep is not running.');
}

// =====================================================================================================
// Positions and risk alerts
// =====================================================================================================
const ps = { data: null, risk: null, list: [] };
let psChart;
const PRODUCT = { D: 'Overnight', I: 'Intraday', CO: 'Cover', MTF: 'MTF' };
function buildPositionsView() {
  $('#ps-und').addEventListener('change', (e) => { D.psUnd = e.target.value; save(); renderPositionPayoff(); });
  $('#ps-open').addEventListener('click', openInBuilder);
  const kind = $('#ra-kind');
  const sync = () => { const spot = kind.value.startsWith('spot'); $('#ra-sym-l').hidden = !spot; $('#ra-sym').required = spot; $('#ra-val-l').textContent = spot ? 'Price' : 'P&L ₹'; };
  kind.addEventListener('change', sync); sync();
  $('#ra-list').innerHTML = [...indexIds(), ...[...C.fnoList()].sort()].map((s) => `<option value="${esc(s)}"></option>`).join('');
  $('#ra-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rule = { kind: kind.value, value: +$('#ra-val').value, sym: $('#ra-sym').value.trim().toUpperCase(), note: $('#ra-note').value.trim() };
    if (!Number.isFinite(rule.value)) return;
    try { await saveRiskAlert(rule); $('#ra-val').value = ''; $('#ra-note').value = ''; C.toast('Alert added.'); refreshPositions(); } catch (err) { C.toast(err.message, 'bad'); }
  });
  $('#ra-rules').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const r = (ps.risk && ps.risk.rules || []).find((x) => x.id === b.dataset.id); if (!r) return;
    try {
      if (b.dataset.act === 'del') await deleteRiskAlert(r.id);
      else await saveRiskAlert({ id: r.id, active: !r.active });
      refreshPositions();
    } catch (err) { C.toast(err.message, 'bad'); }
  });
  psChart = keep(new PayoffChart($('#ps-pay'), { label: 'Payoff of your positions', onHover: (h, e) => { if (!h) { C.S.hideTip(); return; } C.S.showTip(`At ${F(h.price, 0)} (${P((h.price / h.spot - 1) * 100)})\nAt expiry  ${rs(h.exp, true)}\nToday  ${rs(h.at, true)}`, e); } }));
  $('#ps-pay').dataset.ownTip = '';
}
const refreshPositions = once('positions', async () => {
  const [p, r] = await Promise.all([getPositions(), getRiskAlerts().catch((e) => ({ rules: [], error: e.message }))]);
  ps.data = ok(p) ? p : { connected: false, positions: [], spots: {}, reason: p && p.reason };
  ps.risk = r;
  if (r && r.local) await checkLocalAlerts();
  renderPositions();
});
// Open positions with IV implied from the last price and Greeks for the whole quantity.
function enrich(p, spots, now = Date.now()) {
  const m = p.meta || {}, spot = spots[m.underlying] ?? (snapOf(m.underlying) || {}).price;
  const out = { ...p, spot, iv: NaN, delta: NaN, theta: NaN };
  if (!p.qty) return out;
  if (m.kind === 'option' && spot > 0 && m.strike > 0) {
    const T = Math.max(1 / (365 * 24), A.yearsLeft(m.expiry, now)), iv = A.impliedVol(p.ltp, spot, m.strike, T, m.type === 'CE');
    const g = A.bsGreeks(spot, m.strike, T, Number.isFinite(iv) ? iv : 0.15, m.type === 'CE');
    Object.assign(out, { iv: iv * 100, delta: g.delta * p.qty, theta: g.theta * p.qty });
  } else if (m.kind === 'future' || m.kind === 'equity') Object.assign(out, { delta: p.qty, theta: 0 });
  return out;
}
function positionLegs(list, und) {
  return list.filter((p) => p.qty && p.meta && p.meta.underlying === und && ['option', 'future', 'equity'].includes(p.meta.kind)).map((p) => {
    const m = p.meta, opt = m.kind === 'option';
    return { type: opt ? m.type : 'FUT', side: p.qty > 0 ? 1 : -1, k: opt ? m.strike : null, expiry: m.kind === 'equity' ? null : m.expiry, lots: Math.abs(p.qty), lot: 1, price: p.avg, iv: Number.isFinite(p.iv) ? +p.iv.toFixed(2) : 15, key: p.key, ltp: p.ltp, unitLot: m.lot };
  });
}
function renderPositions() {
  const d = ps.data, now = Date.now(), list = (d.positions || []).map((p) => enrich(p, d.spots || {}, now));
  ps.list = list;
  const open = list.filter((p) => p.qty), closed = list.filter((p) => !p.qty);
  const total = list.reduce((a, p) => a + (p.pnl || 0), 0), real = list.reduce((a, p) => a + (p.realised || 0), 0), unreal = list.reduce((a, p) => a + (p.unrealised || 0), 0);
  const theta = open.reduce((a, p) => a + (Number.isFinite(p.theta) ? p.theta : 0), 0);
  const note = $('#ps-note');
  if (d.source === 'demo') { note.hidden = false; note.textContent = 'Sample positions on simulated prices. Run the server and connect Upstox to see your own. Read only: nothing is ever ordered from here.'; }
  else if (!d.connected) { note.hidden = false; note.innerHTML = d.canLogin ? 'Log in to Upstox to see your positions. <a href="upstox/login">Log in</a>' : esc(d.reason || 'Connect Upstox to see your positions: see “Get live data” at the bottom of the page.'); }
  else note.hidden = true;
  srcTag('#ps-src', d.connected ? d.source || 'upstox' : null);
  $('#ps-n').textContent = d.connected ? `${open.length} open, ${closed.length} closed${d.at && d.source !== 'demo' ? ', updated ' + fT.format(d.at) + ' IST' : ''}` : '';
  $('#ps-figs').innerHTML = d.connected ? [
    fig('P&L today', rs(total, true), '', cls(Math.round(total))),
    fig('Realised', rs(real, true), '', cls(Math.round(real))),
    fig('Unrealised', rs(unreal, true), '', cls(Math.round(unreal))),
    fig('Theta', `${rs(theta, true)}/day`, 'option positions', cls(Math.round(theta))),
  ].join('') : '';
  const sorted = [...open, ...closed];
  // "NIFTY 26750 CE 15 Dec" from the contract details when known; Upstox's own trading symbol otherwise.
  const instName = (p) => {
    const m = p.meta || {}, exp = m.expiry ? ` <span class="note">${esc(fExpShort(m.expiry))}</span>` : '';
    if (m.kind === 'option' && Number.isFinite(m.strike)) return `<b>${esc(`${m.underlying} ${m.strike} ${m.type}`)}</b>${exp}`;
    if (m.kind === 'future' && m.underlying) return `<b>${esc(`${m.underlying} FUT`)}</b>${exp}`;
    return `<b>${esc(p.symbol)}</b>`;
  };
  table('#ps-tbl', ['Instrument', 'Product', ['Qty', 'num'], ['Avg', 'num'], ['Last', 'num'], ['P&L', 'num'], ['IV', 'num'], ['Delta', 'num'], ['Theta/day', 'num']], sorted.map((p) => `<tr class="${p.qty ? '' : 'closed'}">
    <td class="nowrap">${instName(p)}</td><td>${esc(PRODUCT[p.product] || p.product || '')}</td><td class="num ${cls(p.qty)}">${p.qty ? F(p.qty, 0) : 'closed'}</td>
    <td class="num">${p.qty ? px(p.avg) : '–'}</td><td class="num">${p.qty ? px(p.ltp) : '–'}</td><td class="num ${cls(Math.round(p.pnl))}">${rs(p.pnl, true)}</td>
    <td class="num">${Number.isFinite(p.iv) ? p.iv.toFixed(1) + '%' : '–'}</td><td class="num">${Number.isFinite(p.delta) ? signed(p.delta, 0) : '–'}</td><td class="num ${cls(Math.round(p.theta))}">${Number.isFinite(p.theta) && p.theta ? rs(p.theta, true) : '–'}</td></tr>`)
    .concat(sorted.length ? [`<tr class="total"><td>Total</td><td></td><td></td><td></td><td></td><td class="num ${cls(Math.round(total))}">${rs(total, true)}</td><td></td><td></td><td class="num">${theta ? rs(theta, true) : ''}</td></tr>`] : []),
  d.connected ? 'No positions today.' : 'Not connected.');
  const unds = [...new Set(open.filter((p) => p.meta && p.meta.underlying).map((p) => p.meta.underlying))];
  if (!unds.includes(D.psUnd)) D.psUnd = unds[0] || '';
  fillSelect('#ps-und', unds.map((u) => [u, nameOf(u)]), D.psUnd);
  $('#ps-und').disabled = unds.length < 2;
  renderPositionPayoff();
  renderRisk(total);
}
function renderPositionPayoff() {
  const und = D.psUnd, list = ps.list || [], lg = positionLegs(list, und), now = Date.now();
  $('#ps-open').disabled = !lg.length;
  $('#ps-pay-h').textContent = und ? `Payoff, ${nameOf(und)}` : 'Payoff';
  if (!lg.length) { psChart.set({ empty: 'No open option or futures positions.' }); return; }
  const spot = (list.find((p) => p.meta && p.meta.underlying === und) || {}).spot;
  if (!(spot > 0)) { psChart.set({ empty: 'No price for the underlying yet.' }); return; }
  const exp = A.firstExpiry(lg);
  if (!exp) { psChart.set({ empty: 'Shares only: the payoff is a straight line.' }); return; }
  const ivs = lg.filter((l) => l.type !== 'FUT' && l.iv > 0).map((l) => l.iv).sort((a, b) => a - b), iv = ivs.length ? ivs[Math.floor(ivs.length / 2)] : 15;
  const days = Math.max(0, (A.expiryTime(exp) - now) / DAY), em = A.expectedMove(spot, iv, days), stats = A.strategyStats(lg, { spot, now, iv });
  const { lo, hi } = strategyRange(lg, spot, em);
  psChart.set({ ...A.payoffCurve(lg, { lo, hi, n: 240, t: now }), spot, breakevens: stats ? stats.breakevens : [], band: em ? { lo: spot - em, hi: spot + em } : null, tLabel: 'Today' });
}
function openInBuilder() {
  const und = D.psUnd, lg = positionLegs(ps.list || [], und);
  if (!lg.length) return;
  if (!isIndex(und) && !C.fnoList().has(und)) { C.toast(`${und} is not available in the Strategy builder.`); return; }
  const withLot = lg.find((l) => l.unitLot > 0), unit = withLot ? withLot.unitLot : D.stLot[und] || lotFallback(und) || 1, withExp = lg.find((l) => l.expiry);
  D.stSym = und; D.stExp = withExp ? withExp.expiry : '';
  setLegs(lg.map(({ unitLot, ...l }) => ({ ...l, lot: unit, lots: Math.max(1, Math.round(l.lots / unit)) })));
  location.hash = '#strategy';
}
function ruleText(r) {
  const what = { 'pnl-below': 'P&L at or below', 'pnl-above': 'P&L at or above', 'spot-below': `${r.sym} at or below`, 'spot-above': `${r.sym} at or above` }[r.kind] || r.kind;
  return `${what} ${r.kind.startsWith('pnl') ? rs(r.value, true) : F(r.value)}`;
}
function renderRisk(pnl) {
  const r = ps.risk || {}, rules = r.rules || [];
  $('#ra-n').textContent = r.local ? 'saved in this browser, checked while the page is open' : `checked every 10 s by the server${r.telegram ? ', sent to Telegram' : '; set up Telegram to get them on your phone'}`;
  $('#ra-rules').innerHTML = rules.length ? rules.map((x) => {
    const now = x.kind.startsWith('pnl') ? (Number.isFinite(r.pnl) ? r.pnl : pnl) : (snapOf(x.sym) || {}).price;
    return `<li class="${x.active ? '' : 'off'}"><div><b>${esc(ruleText(x))}</b>${x.note ? ` <span class="note">${esc(x.note)}</span>` : ''}
      <div class="note">${x.active ? 'Watching' : x.firedAt ? `Fired ${fT.format(x.firedAt)} IST` : 'Paused'}${Number.isFinite(now) ? `, now ${x.kind.startsWith('pnl') ? rs(now, true) : F(now)}` : ''}</div></div>
      <div class="ph-btns"><button class="btn sm" data-act="toggle" data-id="${esc(x.id)}">${x.active ? 'Pause' : 'Re-arm'}</button><button class="x" data-act="del" data-id="${esc(x.id)}" aria-label="Delete alert">×</button></div></li>`;
  }).join('') : '<li class="empty">No alerts yet. Add a daily stop or a target above.</li>';
}
// Without the server, the rules saved in this browser are checked here against the simulated positions.
async function checkLocalAlerts() {
  const rules = (ps.risk.rules || []).filter((x) => x.active), d = ps.data;
  if (!rules.length || !d) return;
  const pnl = (d.positions || []).reduce((a, p) => a + (p.pnl || 0), 0);
  for (const x of rules) {
    const v = x.kind.startsWith('pnl') ? pnl : (snapOf(x.sym) || {}).price;
    if (!Number.isFinite(v) || !(x.kind.endsWith('below') ? v <= x.value : v >= x.value)) continue;
    x.active = false; x.firedAt = Date.now();
    await saveRiskAlert({ id: x.id, active: false, firedAt: x.firedAt });
    const text = `${ruleText(x)} reached (now ${x.kind.startsWith('pnl') ? rs(v, true) : F(v)})${x.note ? ': ' + x.note : ''}`;
    C.toast(text); C.pushAlert(text, x.kind.endsWith('above') ? 1 : -1);
  }
}

// =====================================================================================================
// Journal
// =====================================================================================================
const jr = { trades: [], local: true, error: '', curve: [] };
let curveChart;
function buildJournalView() {
  segSet('#jr-range', 'r', D.jrRange, (v) => { D.jrRange = v; save(); renderJournal(); });
  segSet('#jr-by', 'b', D.jrBy, (v) => { D.jrBy = v; save(); renderJournal(); });
  $('#jr-setup').addEventListener('change', (e) => { D.jrSetup = e.target.value; save(); renderJournal(); });
  resetForm();
  $('#jr-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = (id) => { const v = $(id).value.trim(); return v === '' ? undefined : +v; };
    const t = { id: $('#jf-id').value || undefined, date: $('#jf-date').value, time: $('#jf-time').value, sym: $('#jf-sym').value.trim().toUpperCase(), setup: $('#jf-setup').value.trim(),
      side: $('#jf-side').value, qty: n('#jf-qty'), entry: n('#jf-entry'), exit: n('#jf-exit'), fees: n('#jf-fees'), notes: $('#jf-notes').value.trim() };
    const old = jr.trades.find((x) => x.id === t.id);
    if (old) { t.src = old.src === 'sample' ? '' : old.src || ''; if (Number.isFinite(old.pnl) && t.entry === old.entry && t.exit === old.exit && t.qty === old.qty) t.pnl = old.pnl; }
    try { await saveTrades([t]); C.toast(t.id ? 'Trade updated.' : 'Trade saved.'); resetForm(); refreshJournal(); } catch (err) { C.toast(err.message, 'bad'); }
  });
  $('#jf-cancel').addEventListener('click', resetForm);
  $('#jr-tbl').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const t = jr.trades.find((x) => x.id === b.dataset.id); if (!t) return;
    if (b.dataset.act === 'edit') { fillForm(t); $('#jr-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (!confirm(`Delete the ${t.sym} trade of ${t.date}?`)) return;
    try { await deleteTrade(t.id); refreshJournal(); } catch (err) { C.toast(err.message, 'bad'); }
  });
  $('#jr-note').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-clear-samples]')) return;
    for (const t of jr.trades.filter((x) => x.src === 'sample')) await deleteTrade(t.id);
    refreshJournal();
  });
  $('#jr-csv').addEventListener('click', exportCsv);
  $('#jr-import').addEventListener('click', importClosed);
  curveChart = keep(new LineChart($('#jr-curve'), {
    label: 'Cumulative P&L of the journal', x: 'date', yFmt: (v) => short(v),
    onHover: (h, e) => {
      if (!h) { C.S.hideTip(); return; }
      const c = jr.curve.find((p) => p[3] === h.x);
      C.S.showTip(c ? `${fD.format(h.x)}${c[2].time ? ', ' + c[2].time : ''}\n${c[2].sym}${c[2].setup ? ' · ' + c[2].setup : ''}\nTrade ${rs(c[2].net, true)}\nTotal ${rs(c[1], true)}` : h.label, e);
    },
  }));
  $('#jr-curve').dataset.ownTip = '';
}
function resetForm() {
  $('#jr-form').reset(); $('#jf-id').value = ''; $('#jf-date').value = today();
  $('#jr-form-h').textContent = 'Add a trade'; $('#jf-save').textContent = 'Save trade'; $('#jf-cancel').hidden = true;
}
function fillForm(t) {
  for (const [id, k] of [['#jf-date', 'date'], ['#jf-time', 'time'], ['#jf-sym', 'sym'], ['#jf-setup', 'setup'], ['#jf-side', 'side'], ['#jf-qty', 'qty'], ['#jf-entry', 'entry'], ['#jf-exit', 'exit'], ['#jf-fees', 'fees'], ['#jf-notes', 'notes'], ['#jf-id', 'id']]) $(id).value = t[k] ?? '';
  $('#jr-form-h').textContent = `Edit trade: ${t.sym}`; $('#jf-save').textContent = 'Save changes'; $('#jf-cancel').hidden = false;
}
const refreshJournal = once('journal', async () => {
  const j = await getJournal().catch((e) => ({ trades: [], error: e.message }));
  jr.trades = j.trades || []; jr.local = !!j.local; jr.error = j.error || '';
  renderJournal();
});
function inRange(t) {
  if (D.jrRange === '30') return t.date >= A.istDateKey(Date.now() - 30 * DAY);
  if (D.jrRange === 'month') return t.date.slice(0, 7) === today().slice(0, 7);
  return true;
}
function renderJournal() {
  const setups = [...new Set(jr.trades.map((t) => t.setup).filter(Boolean))].sort();
  if (D.jrSetup && !setups.includes(D.jrSetup)) D.jrSetup = '';
  fillSelect('#jr-setup', [['', 'All setups'], ...setups.map((s) => [s, s])], D.jrSetup);
  $('#jf-setups').innerHTML = [...new Set([...setups, 'Index pick', 'Stock pick', 'Order block', 'Breakout', 'Short strangle', 'Iron condor'])].map((s) => `<option value="${esc(s)}"></option>`).join('');
  const list = jr.trades.filter((t) => inRange(t) && (!D.jrSetup || t.setup === D.jrSetup));
  const s = A.journalStats(list), samples = jr.trades.some((t) => t.src === 'sample');
  const note = $('#jr-note');
  note.hidden = !(samples || jr.local || jr.error);
  note.innerHTML = [jr.error ? esc(jr.error) : '', samples ? 'Includes sample trades so the screen has something to show. <button class="btn sm" data-clear-samples>Remove the samples</button>' : '', jr.local ? 'Saved in this browser only; with the server running, trades are kept in a file next to it.' : ''].filter(Boolean).join(' ');
  $('#jr-figs').innerHTML = [
    fig('Net P&L', rs(s.net, true), `${s.n} trades`, cls(Math.round(s.net))),
    fig('Win rate', pct1(s.winRate), `${s.wins} won, ${s.losses} lost`),
    fig('Profit factor', s.profitFactor === Infinity ? 'No losses' : Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '–', 'gross wins ÷ gross losses'),
    fig('Expectancy', rs(s.expectancy, true), 'average per trade', cls(Math.round(s.expectancy))),
    fig('Max drawdown', s.maxDrawdown ? rs(-s.maxDrawdown, true) : '₹0', 'from a peak of the curve', s.maxDrawdown ? 'down' : ''),
  ].join('');
  // equity curve: one point per trade, at its date and time
  const seen = new Set();
  jr.curve = s.curve.map(([date, cum, t]) => { let x = istMs(date, /^\d{1,2}:\d{2}$/.test(t.time || '') ? t.time.padStart(5, '0') : '15:30'); while (seen.has(x)) x += 60000; seen.add(x); return [date, cum, t, x]; });
  curveChart.set({ series: jr.curve.length ? [{ name: 'Total P&L', pts: [[jr.curve[0][3] - 3600e3, 0], ...jr.curve.map((c) => [c[3], c[1]])], color: 'var(--s1)', dots: jr.curve.length <= 40 }] : [], zero: true, empty: 'No trades in this period.' });
  $('#jr-curve-n').textContent = s.n ? `average win ${rs(s.avgWin)}, average loss ${rs(Math.abs(s.avgLoss))}` : '';
  // what works
  const groups = D.jrBy === 'day' ? s.byDay : D.jrBy === 'hour' ? s.byHour : s.bySetup, mx = Math.max(1, ...groups.map((g) => Math.abs(g.net)));
  $('#jr-groups').innerHTML = groups.length ? groups.map((g) => `<div class="jg" data-tip="${esc(`${g.key}\n${g.n} trades, ${g.wins} won\nNet ${rs(g.net, true)}, ${rs(g.net / g.n, true)} a trade`)}">
    <span class="jg-k">${esc(g.key)}</span><span class="jg-bar"><i class="${g.net >= 0 ? 'pos' : 'neg'}" style="width:${(Math.abs(g.net) / mx * 50).toFixed(1)}%"></i></span>
    <b class="num ${cls(Math.round(g.net))}">${rs(g.net, true)}</b><span class="note">${g.n} · ${g.winRate.toFixed(0)}% won</span></div>`).join('') : '<p class="empty">No trades yet.</p>';
  // table, newest first
  const rows = [...list].sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || ''))).slice(0, 300);
  $('#jr-n').textContent = list.length > rows.length ? `latest ${rows.length} of ${list.length}` : `${list.length} ${list.length === 1 ? 'trade' : 'trades'}`;
  table('#jr-tbl', ['Date', 'Instrument', 'Setup', 'Side', ['Qty', 'num'], ['Entry', 'num'], ['Exit', 'num'], ['P&L', 'num'], 'Notes', ''], rows.map((t) => {
    const p = A.tradePnl(t);
    return `<tr><td class="nowrap">${esc(fD.format(istMs(t.date)))}${t.time ? ` <span class="note">${esc(t.time)}</span>` : ''}</td><td class="nowrap"><b>${esc(t.sym)}</b></td><td>${esc(t.setup || '')}</td>
      <td class="nowrap">${t.side === 'short' ? 'Sold first' : 'Bought first'}</td><td class="num">${Number.isFinite(t.qty) ? F(t.qty, 0) : '–'}</td><td class="num">${px(t.entry)}</td><td class="num">${px(t.exit)}</td>
      <td class="num ${cls(Math.round(p))}"><b>${rs(p, true)}</b></td><td class="notes">${esc(t.notes || '')}</td>
      <td class="nowrap"><button class="btn sm" data-act="edit" data-id="${esc(t.id)}">Edit</button><button class="x" data-act="del" data-id="${esc(t.id)}" aria-label="Delete trade">×</button></td></tr>`;
  }), 'No trades in this period. Add one with the form above.');
}
function exportCsv() {
  const q = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Date', 'Time', 'Instrument', 'Setup', 'Side', 'Quantity', 'Entry', 'Exit', 'Fees', 'P&L', 'Notes'];
  const sorted = [...jr.trades].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  const lines = [head.join(','), ...sorted.map((t) => { const p = A.tradePnl(t); return [t.date, t.time, t.sym, t.setup, t.side, t.qty, t.entry, t.exit, t.fees, Number.isFinite(p) ? p.toFixed(2) : '', t.notes].map(q).join(','); })];
  const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
  a.href = url; a.download = `market-radar-journal-${today()}.csv`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function importClosed() {
  const p = await getPositions();
  if (!ok(p) || !p.connected) { C.toast('Connect Upstox first: the import reads today\'s closed positions.'); return; }
  const day = today(), have = new Set(jr.trades.map((t) => t.id)), demo = p.source === 'demo';
  const trades = (p.positions || []).filter((x) => !x.qty && (x.realised || x.pnl)).map((x) => ({
    id: `up-${day}-${String(x.key).replace(/[^\w-]/g, '').slice(-24)}`, date: day, time: '', sym: x.symbol.replace(/\s*\(closed\)$/i, ''), setup: 'Imported',
    side: 'long', qty: x.buyQty || x.sellQty || undefined, entry: x.buyPrice || undefined, exit: x.sellPrice || undefined, pnl: x.realised || x.pnl, fees: 0,
    notes: demo ? 'Imported from the simulated positions' : 'Imported from Upstox (P&L before charges)', src: demo ? 'sample' : 'upstox',
  })).filter((t) => !have.has(t.id));
  if (!trades.length) { C.toast('No new closed positions to import today.'); return; }
  await saveTrades(trades);
  C.toast(`Imported ${trades.length} closed ${trades.length === 1 ? 'position' : 'positions'}. Add the setup and notes with Edit.`);
  refreshJournal();
}

// =====================================================================================================
export function initDesk(ctx) {
  C = ctx;
  for (const nav of $$('.subnav')) nav.innerHTML = (GROUPS[nav.dataset.group] || []).map(([v, t]) => `<a href="#${v}" data-sv="${v}">${esc(t)}</a>`).join('');
  buildStrategyView(); buildVolView(); buildOiView(); buildPositionsView(); buildJournalView();
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches && e.target.matches('tr.click')) e.target.click(); });
  const jobs = { strategy: refreshStrategy, vol: refreshVol, oi: refreshOi, positions: refreshPositions, journal: refreshJournal };
  return {
    refresh(view, fromTick = false) {
      if (view === 'journal' && fromTick) return undefined; // it changes only when you edit it
      return jobs[view] ? jobs[view]() : undefined;
    },
    redraw() { for (const c of charts) c.draw(); for (const el of $$('.bars')) drawBars(el); },
  };
}
