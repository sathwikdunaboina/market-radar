// Star pick: the Stock picks that the market around them also backs, ranked. A stock pick becomes a star when Nifty 50
// and its breadth, the stock's sector, its volume and the time of day all agree (starChecks: the checks the backtest
// showed separating winners from losers) and none of the live-only checks (futures and option OI, the order book,
// today's news) is against it (starConfirms). It is a stricter filter, not a promise: see the backtest panel.
import * as A from './analytics.js';
import { $, esc, fT, fD, cls, P, F, inr, fig, fExp } from './ui.js';
import { getOptions } from './data.js';

let C; // {S, U, primary, news, refreshPicks, refreshStockPicks, refreshFlow, pickCards, emptyPicks, showChain, openModal, simulated}
const R = A.STAR_RULES, MAX = 3;
const ST = { log: [], bt: null, ev: null, busy: false };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const LOG_KEY = 'mr-star-log';

export function initStar(ctx) {
  C = ctx;
  try { ST.log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch { ST.log = []; }
  const view = $('#v-star');
  view.addEventListener('click', (e) => {
    const ch = e.target.closest('[data-chain]');
    if (ch) { C.showChain(ch.dataset.chain, ch.dataset.exp); return; }
    const s = e.target.closest('[data-sym]');
    if (s) C.openModal(s.dataset.sym);
  });
  return { refresh, render, update };
}
// Re-check the stock picks already loaded (after Index picks, Stock picks or Order flow refresh) and redraw.
function update() { evaluate(); if (C.S.view === 'star') render(); }

// Everything the screen needs: index picks (Nifty's sentiment), stock picks, order flow (futures OI, order book) and news.
async function refresh() {
  if (ST.busy) return;
  ST.busy = true;
  try {
    await Promise.all([C.refreshPicks(), C.refreshStockPicks(), C.refreshFlow(), C.news.refresh()]);
    evaluate();
    await trackLog();
  } catch (e) { console.error(e); } finally { ST.busy = false; }
  if (C.S.view === 'star') render();
}

// Each stock pick with its star checks, live checks and star score.
function evaluate() {
  const S = C.S, res = S.spicks;
  if (!res) { ST.ev = null; return; }
  const nIn = S.picks && S.picks.inputs.find((x) => x.id === 'NIFTY');
  const n50 = S.sums.find((s) => s.name === 'Nifty 50');
  const niftyScore = nIn && nIn.sentiment && nIn.candles && nIn.candles.length >= 30 ? nIn.sentiment.score : NaN;
  const niftyBreadth = n50 && n50.up + n50.down ? (n50.up - n50.down) / (n50.up + n50.down) : NaN;
  const news = C.news.stocks();
  const rows = res.picks.map((q) => {
    const x = res.inputs.find((y) => y.id === q.id), sn = S.snaps[q.id], sec = S.sums.find((s) => s.name === C.primary[q.id]);
    const minute = A.istParts((x && x.asOf) || Date.now()).min;
    const f = { dir: q.dir, niftyScore, niftyBreadth, sectorAvg: sec ? sec.avg : NaN, rvol: sn ? sn.rvol : NaN, minute };
    const chk = A.starChecks(f, R);
    const fl = S.flow && S.flow.map.get(q.id), nw = news.get(q.id);
    const conf = A.starConfirms({ dir: q.dir, fut: fl && fl.buildup && fl.sig.oi && fl.sig.oi.vote ? fl.buildup : null, optFlow: q.parts.flow, shift: q.parts.shiftFit, news: nw ? nw.tone : null, book: fl && fl.sig.book ? fl.sig.book.value : NaN });
    const star = q.inWindow && chk.pass && conf.against === 0;
    return { q, f, chk, conf, star, sscore: A.starScore(q, f, conf), news: nw || null, sector: C.primary[q.id] || '', asOf: x && x.asOf };
  });
  rows.sort((a, b) => b.star - a.star || b.sscore - a.sscore);
  ST.ev = { at: res.at, rows, stars: rows.filter((r) => r.star).slice(0, MAX), niftyScore, niftyBreadth, n50, nIn };
  for (const r of ST.ev.stars) note(r);
}

// ---------- today's star picks: kept in this browser so a star stays listed after it drops out ----------
const today = () => A.istDateKey(Date.now());
function note(r) {
  const q = r.q, key = `${q.id}:${q.k}:${q.side}:${q.expiry}`;
  ST.log = ST.log.filter((x) => x.day === today());
  if (ST.log.some((x) => x.key === key)) return;
  ST.log.push({ key, day: today(), sym: q.id, symbol: q.symbol, k: q.k, side: q.side, dir: q.dir, expiry: q.expiry, lot: q.lot, at: Date.now(), sim: C.simulated(),
    seen: r.asOf || Date.now(), entry: q.ltp, sl: q.sl, target: q.target, lock: q.lock ? { at: q.lock.at, sl: q.lock.sl } : null, last: q.ltp, lastAt: Date.now(), hi: q.ltp, lo: q.ltp, status: 'open', exitPx: null, exitAt: null });
  saveLog();
}
function saveLog() { try { localStorage.setItem(LOG_KEY, JSON.stringify(ST.log)); } catch { /* storage full or off */ } }
// Follow each open star's premium from its option chain (once a minute while this screen is open), with the pick's
// stop, profit lock and target. Prices between checks are not seen, so a quick touch of the stop or target can be missed.
async function trackLog() {
  const open = ST.log.filter((x) => x.day === today() && x.status === 'open' && x.sim === C.simulated());
  await Promise.all(open.map(async (x) => {
    let ch = null;
    try { ch = await getOptions(x.sym, x.expiry); } catch { return; }
    const row = ch && !ch.unavailable && (ch.strikes || []).find((s) => s.k === x.k), p = row && row[x.side === 'CE' ? 'ceLtp' : 'peLtp'];
    if (!(p > 0)) return;
    const now = Date.now();
    x.last = p; x.lastAt = now; x.hi = Math.max(x.hi, p); x.lo = Math.min(x.lo, p);
    const stop = x.lock && x.hi >= x.lock.at ? Math.max(x.sl, x.lock.sl) : x.sl;
    const min = A.istParts(now).min;
    if (p >= x.target) Object.assign(x, { status: 'target', exitPx: p, exitAt: now });
    else if (p <= stop) Object.assign(x, { status: stop > x.sl ? 'lock' : 'stop', exitPx: p, exitAt: now });
    else if (!C.simulated() && min >= A.PICK_RULES.exitAt) Object.assign(x, { status: 'time', exitPx: p, exitAt: now });
  }));
  saveLog();
}

// ---------- render ----------
export function render() {
  if (!C || !C.S.market) return;
  renderHead(); renderStars(); renderMisses(); renderLog(); renderBacktest();
}
function renderHead() {
  const ev = ST.ev, S = C.S;
  const stars = ev ? ev.stars.length : 0;
  $('#star-title').textContent = !ev ? 'Star pick' : stars ? `${stars === 1 ? 'One star pick' : `${stars} star picks`} now` : 'No star pick right now';
  const figs = [];
  if (ev) {
    const ns = ev.niftyScore, nb = ev.niftyBreadth;
    figs.push(fig('Nifty 50 sentiment', Number.isFinite(ns) ? `${A.sentimentLabel(ns)} ${A.signed(ns)}` : '–', `stars need ±${R.nifty} the trade's way`, cls(ns >= R.nifty ? 1 : ns <= -R.nifty ? -1 : 0)));
    figs.push(fig('Nifty 50 stocks', ev.n50 ? `${ev.n50.up} up · ${ev.n50.down} down` : '–', Number.isFinite(nb) ? `${Math.round(((1 + Math.abs(nb)) / 2) * 100)}% ${nb >= 0 ? 'rising' : 'falling'}; stars need ${Math.round(((1 + R.breadth) / 2) * 100)}%` : '', cls(nb >= R.breadth ? 1 : nb <= -R.breadth ? -1 : 0)));
    figs.push(fig('Stock picks checked', String(ev.rows.length), `${ev.rows.filter((r) => r.chk.pass).length} pass the market checks`));
  }
  const b = ST.bt && ST.bt.star;
  if (b && b.trades) figs.push(fig('Star picks in the backtest', `${b.netWinRate.toFixed(0)}% won`, `${b.trades} trades; the rest ${b.notStar.netWinRate.toFixed(0)}%`));
  $('#star-figs').innerHTML = figs.join('');
}
function checkList(r) {
  const a = r.chk.checks.map((c) => `<li class="${c.ok ? 'ok' : 'no'}"><span>${esc(c.label)}</span><span class="d num">${esc(c.detail)}</span></li>`).join('');
  const b = r.conf.list.map((c) => `<li class="${c.state}" aria-label="${esc(`${c.label}: ${c.detail}, ${c.state === 'ok' ? 'agrees' : c.state === 'no' ? 'against' : 'not known'}`)}"><span>${esc(c.label)}</span><span class="d">${esc(c.detail)}</span></li>`).join('');
  return `<div class="star-checks"><p class="star-ch">Market checks <span class="note">(backtested)</span></p><ul class="ck">${a}</ul>
    <p class="star-ch">Live checks <span class="note">(none may be against)</span></p><ul class="ck">${b}</ul></div>`;
}
function renderStars() {
  const ev = ST.ev, el = $('#star-cards'), S = C.S;
  if (!ev) { el.innerHTML = '<div class="pk skel-card"></div><div class="pk skel-card"></div><div class="pk skel-card"></div>'; return; }
  if (!ev.stars.length) {
    const min = A.istParts(S.spicks.inputs[0] && S.spicks.inputs[0].asOf ? S.spicks.inputs[0].asOf : Date.now()).min;
    const late = min > R.entryTo, early = min < A.PICK_RULES.entryFrom;
    const why = early ? `Stars can appear from ${hhmm(A.PICK_RULES.entryFrom)} IST, when stock picks start.`
      : late ? `No new star after ${hhmm(R.entryTo)} IST: in the backtest, later entries did worse. Today's earlier stars, if any, are listed below.`
        : !ev.rows.length ? 'There is no stock pick to check yet. A star is a stock pick that the market also backs.'
          : 'None of the stock picks passes every check. The list below shows what each one is missing. On about half the days in the backtest there was no star at all; waiting is part of the rule.';
    el.innerHTML = C.emptyPicks('No star pick right now', why, { ...A.STOCK_PICK_RULES, entryTo: R.entryTo });
    return;
  }
  el.innerHTML = C.pickCards(ev.stars.map((r) => r.q), C.S.stockSince, (q) => {
    const r = ev.stars.find((x) => x.q === q);
    return `<div class="star-score"><span class="star-star" aria-hidden="true">★</span><span>Star score <b class="num">${r.sscore}</b> / 100</span><span class="note">${esc(r.sector)}${r.news ? ` · news ${esc(r.news.tone)}` : ''}</span></div>${checkList(r)}`;
  });
}
function renderMisses() {
  const ev = ST.ev, el = $('#star-miss');
  if (!ev) { el.innerHTML = ''; return; }
  const rest = ev.rows.filter((r) => !ev.stars.includes(r));
  $('#star-miss-n').textContent = rest.length ? `The ${rest.length === 1 ? 'stock pick' : `${rest.length} stock picks`} not shown above, and what each is missing` : '';
  el.innerHTML = rest.length ? rest.map((r) => {
    const q = r.q, fail = r.chk.checks.filter((c) => !c.ok).map((c) => c.label), against = r.conf.list.filter((c) => c.state === 'no').map((c) => `${c.label}: ${c.detail}`);
    const why = [...(q.inWindow ? [] : ['Outside stock-pick entry hours']), ...fail, ...against];
    const say = r.star ? `Passes every check, but only the top ${MAX} stars by star score (this one ${r.sscore}) are shown.` : why.length ? `Missing: ${why.join('; ')}.` : '';
    return `<article class="star-miss ${q.dir > 0 ? 'bull' : 'bear'}">
      <div class="star-mh"><button class="rd-sym" data-sym="${esc(q.id)}" title="Daily chart">${esc(q.symbol)} ${esc(F(q.k, q.k % 1 ? 2 : 0))} ${q.side}</button><span class="num">${esc(inr(q.ltp))}</span><span class="note">${r.chk.passed} of ${r.chk.checks.length} market checks</span></div>
      <p class="note">${esc(say)}</p>
    </article>`;
  }).join('') : `<p class="note">${ev.rows.length ? 'Every stock pick right now is shown above.' : 'No stock pick right now.'}</p>`;
}
const STATUS = { open: ['Open', ''], target: ['Target reached', 'up'], stop: ['Stopped out', 'down'], lock: ['Closed at the locked stop', 'up'], time: ['Closed at 15:15', ''] };
function renderLog() {
  const list = ST.log.filter((x) => x.day === today() && x.sim === C.simulated()).sort((a, b) => a.at - b.at), el = $('#star-log');
  if (!list.length) { el.innerHTML = '<p class="note">No star pick yet today.</p>'; return; }
  el.innerHTML = `<div class="tbl-wrap"><table class="tbl star-tbl"><thead><tr><th>First seen</th><th>Option</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Last seen</th><th class="r">Change</th><th>Status</th></tr></thead><tbody>${list.map((x) => {
    const px = x.exitPx || x.last, ch = x.entry > 0 ? ((px / x.entry) - 1) * 100 : NaN, [txt, c] = STATUS[x.status] || STATUS.open;
    return `<tr><td class="num">${esc(fT.format(x.seen || x.at))}</td><td><button class="linkish" data-chain="${esc(x.sym)}" data-exp="${esc(x.expiry)}">${esc(x.symbol)} ${esc(F(x.k, x.k % 1 ? 2 : 0))} ${x.side}</button> <span class="note">${esc(fExp(x.expiry))}</span></td>
      <td class="r num">${esc(inr(x.entry))}</td><td class="r num">${esc(inr(x.sl))}</td><td class="r num">${esc(inr(x.target))}</td><td class="r num">${esc(inr(px))}${x.sim ? '' : ` <span class="note">${esc(fT.format(x.exitAt || x.lastAt))}</span>`}</td>
      <td class="r num ${cls(ch)}">${esc(P(ch))}</td><td class="${c}">${esc(txt)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderBacktest() {
  ST.btLoad ||= fetch('backtest-stocks.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((b) => { ST.bt = b; if (C.S.view === 'star') { renderHead(); renderBacktest(); } });
  const b = ST.bt && ST.bt.star, el = $('#star-bt');
  if (!b || !b.trades) { el.hidden = true; return; }
  el.hidden = false;
  const pc = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(1) + '%' : '–'), day = (k) => fD.format(Date.parse(k + 'T12:00:00+05:30'));
  $('#star-bt-n').textContent = `${day(ST.bt.from)} to ${fExp(ST.bt.to)}, ${ST.bt.sessions} sessions, modelled premiums`;
  $('#star-bt-figs').innerHTML = [
    fig('Star picks', String(b.trades), `on ${b.days} of ${ST.bt.sessions} days`),
    fig('Won after costs', b.netWinRate.toFixed(1) + '%', `the other picks ${b.notStar.netWinRate.toFixed(1)}%`),
    fig('Net per trade', pc(b.perTrade), `the other picks ${pc(b.notStar.perTrade)}`, cls(b.perTrade)),
    fig('Profit factor', b.profitFactor == null ? '–' : b.profitFactor.toFixed(2), 'gross wins ÷ gross losses'),
  ].join('');
  const w = b.worstDay;
  $('#star-bt-say').textContent = `Star picks won ${b.netWinRate.toFixed(0)}% of ${b.trades} trades after costs, against ${b.notStar.netWinRate.toFixed(0)}% for the stock picks that were not stars, so about four in ten still lost. Calls did far better than puts (${pc(b.calls.perTrade)} against ${pc(b.puts.perTrade)} a trade), which may only reflect a rising market in these weeks.${w ? ` Stars arrive together on strong market days and fall together when the market turns: on ${day(w.day)} ${w.netWins} of ${w.trades} won (${pc(w.perTrade)} a trade). Take one or two, not all of them.` : ''}`;
  const groups = [['Star picks against the rest', [['Star picks', b], ['Not stars', b.notStar]]], ['By side', [['Calls', b.calls], ['Puts', b.puts]]], ['By half of the period', b.halves.filter((x) => x.trades).map((x) => [x.label, x])]];
  const mx = Math.max(0.1, ...groups.flatMap(([, l]) => l.map(([, x]) => Math.abs(x.perTrade || 0))));
  $('#star-bt-rows').innerHTML = groups.map(([h, list]) => `<div class="jg-h">${esc(h)}</div>` + list.map(([k, x]) => `<div class="jg" data-tip="${esc(`${k}\n${x.trades} trades, ${x.netWins} won after costs\nNet ${pc(x.perTrade)} of the premium a trade\nProfit factor ${x.profitFactor == null ? '–' : x.profitFactor.toFixed(2)}`)}">
      <span class="jg-k">${esc(k)}</span><span class="jg-bar"><i class="${x.perTrade >= 0 ? 'pos' : 'neg'}" style="width:${((Math.abs(x.perTrade) / mx) * 50).toFixed(1)}%"></i></span>
      <b class="num ${cls(x.perTrade)}">${pc(x.perTrade)}</b><span class="note">${x.trades} · ${Math.round(x.netWinRate)}% won</span></div>`).join('')).join('');
}
