// News screen: the stocks moving Nifty 50 and Bank Nifty today (index points from each member's move), the stocks
// in today's market news with Claude's reading of the headlines, and each stock's price trend.
import * as A from './analytics.js';
import { $, $$, esc, fT, fD, cls, P, F, fig, srcTag } from './ui.js';
import { state, getNews } from './data.js';
import { sparkSVG } from './charts.js';

let C; // {S, U, openModal}
const N = { ix: 'NIFTY', tone: 'all', sort: 'impact', allMovers: false, open: new Set(), allMarket: false, data: null, names: {}, wcache: {}, busy: false };
const MOVER_IDX = [['NIFTY', 'Nifty 50'], ['BANKNIFTY', 'Bank Nifty']];
const TONE = { positive: ['Positive', 'pos'], negative: ['Negative', 'neg'], mixed: ['Mixed', 'mix'], neutral: ['Neutral', 'mix'] };
const signed = (x, d = 1) => (Number.isFinite(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) : '–');
const pts = (x) => `${signed(x, Math.abs(x) >= 100 ? 0 : 1)} pts`;
const shortName = (sym) => String(N.names[sym] || '').replace(/\s+(Limited|Ltd\.?)$/i, '').replace(/^The\s+/, '');
const dots = (k) => `<i class="dots" aria-hidden="true">${'●'.repeat(k)}${'○'.repeat(3 - k)}</i>`;
const strengthWord = (k) => ['', 'minor', 'notable', 'major'][k] || '';

export function initNews(ctx) {
  C = ctx;
  N.namesReady = fetch('stock-names.json').then((r) => (r.ok ? r.json() : {})).then((j) => { N.names = j || {}; }).catch(() => {});
  try { Object.assign(N, JSON.parse(localStorage.getItem('mr-news') || '{}')); } catch { /* storage unavailable */ }
  N.open = new Set();
  const ixs = MOVER_IDX.filter(([id]) => C.U.indices.some((x) => x.id === id && x.weights));
  if (!ixs.some(([id]) => id === N.ix) && ixs.length) N.ix = ixs[0][0];
  $('#nw-ix').innerHTML = ixs.map(([id, n]) => `<button data-v="${id}">${esc(n)}</button>`).join('');
  seg('#nw-ix', 'ix', renderMovers);
  seg('#nw-tone', 'tone', renderStocks);
  seg('#nw-sort', 'sort', renderStocks);
  const view = $('#v-news');
  view.addEventListener('click', (e) => {
    const s = e.target.closest('[data-sym]');
    if (s && !e.target.closest('a')) { C.openModal(s.dataset.sym); return; }
    const more = e.target.closest('[data-more]');
    if (more) { const k = more.dataset.more; if (N.open.has(k)) N.open.delete(k); else N.open.add(k); renderStocks(); return; }
    if (e.target.closest('#nw-mv-all')) { N.allMovers = !N.allMovers; save(); renderMovers(); return; }
    if (e.target.closest('#nw-mk-all')) { N.allMarket = !N.allMarket; renderMarket(); }
  });
  return { refresh, render };
}
function save() { try { localStorage.setItem('mr-news', JSON.stringify({ ix: N.ix, tone: N.tone, sort: N.sort, allMovers: N.allMovers })); } catch { /* ignore */ } }
function seg(sel, key, after) {
  const el = $(sel);
  const mark = () => $$('button', el).forEach((b) => { b.classList.toggle('on', b.dataset.v === N[key]); b.setAttribute('aria-pressed', b.dataset.v === N[key]); });
  mark();
  el.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; N[key] = b.dataset.v; save(); mark(); after(); });
}

async function refresh() {
  if (N.busy) return;
  N.busy = true;
  await N.namesReady;
  try { N.data = await getNews(N.names); } catch (e) { N.data = { unavailable: true, reason: e.message }; } finally { N.busy = false; }
  if (C.S.view === 'news') render();
}
export function render() {
  if (!C || !C.S.market) return;
  renderHead(); renderMovers(); renderStocks(); renderMarket();
}

// ---------- head ----------
function renderHead() {
  const d = N.data, figs = [];
  if (d && !d.unavailable) {
    const st = d.stocks || [], pos = st.filter((s) => s.tone === 'positive').length, neg = st.filter((s) => s.tone === 'negative').length;
    figs.push(fig('Headlines', String((d.items || []).length), d.since ? `since ${fT.format(d.since)} ${fD.format(d.since)}` : ''));
    figs.push(fig('Stocks in the news', String(st.length), d.reader && d.reader.read ? `${pos} positive, ${neg} negative` : 'not read yet'));
    const r = d.reader || {};
    let f = fig('Read by Claude', r.state === 'ready' || r.read ? `${r.read || 0} of ${(r.read || 0) + (r.unread || 0)}` : 'Off', r.demo ? 'sample readings' : r.state === 'ready' ? 'each headline once' : 'see note below');
    const u = r.usage;
    if (u && u.requests) { // token use since the server started, to keep an eye on the cost
      const k = (n) => `${F(n / 1000, n < 10000 ? 1 : 0)}k`;
      f = f.replace('<div>', `<div data-tip="${esc(`Since the server started: ${u.requests} ${u.requests === 1 ? 'request' : 'requests'} to Claude${r.model ? ` (${r.model})` : ''} for ${u.headlines} headlines; ${k(u.input + u.cacheRead + u.cacheWrite)} tokens in (${k(u.cacheRead)} from the cache), ${k(u.output)} out.`)}">`);
    }
    figs.push(f);
  }
  $('#nw-figs').innerHTML = figs.join('');
}

// ---------- index movers ----------
function weightsFor(id) {
  const m = C.S.market, ix = C.U.indices.find((x) => x.id === id);
  if (!m || !ix || !ix.weights) return null;
  const ic = (m.indices || {})[id] || [];
  const key = `${id}:${m.source}:${ic.length ? A.istDateKey(ic[ic.length - 1][0]) : ''}:${ic.length}`;
  if (!N.wcache[id] || N.wcache[id].key !== key) N.wcache[id] = { key, ...A.indexWeights(ic, m.stocks, ix.weights) };
  return N.wcache[id];
}
const newsBySym = () => new Map(((N.data && !N.data.unavailable && N.data.stocks) || []).map((s) => [s.sym, s]));
function toneMark(n) {
  if (!n || !n.tone) return '';
  const [word, c] = TONE[n.tone];
  return `<span class="tdot ${c}" title="${esc(`In the news: ${word.toLowerCase()}${n.reason ? '. ' + n.reason : ''}`)}" aria-label="In the news: ${esc(word.toLowerCase())}"></span>`;
}
function renderMovers() {
  const ix = C.U.indices.find((x) => x.id === N.ix), W = weightsFor(N.ix), m = C.S.market;
  const say = $('#nw-mv-say'), up = $('#nw-up'), down = $('#nw-down');
  if (!ix || !W) { say.textContent = 'Add member weights for this index in universe.json to see its movers.'; up.innerHTML = down.innerHTML = ''; return; }
  const mv = A.indexMovers((m.indices || {})[N.ix], C.S.snaps, W.weights);
  if (!mv || !mv.rows.length) { say.textContent = 'No prices for this index yet.'; up.innerHTML = down.innerHTML = ''; return; }
  const today = A.istDateKey(mv.t) === A.istDateKey(Date.now()), when = today ? 'today' : `on ${fD.format(mv.t)}`;
  const gain = mv.rows.filter((r) => r.pts > 0), loss = mv.rows.filter((r) => r.pts < 0).reverse();
  const top = (list, k) => list.slice(0, k).reduce((s, r) => s + r.pts, 0);
  const lead = (list) => (list[0] ? `, led by ${list[0].sym} (${pts(list[0].pts)})` : '');
  const verb = mv.chg >= 0 ? (today && A.marketStatus().open ? 'is up' : 'rose') : (today && A.marketStatus().open ? 'is down' : 'fell');
  say.innerHTML = `${esc(ix.name)} ${verb} <b class="${cls(mv.chg)}">${esc(F(Math.abs(mv.chg), 1))} points</b> (${esc(P(mv.pct))}) ${esc(when)}. `
    + `The five biggest gainers added ${esc(pts(top(gain, 5)))}${esc(lead(gain))}; the five biggest losers took ${esc(pts(top(loss, 5)))}${esc(lead(loss))}. `
    + `Together the ${mv.rows.length} members account for ${esc(pts(mv.est))} of the move.`
    + (m.source === 'demo' ? ' In this simulation the index and its stocks are drawn separately, so the points do not add up to the index\'s change.' : '');
  const news = newsBySym(), k = N.allMovers ? Infinity : 10;
  const mx = Math.max(...mv.rows.map((r) => Math.abs(r.pts)), 1e-9);
  const row = (r) => {
    const tr = A.stockTrend((m.stocks || {})[r.sym]) || {}, n = news.get(r.sym);
    const tip = `${r.sym}${shortName(r.sym) ? ' · ' + shortName(r.sym) : ''}\nWeight ${(r.w * 100).toFixed(1)}%\n${P(r.pct)} ${when}, ${pts(r.pts)}\n5 sessions ${P(tr.p5)}, 20 sessions ${P(tr.p20)}${n && n.tone ? `\nIn the news: ${n.tone}${n.reason ? '. ' + n.reason : ''}` : ''}`;
    return `<div class="mv" data-sym="${esc(r.sym)}" data-tip="${esc(tip)}" role="button" tabindex="0">
      <span class="mv-k"><b>${esc(r.sym)}</b>${toneMark(n)}</span>
      <span class="mv-bar"><i class="${r.pts >= 0 ? 'pos' : 'neg'}" style="width:${(Math.abs(r.pts) / mx * 100).toFixed(1)}%"></i></span>
      <b class="mv-p ${cls(r.pts)}">${esc(pts(r.pts))}</b><span class="mv-c ${cls(r.pct)}">${esc(P(r.pct))}</span></div>`;
  };
  up.innerHTML = gain.slice(0, k).map(row).join('') || '<p class="note">No member is adding points.</p>';
  down.innerHTML = loss.slice(0, k).map(row).join('') || '<p class="note">No member is taking points away.</p>';
  const btn = $('#nw-mv-all');
  btn.hidden = gain.length <= 10 && loss.length <= 10;
  btn.textContent = N.allMovers ? 'Show the top 10' : `Show all ${mv.rows.length}`;
  $('#nw-ix-n').textContent = W.fitted ? `Weights fitted to the last ${W.n} sessions` : `Weights as listed (${ix.weightsAsOf || 'approximate'})`;
  $('#nw-mv-how').textContent = `Points = the previous close of ${ix.name} × the stock's weight × its % move. NSE's exact weights are not in the free data, so the weights in universe.json are refitted each day to the last ${W.n || 90} daily moves of the index and its members${W.fitted ? ` (they explain ${(W.r2 * 100).toFixed(1)}% of its daily moves)` : '; the fit was not close enough, so the listed weights are used'}. Small differences from the index's own change come from rounding, delayed prices and changes in weights.`;
}

// ---------- stocks in the news ----------
function readerNote(d) {
  const r = (d && d.reader) || {};
  if (r.demo) return 'Sample headlines and readings, simulated so you can try this screen. Start the server to see real headlines.';
  if (r.state === 'ready' || r.state === 'starting') return r.unread ? `Claude is reading ${r.unread} new ${r.unread === 1 ? 'headline' : 'headlines'}; they show without a reading until then.` : '';
  return `${r.note || 'Claude reading is off.'} Until then, headlines show without a positive or negative reading.`;
}
const agreeTag = (tone, pct) => {
  if (!Number.isFinite(pct) || !['positive', 'negative'].includes(tone) || Math.abs(pct) < 0.3) return '';
  const withIt = (tone === 'positive') === (pct > 0);
  return `<span class="nw-agree ${withIt ? 'with' : 'against'}">${withIt ? 'Price moving with the news' : 'Price moving against the news'}</span>`;
};
function headline(it, sym) {
  const e = sym && it.read ? it.read.find((x) => x.symbol === sym) : null;
  const t = e ? TONE[e.tone] : null;
  const title = it.link ? `<a href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>` : `<span>${esc(it.title)}</span>`;
  return `<li>${t ? `<span class="tdot ${t[1]}" title="${esc(t[0])}${e.strength ? ', ' + strengthWord(e.strength) : ''}" aria-label="${esc(t[0])}"></span>` : '<span class="tdot none" aria-hidden="true"></span>'}${title} <span class="note">${esc(it.source || '')}${it.source ? ' · ' : ''}${esc(fT.format(it.at))}</span></li>`;
}
function renderStocks() {
  const d = N.data, list = $('#nw-list'), m = C.S.market;
  srcTag('#nw-src', d && !d.unavailable ? (d.source === 'demo' ? 'demo' : 'live') : null);
  const note = $('#nw-reader');
  if (!d) { list.innerHTML = '<p class="note">Loading headlines…</p>'; note.hidden = true; return; }
  if (d.unavailable) { list.innerHTML = `<p class="note">News did not load: ${esc(d.reason)}</p>`; note.hidden = true; return; }
  const nt = readerNote(d);
  note.hidden = !nt; note.textContent = nt;
  const byId = new Map((d.items || []).map((it) => [it.id, it]));
  let rows = (d.stocks || []).map((s) => ({ ...s, tr: A.stockTrend((m.stocks || {})[s.sym]) }));
  if (N.tone !== 'all') rows = rows.filter((r) => r.tone === N.tone);
  const mv = (r) => Math.abs(r.tr ? r.tr.pct : 0);
  rows.sort(N.sort === 'move' ? (a, b) => mv(b) - mv(a) : (a, b) => Math.abs(b.score) - Math.abs(a.score) || b.strength - a.strength || mv(b) - mv(a) || b.n - a.n);
  $('#nw-n').textContent = rows.length ? `${rows.length} ${rows.length === 1 ? 'stock' : 'stocks'}` : '';
  if (!rows.length) {
    const none = !(d.items || []).length;
    list.innerHTML = `<p class="note">${none ? (state.live ? 'No headlines yet. The server checks the news feeds every 10 minutes in market hours; the first check runs about 15 seconds after it starts.' : 'No headlines.') : N.tone === 'all' ? 'No headline names a stock in the list yet.' : `No stock has ${N.tone} news so far today.`}</p>`;
    return;
  }
  list.innerHTML = rows.slice(0, 60).map((r) => {
    const t = r.tone ? TONE[r.tone] : null, tr = r.tr || {}, items = r.items.map((id) => byId.get(id)).filter(Boolean).sort((a, b) => b.at - a.at);
    const open = N.open.has(r.sym), shown = open ? items : items.slice(0, 2);
    const cell = (k, v, c = '') => `<span><em>${esc(k)}</em><b class="${c}">${esc(v)}</b></span>`;
    const spark = tr.closes && tr.closes.length > 2 ? sparkSVG(tr.closes, 96, 30, tr.p20 >= 0 ? 'var(--up)' : 'var(--down)') : '';
    return `<article class="nw-row">
      <div class="nw-main">
        <div class="nw-top">
          <button class="nw-sym" data-sym="${esc(r.sym)}" title="Daily chart"><b>${esc(r.sym)}</b><span>${esc(shortName(r.sym))}</span></button>
          ${t ? `<span class="tone ${t[1]}" title="${esc(`${t[0]}, ${strengthWord(r.strength)}; score ${signed(r.score, 0)} from ${r.n} ${r.n === 1 ? 'headline' : 'headlines'}`)}">${esc(t[0])}${r.strength && r.tone !== 'neutral' ? ' ' + dots(r.strength) : ''}<span class="vh">, ${esc(strengthWord(r.strength))}</span></span>` : '<span class="tone none">Not read</span>'}
          ${agreeTag(r.tone, tr.pct)}
        </div>
        ${r.reason ? `<p class="nw-why">${esc(r.reason)}</p>` : ''}
        <ul class="nw-heads">${shown.map((it) => headline(it, r.sym)).join('')}</ul>
        ${items.length > 2 ? `<button class="linkish" data-more="${esc(r.sym)}">${open ? 'Fewer headlines' : `${items.length - 2} more ${items.length - 2 === 1 ? 'headline' : 'headlines'}`}</button>` : ''}
      </div>
      <div class="nw-trend" data-sym="${esc(r.sym)}" data-tip="${esc(`${r.sym}: last 20 sessions\nAgainst its 20-day average ${P(tr.vsSma20)}`)}">
        ${cell(A.istDateKey(tr.t || 0) === A.istDateKey(Date.now()) ? 'Today' : 'Last day', P(tr.pct), cls(tr.pct))}${cell('5 days', P(tr.p5), cls(tr.p5))}${cell('20 days', P(tr.p20), cls(tr.p20))}${cell('Volume', Number.isFinite(tr.rvol) && tr.rvol > 0 ? tr.rvol.toFixed(1) + '×' : '–')}
        <span class="nw-spark" aria-hidden="true">${spark}</span>
      </div>
    </article>`;
  }).join('');
}

// ---------- market-wide headlines ----------
function renderMarket() {
  const d = N.data, el = $('#nw-market'), btn = $('#nw-mk-all');
  if (!d || d.unavailable) { el.innerHTML = ''; btn.hidden = true; return; }
  const items = (d.items || []).filter((it) => (it.read ? it.read.some((e) => e.symbol === 'MARKET') : !(it.syms || []).length));
  const k = N.allMarket ? 80 : 10;
  el.innerHTML = items.slice(0, k).map((it) => headline(it, 'MARKET')).join('') || '<li class="note">No market-wide headlines yet.</li>';
  btn.hidden = items.length <= 10;
  btn.textContent = N.allMarket ? 'Show fewer' : `Show all ${Math.min(items.length, 80)}`;
  const feeds = d.feeds || [], bad = feeds.filter((f) => f.ok === false);
  $('#nw-feeds').hidden = d.source === 'demo';
  $('#nw-feeds').textContent = d.source === 'demo' ? '' : `Sources: ${feeds.map((f) => f.name).join(', ')}.${bad.length ? ` Not answering: ${bad.map((f) => `${f.name} (${f.error})`).join('; ')}.` : ''}${d.asOf ? ` Checked ${fT.format(d.asOf)} IST.` : ''}`;
}
