import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlowBook, barStart } from '../lib/flow.js';

const IST = 330 * 60000, M5 = 300000;
const at = (h, m, s = 0) => Date.UTC(2026, 11, 8, h, m, s) - IST; // 8 Dec 2026, IST clock time

test('5-minute bars line up with the 09:15 open and stop outside the session', () => {
  assert.equal(barStart(at(9, 17, 30)), at(9, 15));
  assert.equal(barStart(at(10, 0)), at(10, 0));
  assert.equal(barStart(at(9, 10)), null);
  assert.equal(barStart(at(15, 30)), null);
});

test('ticks build the forming bar and split volume by uptick and downtick', () => {
  const fb = new FlowBook();
  fb.setSymbols(['AAA']);
  fb.setCandles('AAA', [[at(9, 15) - 86400000, 99, 100, 98, 99.5, 500], [at(9, 15), 100, 101, 99.5, 100.5, 1000]]);
  fb.onTick('AAA', { ltp: 100.5, vtt: 5000, t: at(9, 16), tbq: 900, tsq: 600, atp: 100.2 }); // baseline only
  fb.onTick('AAA', { ltp: 101.5, vtt: 5300, t: at(9, 18) });   // uptick, 300 bought, new high
  fb.onTick('AAA', { ltp: 101.0, vtt: 5400, t: at(9, 21) });   // downtick in the next bar, 100 sold
  fb.onTick('AAA', { ltp: 101.0, vtt: 5450, t: at(9, 22) });   // unchanged: same side as before
  fb.onTick('AAA', { ltp: 90, vtt: 9999, t: at(9, 16) });      // late tick for an older bar: ignored entirely
  const a = fb.toJSON().stocks.AAA;
  assert.equal(a.c.length, 3);
  assert.deepEqual(a.c[1], [at(9, 15), 100, 101.5, 99.5, 101.5, 1300]);
  assert.deepEqual(a.c[2], [at(9, 20), 101, 101, 101, 101, 150]);
  assert.deepEqual([a.tbq, a.tsq, a.atp], [900, 600, 100.2]);
  assert.deepEqual([a.tick.buy, a.tick.sell], [300, 150]);
  // A fresh fetch replaces the bars it covers and keeps newer tick-built ones.
  fb.setCandles('AAA', [[at(9, 15), 100, 101.6, 99.5, 101.2, 1350]]);
  const b = fb.toJSON().stocks.AAA;
  assert.deepEqual(b.c.map((x) => x[0]), [at(9, 15), at(9, 20)]);
  assert.equal(b.c[0][2], 101.6);
});

test('a new data source starts over, and fetches go to the stock waited on longest', async () => {
  const asked = [];
  const fb = new FlowBook({ fetchCandles: async (s) => { asked.push(s); return [[at(9, 15), 1, 2, 0.5, 1.5, 10]]; }, every: () => 60000 });
  fb.setSymbols(['AAA', 'BBB']); fb.setSource('yahoo');
  fb.pump(); fb.pump();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(asked, ['AAA', 'BBB']);
  fb.pump(); assert.equal(asked.length, 2, 'both fresh, nothing due');
  assert.equal(fb.covered(), 2);
  fb.setSource('upstox');
  assert.equal(fb.covered(), 0);
});

test('the book saves and restores for a warm start, keeping fetch times but not the volume base', () => {
  const fb = new FlowBook();
  fb.setSymbols(['AAA', 'BBB']); fb.setSource('upstox');
  fb.setCandles('AAA', [[at(9, 15), 100, 101, 99.5, 100.5, 1000]]);
  fb.onTick('AAA', { ltp: 100.5, vtt: 5000, t: at(9, 16), tbq: 900, tsq: 600, atp: 100.2 });
  fb.onTick('AAA', { ltp: 101.5, vtt: 5300, t: at(9, 18) });
  fb.setOi('AAA', 5500, 5000);
  const snap = JSON.parse(JSON.stringify(fb.snapshot()));
  assert.deepEqual(Object.keys(snap.stocks), ['AAA'], 'a stock with no candles yet is left out');
  const fb2 = new FlowBook();
  assert.equal(fb2.restore(snap), 1);
  assert.equal(fb2.source, 'upstox');
  assert.deepEqual(fb2.toJSON(), { ...fb.toJSON(), total: 1 });
  assert.equal(fb2.s.get('AAA').at, fb.s.get('AAA').at, 'fetched again only when due');
  // The first tick after the restart sets a new volume base: trades made while the server was down are not booked.
  fb2.onTick('AAA', { ltp: 102, vtt: 9000, t: at(9, 19) });
  assert.equal(fb2.toJSON().stocks.AAA.tick.buy, 300);
  fb2.onTick('AAA', { ltp: 102.5, vtt: 9100, t: at(9, 19, 30) });
  assert.equal(fb2.toJSON().stocks.AAA.tick.buy, 400);
  assert.equal(fb2.restore(null), 0); assert.equal(fb2.restore({ stocks: { X: { c: [] } } }), 0);
});
