#!/usr/bin/env node
// Backtest the Index picks screen on past 5-minute index candles from Yahoo Finance (it keeps the last 60 days).
//   node backtest.js                          the last 30 days, with the rules the Index picks screen uses
//   node backtest.js --from 2026-10-20 --to 2026-11-06 --csv trades.csv
//   node backtest.js --data candles.json      download once into that file, then reuse it
//   node backtest.js --rules original         the rules before tuning (also: --min-score 40 --confirm 2 ...)
// See lib/backtest.js for what is replayed exactly and what is approximated.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { yahooChart, mapLimit } from './lib/providers.js';
import { EXPIRY_RULES, DEFAULTS, ORIGINAL_RULES, prepare, runAll, summarize } from './lib/backtest.js';
import { istDateKey, PICK_RULES } from './public/js/analytics.js';

const argv = process.argv.slice(2), arg = (name, dflt) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : dflt; };
const universe = JSON.parse(readFileSync(process.env.UNIVERSE_FILE || new URL('./public/universe.json', import.meta.url)));
const now = Date.now(), DAY = 86400000;
const fromKey = arg('from', istDateKey(now - +arg('days', 30) * DAY)), toKey = arg('to', istDateKey(now));
if (fromKey < istDateKey(now - 49 * DAY)) { console.error('Yahoo keeps 5-minute bars for 60 days and the indicators need about seven sessions before the first day: start no earlier than ' + istDateKey(now - 49 * DAY) + '.'); process.exit(1); }

// ---------- rules ----------
// The live screen's rules (PICK_RULES) unless --rules original asks for the first version; single flags override.
const rules = { ...(arg('rules') === 'original' ? ORIGINAL_RULES : PICK_RULES), cost: +arg('cost', DEFAULTS.cost * 100) / 100, policy: arg('policy', 'fresh') };
const hmTo = (v) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
if (arg('min-score')) rules.minScore = +arg('min-score');
if (arg('confirm')) rules.confirm = +arg('confirm');
if (arg('agree')) rules.agree = arg('agree') === 'none' ? [] : arg('agree').split(',');
if (arg('target')) rules.targetR = +arg('target');
if (arg('lock')) { const [at, to] = arg('lock').split(','); rules.lock = at === 'none' ? null : { at: +at, to: +to }; }
if (arg('roll')) rules.rollDays = +arg('roll');
if (arg('start')) rules.entryFrom = hmTo(arg('start'));
if (arg('end')) rules.entryTo = hmTo(arg('end'));

// ---------- data ----------
async function download() {
  const period = { interval: '5m', period1: Math.floor((now - 59 * DAY) / 1000), period2: Math.floor(now / 1000) };
  const chart = async (sym) => { for (let k = 0; ; k++) { try { return (await yahooChart(sym, period)).candles; } catch (e) { if (k === 2) throw new Error(`${sym}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * (k + 1))); } } };
  const indices = universe.indices.filter((x) => !x.tickerOnly && EXPIRY_RULES[x.id]), vixIx = universe.indices.find((x) => x.id === 'VIX');
  console.log(`Downloading 5-minute candles from Yahoo Finance for ${indices.map((x) => x.name).join(', ')}, India VIX and the index members…`);
  const data = { at: now, idx: {}, vix: await chart(vixIx ? vixIx.yahoo : '^INDIAVIX'), members: {}, missing: [] };
  for (const ix of indices) data.idx[ix.id] = await chart(ix.yahoo);
  const ids = [...new Set(indices.flatMap((ix) => (universe.sectors.find((s) => s.name === ix.breadth) || { stocks: [] }).stocks))];
  await mapLimit(ids, 6, async (sym) => { try { data.members[sym] = await chart(sym + '.NS'); } catch { data.missing.push(sym); } });
  return data;
}
const file = arg('data');
let data;
if (file && existsSync(file)) { data = JSON.parse(readFileSync(file)); console.log(`Using candles saved in ${file} on ${new Date(data.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`); }
else { data = await download(); if (file) writeFileSync(file, JSON.stringify(data)); }

// ---------- run ----------
const prep = prepare(universe, data, fromKey, toKey), trades = runAll(prep, rules);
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
console.log(`\nIndex picks backtest, ${fd(prep.tested[0])} to ${fd(prep.tested[prep.tested.length - 1])}: ${prep.tested.length} sessions of 5-minute bars.`);
console.log(`Rules: ${rulesText}.`);
console.log(`At-the-money options priced at India VIX × each index's volatility against Nifty (${prep.indices.map((ix) => `${ix.name} ×${ix.ivRatio.toFixed(2)}`).join(', ')}). Costs and slippage ${(rules.cost * 100).toFixed(2)}% of premium each side.`);
if (data.missing && data.missing.length) console.log(`Breadth without ${data.missing.length} members that did not load: ${data.missing.join(', ')}`);
console.log('\n' + table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/lock/stop/time'],
  ...prep.indices.map((ix) => row(ix.name, trades.filter((x) => x.id === ix.id))), row('All', trades)]));
console.log('\nWin rate: exit premium above entry. Net: after costs. Avg win, avg loss and net per trade are % of the premium paid. Lock: closed at the moved-up stop.');

const csv = arg('csv');
if (csv) {
  const t = (ms) => new Date(ms + 19800000).toISOString().slice(0, 16).replace('T', ' ');
  const lines = ['index,entry_ist,exit_ist,side,strike,expiry,score,spot,iv_pct,entry,stop,target,index_stop,index_target,exit,how,pnl_pct,net_pct'];
  for (const x of trades) lines.push([x.id, t(x.entryT), t(x.exitT), x.side, x.k, x.expiry, x.score, x.spot.toFixed(2), (x.iv * 100).toFixed(2), x.ltp.toFixed(2), x.sl.toFixed(2), x.target.toFixed(2), x.idxStop.toFixed(2), x.idxTarget.toFixed(2), x.exitPx.toFixed(2), x.how, x.pct.toFixed(2), x.netPct.toFixed(2)].join(','));
  writeFileSync(csv, lines.join('\n') + '\n');
  console.log(`Every trade written to ${csv}.`);
}
