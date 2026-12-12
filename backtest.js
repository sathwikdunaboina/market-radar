#!/usr/bin/env node
// Backtest the Index picks screen on past 5-minute index candles from Yahoo Finance (it keeps the last 60 days).
//   node backtest.js                          the last 30 days, with the rules the Index picks screen uses
//   node backtest.js --from 2026-10-20 --to 2026-11-06 --csv trades.csv
//   node backtest.js --data candles.json      download once into that file, then reuse it
//   node backtest.js --rules original         the rules before tuning (also: --min-score 40 --confirm 2 ...)
//   node backtest.js --stocks                 the Stock picks screen instead, on every F&O stock (--save writes
//                                             public/backtest-stocks.json, which the Stock picks and Star pick
//                                             screens show)
//   node backtest.js --books                  the Book picks setups on two years of daily and 60 days of 5-minute
//                                             stock candles (--save writes public/backtest-books.json)
// See lib/backtest.js for what is replayed exactly and what is approximated.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { yahooChart, mapLimit } from './lib/providers.js';
import { EXPIRY_RULES, DEFAULTS, ORIGINAL_RULES, STOCK_COST, prepare, runAll, prepareStocks, runStocks, summarize } from './lib/backtest.js';
import { istDateKey, istParts, marketStatus, PICK_RULES, STOCK_RULES, STOCK_PICK_RULES, STAR_RULES } from './public/js/analytics.js';

const argv = process.argv.slice(2), arg = (name, dflt) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : dflt; };
const universe = JSON.parse(readFileSync(process.env.UNIVERSE_FILE || new URL('./public/universe.json', import.meta.url)));
if (process.argv.includes('--books')) { // the Book picks setups: see lib/backtest-books.js
  const { cli } = await import('./lib/backtest-books.js');
  await cli(process.argv.slice(2), universe, { yahooChart, mapLimit, writeFileSync, readFileSync, existsSync, saveTo: new URL('./public/backtest-books.json', import.meta.url) });
  process.exit(0);
}
const now = Date.now(), DAY = 86400000, STOCKS = argv.includes('--stocks');
// Stocks: the most the data allows, and complete sessions only (a session still running would end its trades early).
const fromKey = arg('from', istDateKey(now - +arg('days', STOCKS ? 49 : 30) * DAY));
const toKey = arg('to', istDateKey(STOCKS && marketStatus(now).open ? now - DAY : now));
if (fromKey < istDateKey(now - 49 * DAY)) { console.error('Yahoo keeps 5-minute bars for 60 days and the indicators need about seven sessions before the first day: start no earlier than ' + istDateKey(now - 49 * DAY) + '.'); process.exit(1); }

// ---------- rules ----------
// The live screen's rules (PICK_RULES) unless --rules original asks for the first version; single flags override.
// Stocks use their own live rules (the index ones with an 11:00 entry cut-off).
const rules = { ...(arg('rules') === 'original' ? ORIGINAL_RULES : STOCKS ? STOCK_PICK_RULES : PICK_RULES), cost: +arg('cost', (STOCKS ? STOCK_COST : DEFAULTS.cost) * 100) / 100, policy: arg('policy', 'fresh') };
const hmTo = (v) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
if (arg('min-score')) rules.minScore = +arg('min-score');
if (arg('confirm')) rules.confirm = +arg('confirm');
if (arg('agree')) rules.agree = arg('agree') === 'none' ? [] : arg('agree').split(',');
if (arg('target')) rules.targetR = +arg('target');
if (arg('lock')) { const [at, to] = arg('lock').split(','); rules.lock = at === 'none' ? null : { at: +at, to: +to }; }
if (arg('roll')) rules.rollDays = +arg('roll');
if (arg('start')) rules.entryFrom = hmTo(arg('start'));
if (arg('end')) rules.entryTo = hmTo(arg('end'));

if (arg('shortlist')) rules.stock = { ...rules.stock, shortlist: +arg('shortlist') };
if (arg('max')) rules.stock = { ...rules.stock, max: +arg('max') };
if (arg('min-move')) rules.stock = { ...rules.stock, minMove: +arg('min-move') };

// ---------- data ----------
const period = { interval: '5m', period1: Math.floor((now - 59 * DAY) / 1000), period2: Math.floor(now / 1000) };
const chart = async (sym, p = period) => { for (let k = 0; ; k++) { try { return (await yahooChart(sym, p)).candles; } catch (e) { if (k === 2) throw new Error(`${sym}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * (k + 1))); } } };
async function download() {
  const indices = universe.indices.filter((x) => !x.tickerOnly && EXPIRY_RULES[x.id]), vixIx = universe.indices.find((x) => x.id === 'VIX');
  console.log(`Downloading 5-minute candles from Yahoo Finance for ${indices.map((x) => x.name).join(', ')}, India VIX and the index members…`);
  const data = { at: now, idx: {}, vix: await chart(vixIx ? vixIx.yahoo : '^INDIAVIX'), members: {}, missing: [] };
  for (const ix of indices) data.idx[ix.id] = await chart(ix.yahoo);
  const ids = [...new Set(indices.flatMap((ix) => (universe.sectors.find((s) => s.name === ix.breadth) || { stocks: [] }).stocks))];
  await mapLimit(ids, 6, async (sym) => { try { data.members[sym] = await chart(sym + '.NS'); } catch { data.missing.push(sym); } });
  return data;
}
// Stocks: 5-minute and daily candles for every stock in the universe (the sector averages and breadth need them all),
// plus Nifty (the session clock and volatility yardstick) and India VIX.
async function downloadStocks() {
  const syms = [...new Set(universe.sectors.flatMap((s) => s.stocks))], nifty = universe.indices.find((x) => x.id === 'NIFTY'), vixIx = universe.indices.find((x) => x.id === 'VIX');
  console.log(`Downloading 5-minute and daily candles from Yahoo Finance for Nifty, India VIX and ${syms.length} stocks (a few minutes)…`);
  const nsym = nifty ? nifty.yahoo : '^NSEI';
  const data = { kind: 'stocks', at: now, nifty: await chart(nsym), niftyDaily: await chart(nsym, { range: '6mo', interval: '1d' }), vix: await chart(vixIx ? vixIx.yahoo : '^INDIAVIX'), intra: {}, daily: {}, missing: [] };
  let done = 0;
  await mapLimit(syms, 6, async (sym) => {
    try { data.intra[sym] = await chart(sym + '.NS'); data.daily[sym] = await chart(sym + '.NS', { range: '6mo', interval: '1d' }); } catch { data.missing.push(sym); }
    if (++done % 40 === 0) console.log(`  ${done} of ${syms.length}`);
  });
  return data;
}
const file = arg('data');
let data;
if (file && existsSync(file)) { data = JSON.parse(readFileSync(file)); console.log(`Using candles saved in ${file} on ${new Date(data.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`); }
else { data = STOCKS ? await downloadStocks() : await download(); if (file) writeFileSync(file, JSON.stringify(data)); }
if (STOCKS !== (data.kind === 'stocks')) { console.error(`${file} holds ${data.kind === 'stocks' ? 'stock' : 'index'} candles: use another --data file${STOCKS ? '' : ' or add --stocks'}.`); process.exit(1); }

// ---------- run ----------
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '–'), pc = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(1) + '%' : '–');
const fd = (k) => new Date(k + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const row = (label, t) => { const s = summarize(t); return [label, s.trades, s.wins, f1(s.winRate) + '%', f1(s.netWinRate) + '%', pc(s.avgWin), pc(s.avgLoss), pc(s.perTrade), Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '–', `${s.target}/${s.lock}/${s.stop}/${s.time}`]; };
const table = (rows) => { const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length))); return rows.map((r) => r.map((v, i) => (i ? String(v).padStart(w[i]) : String(v).padEnd(w[i]))).join('  ')).join('\n'); };
const rulesText = [
  `sentiment beyond ±${rules.minScore}${rules.confirm > 1 ? ` for ${rules.confirm} bars in a row` : ''}`,
  rules.agree.length ? `with ${rules.agree.join(', ')} agreeing` : '',
  `entries ${hm(rules.entryFrom)}–${hm(rules.entryTo)} IST, closed by ${hm(rules.exitAt)}`,
  `stop 1 risk, target ${rules.targetR} risks`, rules.lock ? `after +${rules.lock.at} risk the stop moves to +${rules.lock.to}` : '',
  rules.rollDays ? `next expiry when ${rules.rollDays} day${rules.rollDays > 1 ? 's' : ''} or less left` : 'next expiry on expiry day',
  { fresh: 'each new pick taken', every: 'a pick taken whenever none is open', first: 'first pick of the day only' }[rules.policy],
].filter(Boolean).join('; ');
if (STOCKS) { stocksReport(); process.exit(0); }
const prep = prepare(universe, data, fromKey, toKey), trades = runAll(prep, rules);
console.log(`\nIndex picks backtest, ${fd(prep.tested[0])} to ${fd(prep.tested[prep.tested.length - 1])}: ${prep.tested.length} sessions of 5-minute bars.`);
console.log(`Rules: ${rulesText}.`);
console.log(`At-the-money options priced at India VIX × each index's volatility against Nifty (${prep.indices.map((ix) => `${ix.name} ×${ix.ivRatio.toFixed(2)}`).join(', ')}). Costs and slippage ${(rules.cost * 100).toFixed(2)}% of premium each side.`);
if (data.missing && data.missing.length) console.log(`Breadth without ${data.missing.length} members that did not load: ${data.missing.join(', ')}`);
console.log('\n' + table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/lock/stop/time'],
  ...prep.indices.map((ix) => row(ix.name, trades.filter((x) => x.id === ix.id))), row('All', trades)]));
console.log('\nWin rate: exit premium above entry. Net: after costs. Avg win, avg loss and net per trade are % of the premium paid. Lock: closed at the moved-up stop.');

const csv = arg('csv');
if (csv) writeCsv(trades, 'index', csv);
function writeCsv(trades, idName, csv) {
  const t = (ms) => new Date(ms + 19800000).toISOString().slice(0, 16).replace('T', ' ');
  const lines = [idName + ',entry_ist,exit_ist,side,strike,expiry,score,spot,iv_pct,entry,stop,target,index_stop,index_target,exit,how,pnl_pct,net_pct'];
  for (const x of trades) lines.push([x.id, t(x.entryT), t(x.exitT), x.side, x.k, x.expiry, x.score, x.spot.toFixed(2), (x.iv * 100).toFixed(2), x.ltp.toFixed(2), x.sl.toFixed(2), x.target.toFixed(2), x.idxStop.toFixed(2), x.idxTarget.toFixed(2), x.exitPx.toFixed(2), x.how, x.pct.toFixed(2), x.netPct.toFixed(2)].join(','));
  writeFileSync(csv, lines.join('\n') + '\n');
  console.log(`Every trade written to ${csv}.`);
}

// ---------- stocks ----------
function stocksReport() {
  const prep = prepareStocks(universe, data, fromKey, toKey);
  if (!prep.tested.length) { console.error('No sessions in that range: the candles cover ' + prep.days[0] + ' to ' + prep.days[prep.days.length - 1] + '.'); process.exit(1); }
  const trades = runStocks(prep, rules), SR = { ...STOCK_RULES, ...(rules.stock || {}) }, first = prep.tested[0], last = prep.tested[prep.tested.length - 1];
  const ivs = trades.map((x) => x.iv * 100).sort((a, b) => a - b), ivMedian = ivs.length ? ivs[Math.floor(ivs.length / 2)] : NaN;
  console.log(`\nStock picks backtest, ${fd(first)} to ${fd(last)}: ${prep.tested.length} sessions of 5-minute bars on ${prep.fno.length} F&O stocks.`);
  console.log(`Shortlist: the top ${SR.shortlist} F&O stocks moving ${SR.minMove}% or more, at every 5-minute close; up to ${SR.max} picks at a time, ranked by sentiment.`);
  console.log(`Rules: ${rulesText}.`);
  console.log(`At-the-money options on NSE's usual strike spacing, monthly expiry, priced at India VIX × each stock's 20-day volatility against Nifty's (median IV ${f1(ivMedian)}%). Costs and slippage ${(rules.cost * 100).toFixed(2)}% of premium each side.`);
  if (data.missing && data.missing.length) console.log(`No candles for ${data.missing.length} stocks: ${data.missing.join(', ')}`);
  const at = (x) => istParts(x.entryT).min, slots = [['09:45–10:59', 0, 11 * 60], ['11:00–12:14', 11 * 60, 12 * 60 + 15], ['12:15–13:30', 12 * 60 + 15, 24 * 60]];
  const bySlot = slots.map(([label, a, b]) => [label, trades.filter((x) => at(x) >= a && at(x) < b)]).filter(([, t]) => t.length);
  // The two halves of the period, to see whether a result holds in both.
  const dm = (k) => new Date(k + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const cut = Math.ceil(prep.tested.length / 2), parts = prep.tested.length > 1 ? [prep.tested.slice(0, cut), prep.tested.slice(cut)] : [];
  const halves = parts.map((ds) => [`${dm(ds[0])} – ${dm(ds[ds.length - 1])}`, trades.filter((x) => ds.includes(x.day))]);
  // With an entry cut-off other than the index rules' one, the same replay with the index cut-off for comparison.
  const wide = rules.entryTo !== PICK_RULES.entryTo ? runStocks(prep, { ...rules, entryTo: PICK_RULES.entryTo }) : null;
  console.log('\n' + table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/lock/stop/time'],
    row('Calls', trades.filter((x) => x.dir > 0)), row('Puts', trades.filter((x) => x.dir < 0)), row('All', trades),
    ...bySlot.map(([label, t]) => row('Entry ' + label, t)), ...halves.map(([label, t]) => row(label, t)),
    ...(wide ? [row(`Entries to ${hm(PICK_RULES.entryTo)} instead`, wide)] : [])]));
  // Star pick: the trades that passed its checks at entry, against the rest (see starChecks in analytics.js).
  const star = trades.filter((x) => x.star), starDays = new Set(star.map((x) => x.day)).size;
  console.log(`\nStar pick: stock picks with Nifty 50 sentiment ±${STAR_RULES.nifty} and ${Math.round(((1 + STAR_RULES.breadth) / 2) * 100)}% of its stocks the trade's way, the sector ${STAR_RULES.sector}% the same way, volume ${STAR_RULES.rvol}× and entry by ${hm(STAR_RULES.entryTo)}. On ${starDays} of ${prep.tested.length} sessions.`);
  console.log(table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/lock/stop/time'],
    row('Star picks', star), row('Not star', trades.filter((x) => !x.star)), row('Star calls', star.filter((x) => x.dir > 0)), row('Star puts', star.filter((x) => x.dir < 0)),
    ...halves.map(([label, t]) => row('Star ' + label, t.filter((x) => x.star)))]));
  const secs = Object.entries(trades.reduce((a, x) => ((a[x.sector] ||= []).push(x), a), {})).filter(([, t]) => t.length >= 5).sort((a, b) => b[1].length - a[1].length);
  if (secs.length) console.log('\nBy sector, five trades or more:\n' + table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/lock/stop/time'], ...secs.map(([n, t]) => row(n, t))]));
  console.log('\nWin rate: exit premium above entry. Net: after costs. Avg win, avg loss and net per trade are % of the premium paid. Lock: closed at the moved-up stop.');
  if (arg('csv')) writeCsv(trades, 'stock', arg('csv'));
  if (argv.includes('--save')) {
    const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
    const brief = (t) => { const s = summarize(t); return { trades: s.trades, netWins: s.netWins, netWinRate: r1(s.netWinRate), avgWin: r1(s.avgWin), avgLoss: r1(s.avgLoss), perTrade: r1(s.perTrade), profitFactor: Number.isFinite(s.profitFactor) ? Math.round(s.profitFactor * 100) / 100 : null, target: s.target, lock: s.lock, stop: s.stop, time: s.time }; };
    const out = {
      at: now, from: first, to: last, sessions: prep.tested.length, stocks: prep.fno.length,
      rules: { ...Object.fromEntries(['minScore', 'confirm', 'agree', 'entryFrom', 'entryTo', 'exitAt', 'targetR', 'lock', 'rollDays'].map((k) => [k, rules[k]])), shortlist: SR.shortlist, minMove: SR.minMove, max: SR.max },
      cost: rules.cost, ivMedian: r1(ivMedian),
      all: brief(trades), calls: brief(trades.filter((x) => x.dir > 0)), puts: brief(trades.filter((x) => x.dir < 0)),
      halves: halves.map(([label, t]) => ({ label, ...brief(t) })),
      cutoffs: wide ? [{ label: hm(rules.entryTo), rule: true, ...brief(trades) }, { label: hm(PICK_RULES.entryTo), rule: false, ...brief(wide) }] : [],
      star: {
        rules: STAR_RULES, days: starDays, ...brief(star), notStar: brief(trades.filter((x) => !x.star)),
        calls: brief(star.filter((x) => x.dir > 0)), puts: brief(star.filter((x) => x.dir < 0)),
        halves: halves.map(([label, t]) => ({ label, ...brief(t.filter((x) => x.star)) })),
        // the day star picks lost the most in total: they come in clusters and fail together
        worstDay: (() => { const by = {}; for (const x of star) (by[x.day] ||= []).push(x); const w = Object.entries(by).map(([day, l]) => ({ day, trades: l.length, netWins: l.filter((x) => x.netWin).length, total: l.reduce((a, x) => a + x.netPct, 0) })).sort((a, b) => a.total - b.total)[0]; return w ? { day: w.day, trades: w.trades, netWins: w.netWins, perTrade: r1(w.total / w.trades) } : null; })(),
      },
    };
    const dest = arg('save-to', new URL('./public/backtest-stocks.json', import.meta.url));
    writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
    console.log(`Summary saved to ${dest instanceof URL ? 'public/backtest-stocks.json' : dest}, which the Stock picks and Star pick screens show.`);
  }
}
