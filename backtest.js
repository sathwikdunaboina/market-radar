#!/usr/bin/env node
// Backtest the Top picks screen on the last few weeks of 5-minute index candles from Yahoo Finance.
//   node backtest.js                 last 30 days
//   node backtest.js --days 20 --csv trades.csv
// See lib/backtest.js for what is replayed exactly and what is approximated.
import { readFileSync, writeFileSync } from 'node:fs';
import { yahooChart, mapLimit } from './lib/providers.js';
import { EXPIRY_RULES, DEFAULTS, expiryDates, realisedVol, seriesAt, breadthTracker, barSignals, simulate, summarize } from './lib/backtest.js';
import { istDateKey } from './public/js/analytics.js';

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const days = +arg('days', 30), csv = arg('csv', ''), cost = +arg('cost', DEFAULTS.cost * 100) / 100;
if (!(days >= 5 && days <= 45)) { console.error('--days must be 5 to 45: Yahoo keeps 5-minute bars for 60 days and the indicators need two weeks before the first day.'); process.exit(1); }
const universe = JSON.parse(readFileSync(process.env.UNIVERSE_FILE || new URL('./public/universe.json', import.meta.url)));

const now = Date.now(), fromKey = istDateKey(now - days * 86400000);
const period = { interval: '5m', period1: Math.floor((now - (days + 16) * 86400000) / 1000), period2: Math.floor(now / 1000) };
const chart = async (sym) => { for (let k = 0; ; k++) { try { return (await yahooChart(sym, period)).candles; } catch (e) { if (k === 2) throw new Error(`${sym}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * (k + 1))); } } };

const indices = universe.indices.filter((x) => !x.tickerOnly && EXPIRY_RULES[x.id]);
const vixIx = universe.indices.find((x) => x.id === 'VIX');
console.log(`Downloading 5-minute candles from Yahoo Finance for ${indices.map((x) => x.name).join(', ')}, India VIX and the index members…`);
const idx = {};
for (const ix of indices) idx[ix.id] = await chart(ix.yahoo);
const vix = await chart(vixIx ? vixIx.yahoo : '^INDIAVIX');
const memberIds = [...new Set(indices.flatMap((ix) => (universe.sectors.find((s) => s.name === ix.breadth) || { stocks: [] }).stocks))];
const members = {}, missing = [];
await mapLimit(memberIds, 6, async (sym) => { try { members[sym] = await chart(sym + '.NS'); } catch { missing.push(sym); } });

const nifty = idx.NIFTY || Object.values(idx)[0];
const tradingDays = new Set(nifty.map((x) => istDateKey(x[0])));
const tested = [...tradingDays].filter((d) => d >= fromKey).sort();
const vixAt = seriesAt(vix);
const policies = { fresh: 'Take each new pick as it appears', every: 'Take a pick whenever none is open on that index', first: 'Only the first pick of the day per index' };
const all = Object.fromEntries(Object.keys(policies).map((p) => [p, []]));
const ivNote = [];
for (const ix of indices) {
  const c = idx[ix.id], rule = EXPIRY_RULES[ix.id];
  const expiries = expiryDates(rule, istDateKey(now - (days + 16) * 86400000), tradingDays, 4);
  const ratio = {};
  for (const d of tested) { const r = realisedVol(c, d) / realisedVol(nifty, d); ratio[d] = Number.isFinite(r) ? Math.min(2, Math.max(0.6, r)) : 1; }
  ivNote.push(`${ix.name} ×${(tested.reduce((a, d) => a + ratio[d], 0) / tested.length).toFixed(2)}`);
  const sector = universe.sectors.find((s) => s.name === ix.breadth);
  const breadthAt = sector ? breadthTracker(Object.fromEntries(sector.stocks.filter((s) => members[s]).map((s) => [s, members[s]]))) : null;
  const sig = barSignals({ candles: c, fromKey, breadthAt, ivAt: (t, d) => (vixAt(t) / 100) * ratio[d] });
  for (const p of Object.keys(policies)) all[p].push(...simulate(sig, { id: ix.id, step: ix.step, expiries, policy: p, cost }));
}

// ---------- report ----------
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '–'), pc = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(1) + '%' : '–');
const fd = (k) => new Date(k + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const row = (label, t) => { const s = summarize(t); return [label, s.trades, s.wins, f1(s.winRate) + '%', f1(s.netWinRate) + '%', pc(s.avgWin), pc(s.avgLoss), pc(s.perTrade), Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '–', `${s.target}/${s.stop}/${s.time}`]; };
const table = (rows) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((v, i) => (i ? String(v).padStart(w[i]) : String(v).padEnd(w[i]))).join('  ')).join('\n');
};
console.log(`\nTop picks backtest, ${fd(tested[0])} to ${fd(tested[tested.length - 1])}: ${tested.length} sessions of 5-minute bars.`);
console.log(`At-the-money options priced at India VIX × each index's volatility against Nifty (${ivNote.join(', ')}). Entries ${hm(DEFAULTS.entryFrom)}–${hm(DEFAULTS.entryTo)} IST, all closed by ${hm(DEFAULTS.exitAt)}. Costs and slippage ${(cost * 100).toFixed(2)}% of premium each side.`);
if (missing.length) console.log(`Breadth without ${missing.length} members that did not load: ${missing.join(', ')}`);
for (const [p, label] of Object.entries(policies)) {
  const t = all[p];
  console.log(`\n${label} (${p})`);
  console.log(table([['', 'Trades', 'Wins', 'Win rate', 'Net win rate', 'Avg win', 'Avg loss', 'Net per trade', 'Profit factor', 'Target/stop/time'],
    ...indices.map((ix) => row(ix.name, t.filter((x) => x.id === ix.id))), row('All', t)]));
}
console.log('\nWin rate: exit premium above entry. Net: after costs. Avg win, avg loss and net per trade are % of the premium paid.');
function hm(m) { return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }

if (csv) {
  const t = (ms) => new Date(ms + 19800000).toISOString().slice(0, 16).replace('T', ' ');
  const lines = ['policy,index,entry_ist,exit_ist,side,strike,expiry,score,spot,iv_pct,entry,stop,target,index_stop,index_target,exit,how,pnl_pct,net_pct'];
  for (const [p, list] of Object.entries(all)) for (const x of list) {
    lines.push([p, x.id, t(x.entryT), t(x.exitT), x.side, x.k, x.expiry, x.score, x.spot.toFixed(2), (x.iv * 100).toFixed(2), x.ltp.toFixed(2), x.sl.toFixed(2), x.target.toFixed(2),
      x.idxStop.toFixed(2), x.idxTarget.toFixed(2), x.exitPx.toFixed(2), x.how, x.pct.toFixed(2), x.netPct.toFixed(2)].join(','));
  }
  writeFileSync(csv, lines.join('\n') + '\n');
  console.log(`Every trade written to ${csv}.`);
}
