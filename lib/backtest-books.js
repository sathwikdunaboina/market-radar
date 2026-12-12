// Backtest of the Book picks setups (bookDaily and valueArea80 in public/js/analytics.js) on past candles from Yahoo
// Finance: daily candles for the swing setups, 5-minute candles (Yahoo keeps 60 days) for the value-area rule.
// Results are measured on the stock's price in risks (R): +2 is a target reached, −1 a full stop, after a cost.
// Past option chains are not freely available, so the option structure each pick would use is not replayed: a
// spread's result is not the stock's. The quiet-range squeeze is measured by whether the stock went on to close
// beyond one expected move within three weeks, against the same measure on every stock and day; whether a straddle
// would have paid depends on its price, which cannot be replayed.
import * as A from '../public/js/analytics.js';

export const BOOK_COST = 0.001; // a round trip in the stock or its futures, about 0.1% of the price with slippage
export const WINDOW = 90;       // daily bars each signal sees, as many as the live screen has
export const RANGE_SESSIONS = 15, RANGE_DAYS = 21; // the range test: about three weeks
const BAR = 300000, EXIT_MIN = 15 * 60 + 15;

// One swing trade: signal at bar i's close, entry at the next open unless price has run more than `chase` ATRs from
// the signal close or is past the stop already (the trade is missed). Exit at the stop or target, or at the close
// after `hold` sessions. When a bar touches both, the stop is taken first. null: the data ends before the exit.
export function simulateSwing(c, i, s, r = A.BOOK_RULES, cost = BOOK_COST) {
  const e = c[i + 1], dir = s.dir;
  if (!e || i + r.hold > c.length - 1) return null;
  const entry = e[A.O];
  if (Math.abs(entry - s.entry) > r.chase * s.atr || dir * (entry - s.stop) <= 0) return { missed: true };
  const risk = dir * (entry - s.stop);
  let exit = null, how = 'time', j = i + 1;
  for (; j <= i + r.hold; j++) {
    const x = c[j];
    if (j > i + 1 && dir * (x[A.O] - s.stop) <= 0) { exit = x[A.O]; how = 'stop'; break; }
    if (j > i + 1 && dir * (x[A.O] - s.target) >= 0) { exit = x[A.O]; how = 'target'; break; }
    if (dir * ((dir > 0 ? x[A.L] : x[A.H]) - s.stop) <= 0) { exit = s.stop; how = 'stop'; break; }
    if (dir * ((dir > 0 ? x[A.H] : x[A.L]) - s.target) >= 0) { exit = s.target; how = 'target'; break; }
  }
  if (exit == null) { j = i + r.hold; exit = c[j][A.C]; }
  return { entry, exit, how, R: (dir * (exit - entry) - cost * entry) / risk, bars: j - i };
}
// Did the stock close inside one expected move either way (from its 20-day volatility) for the next three weeks?
// null: not enough data.
export function staysInside(c, i) {
  if (i + RANGE_SESSIONS > c.length - 1 || i < 25) return null;
  const hv = A.histVol(c.slice(Math.max(0, i - 60), i + 1).map((x) => x[A.C]), 20), p = c[i][A.C];
  if (!(hv > 0)) return null;
  const em = A.expectedMove(p, hv, RANGE_DAYS);
  for (let j = i + 1; j <= i + RANGE_SESSIONS; j++) if (Math.abs(c[j][A.C] - p) > em) return { inside: false, bars: j - i };
  return { inside: true, bars: RANGE_SESSIONS };
}
// Nifty's trend (dailyTrend) at the close of each day, by IST date key.
export function trendByDay(nifty) {
  const out = new Map();
  for (let j = 0; j < (nifty || []).length; j++) out.set(A.istDateKey(nifty[j][A.T]), A.dailyTrend(nifty.slice(Math.max(0, j - WINDOW + 1), j + 1)));
  return out;
}
const prevTrend = (byDay, key) => { let t = 0; for (const [k, v] of byDay) { if (k >= key) break; t = v; } return t; };

// Every daily setup on every stock and day from fromKey to toKey. Returns {trades, missed, ranges, base}: ranges are
// the squeeze setups' inside tests, base the same test on every stock and day.
export function runDaily(daily, nifty, { fromKey, toKey, rules = A.BOOK_RULES, cost = BOOK_COST } = {}) {
  const trend = trendByDay(nifty), trades = [], ranges = [], base = [];
  let missed = 0;
  for (const [sym, c] of Object.entries(daily)) {
    for (let i = WINDOW - 1; i < c.length - 1; i++) {
      const day = A.istDateKey(c[i][A.T]);
      if (day < fromKey || day > toKey) continue;
      const fit = (dir) => A.marketFit(dir, trend.get(day) ?? 0);
      const b = staysInside(c, i);
      if (b) base.push({ day, inside: b.inside });
      for (const s of A.bookDaily(c.slice(i - WINDOW + 1, i + 1), rules)) {
        if (s.id === 'range') { if (b) ranges.push({ sym, day, inside: b.inside, fit: fit(0) }); continue; }
        const t = simulateSwing(c, i, s, rules, cost);
        if (!t) continue;
        if (t.missed) { missed++; continue; }
        trades.push({ sym, day, id: s.id, dir: s.dir, fit: fit(s.dir), strength: s.strength, ...t });
      }
    }
  }
  return { trades, missed, ranges, base };
}
// The value-area rule on every stock and session: entry at the open of the bar after the signal, exit at the stop,
// the target or the 15:10 bar's close.
export function runIntraday(intra, nifty, { fromKey, toKey, rules = A.BOOK_RULES, cost = BOOK_COST } = {}) {
  const trend = trendByDay(nifty), trades = [];
  for (const [sym, bars] of Object.entries(intra)) {
    const days = new Map();
    for (const x of bars) {
      const m = A.istParts(x[A.T]).min;
      if (m < A.SESSION_OPEN || m >= A.SESSION_CLOSE || !(x[A.V] >= 0)) continue;
      const k = A.istDateKey(x[A.T]);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(x);
    }
    const keys = [...days.keys()].sort();
    for (let d = 1; d < keys.length; d++) {
      const day = keys[d];
      if (day < fromKey || day > toKey) continue;
      const today = days.get(day), s = A.valueArea80(days.get(keys[d - 1]), today, rules);
      if (!s) continue;
      const k0 = today.findIndex((x) => x[A.T] >= s.at);
      if (k0 < 0 || A.istParts(today[k0][A.T]).min >= EXIT_MIN) continue;
      const dir = s.dir, entry = today[k0][A.O];
      if (dir * (entry - s.stop) <= 0) continue;
      const risk = dir * (entry - s.stop);
      let exit = null, how = 'time', last = today[k0];
      for (let k = k0; k < today.length; k++) {
        const x = today[k];
        if (A.istParts(x[A.T]).min >= EXIT_MIN) break;
        last = x;
        if (dir * ((dir > 0 ? x[A.L] : x[A.H]) - s.stop) <= 0) { exit = s.stop; how = 'stop'; break; }
        if (dir * ((dir > 0 ? x[A.H] : x[A.L]) - s.target) >= 0) { exit = s.target; how = 'target'; break; }
      }
      if (exit == null) exit = last[A.C];
      trades.push({ sym, day, id: 'value80', dir, fit: A.marketFit(dir, prevTrend(trend, day)), strength: s.strength, rr: s.rr, entry, exit, how, R: (dir * (exit - entry) - cost * entry) / risk, entryT: today[k0][A.T] });
    }
  }
  return trades;
}
// Results in risks: win rate, average win and loss, net R a trade (the expectancy), profit factor and exits.
export function summarizeR(t) {
  const wins = t.filter((x) => x.R > 0), losses = t.filter((x) => x.R <= 0), sum = (a) => a.reduce((s, x) => s + x.R, 0);
  const gw = sum(wins), gl = -sum(losses);
  return {
    trades: t.length, wins: wins.length, winRate: t.length ? (wins.length / t.length) * 100 : NaN,
    avgWin: wins.length ? gw / wins.length : NaN, avgLoss: losses.length ? -gl / losses.length : NaN, perTrade: t.length ? sum(t) / t.length : NaN,
    profitFactor: gl > 0 ? gw / gl : null, target: t.filter((x) => x.how === 'target').length, stop: t.filter((x) => x.how === 'stop').length, time: t.filter((x) => x.how === 'time').length,
  };
}

// ---------- command line: node backtest.js --books [--data file.json] [--save] ----------
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const brief = (t) => { const s = summarizeR(t); return { trades: s.trades, wins: s.wins, winRate: r2(s.winRate), avgWin: r2(s.avgWin), avgLoss: r2(s.avgLoss), perTrade: r2(s.perTrade), profitFactor: r2(s.profitFactor), target: s.target, stop: s.stop, time: s.time }; };
const moved = (a) => (a.length ? r2((a.filter((x) => !x.inside).length / a.length) * 100) : null); // % that left the range
export function bookSummary(daily, intraday, sessions) {
  const groups = (t) => ({
    all: brief(t), long: brief(t.filter((x) => x.dir > 0)), short: brief(t.filter((x) => x.dir < 0)),
    withMarket: brief(t.filter((x) => x.fit > 0)), flat: brief(t.filter((x) => x.fit === 0)), against: brief(t.filter((x) => x.fit < 0)),
    halves: sessions.map(([label, from, to]) => ({ label, ...brief(t.filter((x) => x.day >= from && x.day <= to)) })),
  });
  const ids = ['pullback', 'breakout'];
  const out = { setups: Object.fromEntries(ids.map((id) => [id, groups(daily.trades.filter((x) => x.id === id))])), missed: daily.missed };
  if (intraday) out.setups.value80 = groups(intraday);
  const span = (a, from, to) => a.filter((x) => x.day >= from && x.day <= to);
  out.range = { tests: daily.ranges.length, moved: moved(daily.ranges), base: { tests: daily.base.length, moved: moved(daily.base) },
    halves: sessions.map(([label, from, to]) => ({ label, tests: span(daily.ranges, from, to).length, moved: moved(span(daily.ranges, from, to)), base: moved(span(daily.base, from, to)) })) };
  return out;
}

export async function cli(argv, universe, { yahooChart, mapLimit, writeFileSync, readFileSync, existsSync, saveTo }) {
  const arg = (name, dflt) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : dflt; };
  const now = Date.now(), DAY = 86400000, fno = [...new Set((universe.sectors.find((s) => s.fno) || { stocks: [] }).stocks)];
  const nsym = (universe.indices.find((x) => x.id === 'NIFTY') || { yahoo: '^NSEI' }).yahoo;
  const chart = async (sym, p) => { for (let k = 0; ; k++) { try { return (await yahooChart(sym, p)).candles; } catch (e) { if (k === 2) throw new Error(`${sym}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * (k + 1))); } } };
  const file = arg('data');
  let data;
  if (file && existsSync(file)) data = JSON.parse(readFileSync(file));
  else {
    console.log(`Downloading two years of daily candles and 60 days of 5-minute candles from Yahoo Finance for Nifty and ${fno.length} F&O stocks (a few minutes)…`);
    const intraP = { interval: '5m', period1: Math.floor((now - 59 * DAY) / 1000), period2: Math.floor(now / 1000) };
    data = { kind: 'books', at: now, nifty: await chart(nsym, { range: '2y', interval: '1d' }), daily: {}, intra: {}, missing: [] };
    let done = 0;
    await mapLimit(fno, 6, async (sym) => {
      try { data.daily[sym] = await chart(sym + '.NS', { range: '2y', interval: '1d' }); data.intra[sym] = await chart(sym + '.NS', intraP); } catch { data.missing.push(sym); }
      if (++done % 50 === 0) console.log(`  ${done} of ${fno.length}`);
    });
    if (file) writeFileSync(file, JSON.stringify(data));
  }
  if (data.kind !== 'books') { console.error(`${file} does not hold Book picks candles: use another --data file.`); process.exit(1); }
  // Complete sessions only: a day still trading would end its trades early.
  const today = A.istDateKey(now), open = A.marketStatus(now).open || A.istParts(now).min < A.SESSION_CLOSE;
  const lastKey = (c) => { const k = A.istDateKey(c[c.length - 1][A.T]); return k === today && open ? null : k; };
  for (const c of [data.nifty, ...Object.values(data.daily)]) if (c.length && !lastKey(c)) c.pop();
  const nDays = [...new Set(data.nifty.map((x) => A.istDateKey(x[A.T])))].sort();
  const fromKey = arg('from', nDays[Math.min(nDays.length - 1, WINDOW - 1)]), toKey = arg('to', nDays[nDays.length - 1]);
  const daily = runDaily(data.daily, data.nifty, { fromKey, toKey });
  const iDays = [...new Set(Object.values(data.intra).flatMap((c) => c.map((x) => A.istDateKey(x[A.T]))))].filter((k) => k < today || !open).sort();
  const iFrom = iDays[1], iTo = iDays[iDays.length - 1];
  const intraday = iDays.length > 1 ? runIntraday(data.intra, data.nifty, { fromKey: iFrom, toKey: iTo }) : [];
  // Halves of the daily period, to see whether a result holds in both.
  const tested = nDays.filter((k) => k >= fromKey && k <= toKey), cut = Math.ceil(tested.length / 2);
  const fd = (k) => new Date(k + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const halves = [[`${fd(tested[0])} – ${fd(tested[cut - 1])}`, tested[0], tested[cut - 1]], [`${fd(tested[cut])} – ${fd(tested[tested.length - 1])}`, tested[cut], tested[tested.length - 1]]];
  const sum = bookSummary(daily, intraday, halves);
  // value80's 60 days do not fall into the daily halves: split its own period instead.
  const iCut = Math.ceil((iDays.length - 1) / 2), iTested = iDays.slice(1);
  if (sum.setups.value80) sum.setups.value80.halves = [[iTested[0], iTested[iCut - 1]], [iTested[iCut], iTested[iTested.length - 1]]].map(([a, b]) => ({ label: `${fd(a)} – ${fd(b)}`, ...brief(intraday.filter((x) => x.day >= a && x.day <= b)) }));

  const f2 = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(2) : '–');
  const row = (label, s) => [label, s.trades, (Number.isFinite(s.winRate) ? s.winRate.toFixed(1) : '–') + '%', f2(s.avgWin), f2(s.avgLoss), f2(s.perTrade), s.profitFactor == null ? '–' : s.profitFactor.toFixed(2), `${s.target}/${s.stop}/${s.time}`];
  const table = (rows) => { const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length))); return rows.map((r) => r.map((v, i) => (i ? String(v).padStart(w[i]) : String(v).padEnd(w[i]))).join('  ')).join('\n'); };
  console.log(`\nBook picks backtest on ${Object.keys(data.daily).length} F&O stocks. Daily setups ${fd(fromKey)} to ${fd(toKey)} (${tested.length} sessions); value area ${fd(iFrom)} to ${fd(iTo)} (${iTested.length} sessions).`);
  console.log(`Results in risks (R) on the stock's price after ${(BOOK_COST * 100).toFixed(1)}% costs: +${A.BOOK_RULES.targetR} at the target, −1 at the stop. Swing trades enter at the next open and are held up to ${A.BOOK_RULES.hold} sessions. ${daily.missed} signals were missed because the next open had run too far.`);
  if (data.missing && data.missing.length) console.log(`No candles for ${data.missing.length} stocks: ${data.missing.join(', ')}`);
  const head = ['', 'Trades', 'Win rate', 'Avg win', 'Avg loss', 'Net R/trade', 'Profit factor', 'Target/stop/time'];
  for (const [id, g] of Object.entries(sum.setups)) {
    console.log(`\n${A.BOOK_SETUPS[id].name} (${A.BOOK_SETUPS[id].author})`);
    console.log(table([head, row('All', g.all), row('Long', g.long), row('Short', g.short), row('With Nifty trend', g.withMarket), row('Nifty flat', g.flat), row('Against Nifty', g.against), ...g.halves.map((h) => row(h.label, h))]));
  }
  const rg = sum.range;
  console.log(`\nQuiet range squeeze (${A.BOOK_SETUPS.range.author}): closed beyond one expected move within ${RANGE_SESSIONS} sessions after ${rg.moved}% of ${rg.tests} setups, against ${rg.base.moved}% of all ${rg.base.tests} stock-days. Halves: ${rg.halves.map((h) => `${h.label} ${h.moved}% of ${h.tests} (all stock-days ${h.base}%)`).join('; ')}.`);
  if (argv.includes('--save')) {
    const out = { at: now, cost: BOOK_COST, rules: A.BOOK_RULES, stocks: Object.keys(data.daily).length, daily: { from: fromKey, to: toKey, sessions: tested.length }, intraday: { from: iFrom, to: iTo, sessions: iTested.length }, rangeSessions: RANGE_SESSIONS, ...sum };
    writeFileSync(saveTo, JSON.stringify(out, null, 1) + '\n');
    console.log('\nSummary saved to public/backtest-books.json, which the Book picks screen shows.');
  }
}
