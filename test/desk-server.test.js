// Server-side desk parts: session dates, the chain recorder, the option sweep, participant files and risk alerts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rmSync } from 'node:fs';
import * as A from '../public/js/analytics.js';
import { sessionDate, ivExpiry, chainSnapshot, OptionSweep, IvHistory, Participants, RiskWatch, Journal } from '../lib/desk.js';
import { parseParticipantOi } from '../lib/providers.js';

const ist = (s) => Date.parse(s + '+05:30');
const tmp = (name) => path.join(os.tmpdir(), `mr-desk-${name}-${process.pid}.json`);

function chain(spot = 1000, expiry = '2026-12-29', now = ist('2026-12-10T11:00:00')) {
  const T = A.yearsLeft(expiry, now), strikes = [];
  for (let k = 800; k <= 1200; k += 10) {
    strikes.push(A.chainRow(k, { oi: k === 1010 ? 4000 : 1000, chg: k === 1010 ? 3000 : 10, vol: k === 1010 ? 3000000 : 20000, ltp: +A.bsPrice(spot, k, T, 0.3, true).toFixed(2), ltpChg: 2, iv: 30 },
      { oi: 1000, chg: 10, vol: 2000, ltp: +A.bsPrice(spot, k, T, 0.3, false).toFixed(2), ltpChg: -2, iv: 30 }));
  }
  return { symbol: 'AAA', underlying: spot, expiry, expiries: ['2026-12-11', '2026-12-29', '2027-01-26'], lot: 500, strikes, source: 'upstox' };
}

test('session dates and the expiry used for the IV history', () => {
  assert.equal(sessionDate(ist('2026-12-10T11:00:00')), '2026-12-10');
  assert.equal(sessionDate(ist('2026-12-10T08:00:00')), '2026-12-09', 'before the open: the previous session');
  assert.equal(sessionDate(ist('2026-12-13T12:00:00')), '2026-12-11', 'Sunday: Friday');
  assert.equal(sessionDate(ist('2026-12-14T07:00:00')), '2026-12-11', 'Monday morning: Friday');
  assert.equal(ivExpiry(['2026-12-11', '2026-12-29', '2027-01-26'], ist('2026-12-10T11:00:00')), '2026-12-29');
  assert.equal(ivExpiry(['2026-12-11'], ist('2026-12-10T11:00:00')), '2026-12-11');
});

test('a chain snapshot keeps 31 strikes around the money and the headline numbers', () => {
  const s = chainSnapshot(chain(), ist('2026-12-10T11:00:00'));
  assert.equal(s.k.length, 31); assert.equal(s.atm, 1000); assert.equal(s.k[15], 1000);
  assert.equal(s.pcr, 0.93); assert.equal(s.iv, 30); assert.ok(s.str > 0 && s.ceLtp[15] > 0);
});

test('the option sweep visits each symbol in turn and records the day\'s IV after 14:30', async (t) => {
  const file = tmp('iv'); t.after(() => rmSync(file, { force: true }));
  const ivHist = new IvHistory(file), asked = [];
  const sweep = new OptionSweep({ getChain: async (sym, exp) => { asked.push([sym, exp]); return chain(1000, exp || '2026-12-11'); }, syms: () => ['AAA', 'BBB'], gap: () => 0, ivHist });
  sweep.setSource('upstox');
  await sweep.pump(ist('2026-12-10T11:00:00'));
  await sweep.pump(ist('2026-12-10T11:00:01'));
  assert.deepEqual(asked.map((x) => x[0]), ['AAA', 'BBB']);
  assert.equal(ivHist.get('AAA').length, 0, 'no IV recorded before 14:30');
  const j = sweep.toJSON(ist('2026-12-10T11:01:00'));
  assert.equal(j.done, 2); assert.equal(j.atm.AAA.expiry, '2026-12-11');
  assert.equal(j.unusual[0].k, 1010, 'the strike with the OI jump and heavy volume');
  asked.length = 0;
  await sweep.pump(ist('2026-12-10T14:45:00'));
  assert.deepEqual(asked, [['AAA', undefined], ['AAA', '2026-12-29']], 'the IV comes from the expiry a week or more away');
  assert.deepEqual(ivHist.get('AAA'), [['2026-12-10', 30]]);
  ivHist.record('AAA', '2026-12-09', 20); ivHist.record('AAA', '2026-12-08', 40);
  assert.equal(ivHist.rank('AAA', 30, '2026-12-10').rank, 50);
});

test('participant files: fetched once, holidays remembered, recent gaps retried later', async (t) => {
  const file = tmp('part'); t.after(() => rmSync(file, { force: true }));
  const csv = (fl) => `"Participant wise Open Interest"\nClient Type,Future Index Long,Future Index Short\t,Option Index Call Long\nClient,10,20,5\nDII,1,2,0\nFII,${fl},300,7\nPro,4,5,6\nTOTAL,1,1,1\n`;
  assert.deepEqual(parseParticipantOi(csv(100)).FII, { futIdxLong: 100, futIdxShort: 300, ceIdxLong: 7 });
  const asked = [];
  const p = new Participants({ file, keep: 5, pause: 0, fetchDay: async (d) => { asked.push(d); return d === '2026-12-08' ? null : parseParticipantOi(csv(+d.slice(-2))); } });
  const now = ist('2026-12-10T12:00:00');
  await p.refresh(now);
  assert.ok(!asked.includes('2026-12-10'), 'today\'s file is not out before the evening');
  assert.equal(asked[0], '2026-12-09');
  const days = p.toJSON().days;
  assert.equal(days.length, 5); assert.equal(days.at(-1).date, '2026-12-09'); assert.equal(days.at(-1).rows.FII.futIdxLong, 9);
  assert.ok(!days.some((d) => d.date === '2026-12-08'));
  asked.length = 0;
  await p.refresh(now + 60000);
  assert.deepEqual(asked, [], 'nothing new to fetch; the gap on the 8th is not retried within two hours');
  await p.refresh(now + 3 * 3600e3);
  assert.deepEqual(asked, ['2026-12-08'], 'a recent gap is tried again later');
});

test('risk alerts fire once on P&L and price levels', async (t) => {
  const file = tmp('risk'); t.after(() => rmSync(file, { force: true }));
  const sent = [];
  let pnl = -2000, nifty = 26100;
  const w = new RiskWatch({ file, getPositions: async () => [{ pnl }, { pnl: 500 }], spotOf: (s) => (s === 'NIFTY' ? nifty : NaN), notify: (a) => sent.push(a) });
  assert.throws(() => w.add({ kind: 'nope', value: 1 }));
  const stop = w.add({ kind: 'pnl-below', value: -3000, note: 'daily stop' });
  w.add({ kind: 'spot-below', sym: 'nifty', value: 26000 });
  await w.check();
  assert.equal(sent.length, 0); assert.equal(w.lastPnl, -1500);
  pnl = -4000; nifty = 25990;
  await w.check();
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /P&L −₹3,500 reached your stop of −₹3,000 \(daily stop\)/);
  assert.match(sent[1].text, /NIFTY at 25,990.00 crossed your level 26,000.00/);
  await w.check();
  assert.equal(sent.length, 2, 'each rule fires once');
  w.update(stop.id, { active: true });
  await w.check();
  assert.equal(sent.length, 3, 'turned on again, it fires again');
});

test('journal entries are cleaned and kept', (t) => {
  const file = tmp('journal'); t.after(() => rmSync(file, { force: true }));
  const j = new Journal(file);
  const a = j.upsert({ date: '2026-12-10', sym: 'banknifty fut', side: 'short', qty: '30', entry: '59000', exit: '58800', fees: '', notes: 'x'.repeat(2000) });
  assert.deepEqual([a.sym, a.side, a.qty, a.entry, a.exit, a.fees, a.notes.length], ['BANKNIFTY FUT', 'short', 30, 59000, 58800, 0, 1000]);
  assert.equal(A.tradePnl(a), 6000);
  assert.throws(() => j.upsert({ date: '10/12/2026', sym: 'X' }));
  assert.throws(() => j.upsert({ date: '2026-12-10', sym: '' }));
  j.upsert({ ...a, exit: 58900 });
  assert.equal(j.trades.length, 1); assert.equal(j.trades[0].exit, 58900);
  assert.equal(j.remove(a.id), true); assert.equal(j.trades.length, 0);
});
