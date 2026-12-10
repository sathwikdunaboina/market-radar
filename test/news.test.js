// News screen: feed parsing, matching headlines to stocks, reading headlines with word rules, the news day, the
// per-stock summary, the news desk and the index movers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import * as A from '../public/js/analytics.js';
import * as demo from '../public/js/demo.js';
import { parseFeed, parseFeedList, buildMatcher, coreName, NewsDesk, decodeEntities } from '../lib/news.js';
import { readHeadline } from '../public/js/headlines.js';

const ist = (s) => Date.parse(s + '+05:30');
const NAMES = JSON.parse(readFileSync(new URL('../public/stock-names.json', import.meta.url), 'utf8'));

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Markets</title>
<item><title><![CDATA[Tata Steel shares rise as steel prices firm up]]></title><link>https://example.com/a</link><pubDate>Thu, 10 Dec 2026 04:30:00 GMT</pubDate></item>
<item><title>L&amp;T wins &#8377;5,000 crore order - Mint</title><link>https://news.google.com/rss/articles/x</link><source url="https://www.livemint.com">Mint</source><pubDate>Thu, 10 Dec 2026 05:00:00 GMT</pubDate></item>
<item><title>Too short</title><link>https://example.com/c</link></item>
<item><title>A headline with a script link inside</title><link>javascript:alert(1)</link></item>
</channel></rss>`;
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Infosys signs a large deal with a European bank</title><link rel="alternate" href="https://example.org/i"/><updated>2026-12-10T06:00:00Z</updated></entry></feed>`;

test('RSS and Atom feeds: titles, links, sources and times', () => {
  const r = parseFeed(RSS);
  assert.equal(r.length, 3, 'a title under 12 characters is dropped');
  assert.deepEqual(r[0], { title: 'Tata Steel shares rise as steel prices firm up', link: 'https://example.com/a', source: 'example.com', at: Date.parse('2026-12-10T04:30:00Z') });
  assert.equal(r[1].title, 'L&T wins ₹5,000 crore order', 'entities decoded and " - Source" removed');
  assert.equal(r[1].source, 'Mint');
  assert.equal(r[2].link, '', 'only http(s) links are kept');
  const a = parseFeed(ATOM);
  assert.equal(a[0].link, 'https://example.org/i'); assert.equal(a[0].at, Date.parse('2026-12-10T06:00:00Z'));
  assert.equal(decodeEntities('&quot;A&quot; &#x27;B&#x27; &nbsp;&unknown;'), '"A" \'B\'  &unknown;');
  assert.deepEqual(parseFeedList('Pulse|https://a.example/feed.xml, https://www.livemint.com/rss/markets\nftp://x'), [
    { name: 'Pulse', url: 'https://a.example/feed.xml' }, { name: 'Mint', url: 'https://www.livemint.com/rss/markets' }]);
});

test('headlines are matched to stocks by name, short name and symbol; the longer name wins', () => {
  const m = buildMatcher(NAMES);
  assert.equal(coreName('The Federal Bank Limited'), 'Federal Bank');
  assert.equal(coreName('Nestlé India Limited'), 'Nestle India');
  const cases = [
    ['SBI Life shares jump after results', ['SBILIFE']],
    ['State Bank of India raises lending rates', ['SBIN']],
    ['Bank of India Q2 profit rises', ['BANKINDIA']],
    ['L&T Finance gets RBI nod; L&T wins big order', ['LTF', 'LT']],
    ['Reliance Power shares hit upper circuit', []],
    ['RIL to demerge its new energy arm', ['RELIANCE']],
    ['Zomato parent Eternal falls 5%', ['ETERNAL']],
    ['BSE Sensex closes higher', []],
    ['BSE Ltd shares up 6% on volumes', ['BSE']],
    ['TCS, Infosys gain as the rupee weakens', ['TCS', 'INFY']],
    ['Titan Company jewellery sales up 20%', ['TITAN']],
    ["Dr Reddy's recalls a drug in the US", ['DRREDDY']],
    ['Adani Ports, Adani Green rally on bond deal', ['ADANIPORTS', 'ADANIGREEN']],
    ['Public sector banks rally; PSB index up', []],
  ];
  for (const [t, want] of cases) assert.deepEqual(m(t), want, t);
});

test('the news day starts at the previous session close and turns over at 08:00 on weekdays', () => {
  const w = (s) => { const x = A.newsWindow(ist(s)); return [x.day, new Date(x.since).toISOString()]; };
  assert.deepEqual(w('2026-12-10T10:00:00'), ['2026-12-10', '2026-12-09T10:00:00.000Z'], 'Thursday: since Wednesday 15:30 IST');
  assert.deepEqual(w('2026-12-10T07:59:00'), ['2026-12-09', '2026-12-08T10:00:00.000Z'], 'before 08:00: still the day before');
  assert.deepEqual(w('2026-12-12T12:00:00'), ['2026-12-11', '2026-12-10T10:00:00.000Z'], 'Saturday: Friday\'s news day');
  assert.deepEqual(w('2026-12-14T09:00:00'), ['2026-12-14', '2026-12-11T10:00:00.000Z'], 'Monday: since Friday 15:30');
});

test('per-stock summary: score, tone, strength and the reason of the strongest reading', () => {
  const items = [
    { id: 'a', at: 3, syms: ['AAA'], read: [{ symbol: 'AAA', tone: 'positive', strength: 2, reason: 'Order win.' }, { symbol: 'MARKET', tone: 'positive', strength: 1, reason: 'x' }] },
    { id: 'b', at: 5, syms: ['AAA'], read: [{ symbol: 'AAA', tone: 'positive', strength: 3, reason: 'Big order.' }] },
    { id: 'c', at: 4, syms: ['BBB'], read: [{ symbol: 'BBB', tone: 'positive', strength: 1, reason: 'Upgrade.' }, { symbol: 'CCC', tone: 'negative', strength: 2, reason: 'Probe.' }] },
    { id: 'd', at: 6, syms: ['BBB'], read: [{ symbol: 'BBB', tone: 'negative', strength: 1, reason: 'Downgrade.' }] },
    { id: 'e', at: 7, syms: ['DDD'], read: null },
    { id: 'f', at: 8, syms: ['EEE'], read: [] },
  ];
  const s = Object.fromEntries(A.newsSummary(items).map((x) => [x.sym, x]));
  assert.deepEqual([s.AAA.score, s.AAA.tone, s.AAA.strength, s.AAA.reason, s.AAA.n], [5, 'positive', 3, 'Big order.', 2]);
  assert.deepEqual([s.BBB.score, s.BBB.tone, s.BBB.n, s.BBB.reason], [0, 'mixed', 2, 'Upgrade., but downgrade.'], 'mixed: both sides');
  assert.deepEqual([s.CCC.tone, s.CCC.score, s.CCC.reason], ['negative', -2, 'Probe.']);
  assert.equal(s.DDD.tone, null, 'not read yet: listed by name match, no reading');
  assert.equal(s.EEE, undefined, 'read, with no effect on the stock');
  assert.equal(s.MARKET, undefined);
  assert.equal(A.newsSummary(items)[0].sym, 'AAA', 'strongest news first');
});

test('news desk: keeps the day\'s headlines once, searches big movers, reads each headline', async (t) => {
  const file = path.join(os.tmpdir(), `mr-news-${process.pid}.json`);
  t.after(() => rmSync(file, { force: true }));
  let now = ist('2026-12-10T10:00:00');
  const feed = (items) => `<rss><channel>${items.map(([title, at]) => `<item><title>${title}</title><link>https://example.com/${encodeURIComponent(title)}</link><pubDate>${new Date(at).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const pages = {
    'https://feed.example/a': feed([['Tata Steel bags a large export order', ist('2026-12-10T09:00:00')], ['Old news about Infosys from Tuesday', ist('2026-12-08T11:00:00')]]),
    'https://feed.example/b': feed([['Tata Steel bags a large export order!', ist('2026-12-10T09:05:00')], ['Rupee opens flat against the dollar', ist('2026-12-10T09:10:00')]]),
  };
  const asked = [];
  const fetchText = async (url) => { asked.push(url); if (url.startsWith('https://search.example/')) return feed([['Why the stock jumped today, explained', now - 60000]]); if (!pages[url]) throw new Error('HTTP 404 from feed.example'); return pages[url]; };
  const names = { TATASTEEL: 'Tata Steel Limited', INFY: 'Infosys Limited', SBIN: 'State Bank of India' };
  const desk = new NewsDesk({
    fetchText, feeds: parseFeedList('A|https://feed.example/a\nB|https://feed.example/b\nC|https://feed.example/c'), names: () => names, movers: () => ['SBIN'],
    file, searchUrl: 'https://search.example/?q={q}', now: () => now,
  });
  await desk.refresh();
  let j = desk.toJSON();
  assert.deepEqual(j.items.map((i) => i.title).sort(), ['Rupee opens flat against the dollar', 'Tata Steel bags a large export order', 'Why the stock jumped today, explained']);
  assert.deepEqual(j.items.find((i) => i.title.startsWith('Why')).syms, ['SBIN'], 'a mover\'s search result is tied to it');
  assert.ok(asked.some((u) => u.includes(encodeURIComponent('"State Bank of India" shares'))));
  assert.deepEqual(j.feeds.map((f) => f.ok), [true, true, false]);
  assert.match(j.feeds[2].error, /404/);
  assert.ok(j.items.every((it) => Array.isArray(it.read)), 'every headline is read as it arrives');
  assert.deepEqual(j.stocks.map((s) => [s.sym, s.tone, s.reason]), [['TATASTEEL', 'positive', 'Wins an order or contract'], ['SBIN', 'neutral', '']]);
  assert.deepEqual(j.items.find((i) => i.title.startsWith('Rupee')).read.map((e) => [e.symbol, e.tone]), [['MARKET', 'neutral']]);
  // Next refresh: nothing new, and the mover is not searched again within three hours.
  now += 10 * 60000; asked.length = 0;
  await desk.refresh();
  assert.equal(desk.toJSON().items.length, 3);
  assert.ok(!asked.some((u) => u.startsWith('https://search.example/')));
  await new Promise((r) => setTimeout(r, 2100)); // the file is written at most every two seconds
  const again = new NewsDesk({ fetchText: async () => '<rss></rss>', feeds: [], names: () => names, file, now: () => now });
  assert.equal(again.toJSON().items.length, 3, 'headlines survive a restart');
  assert.equal(again.toJSON().stocks[0].tone, 'positive', 'and are read again on loading');
  // The next news day drops yesterday's headlines.
  now = ist('2026-12-11T08:30:00');
  await again.refresh();
  assert.equal(again.toJSON().items.length, 0);
});

// [headline, stocks it names, expected reading: tone, or 'market <tone>', or 'none']
const HEADLINES = [
  ['Acme Infra bags ₹2,500 crore order from NHAI', 1, 'positive'],
  ['Acme Tech Q2 profit rises 12%, beats estimates', 1, 'positive'],
  ['Beta Soft Q2 profit falls 3%, misses estimates', 1, 'negative'],
  ['Gamma IT profit rises 5% but revenue misses estimates', 1, 'neutral'],
  ['Delta Bank profit falls but revenue rises', 1, 'negative'],
  ['Jefferies upgrades Acme Telecom to buy, raises target to ₹2,100', 1, 'positive'],
  ['Morgan Stanley downgrades Acme Paints, cuts target price', 1, 'negative'],
  ['SEBI imposes penalty on Acme Holdings', 1, 'negative'],
  ['SAT quashes SEBI penalty on Acme Holdings', 1, 'positive'],
  ['Acme Pay denies report of ED probe', 1, 'neutral'],
  ['ED raids offices of Acme Motors', 1, 'negative'],
  ['Promoter releases pledge on 2% stake in Acme Tyres', 1, 'positive'],
  ['Acme Metals board to consider fourth interim dividend', 1, 'positive'],
  ['Acme Industries schedules board meeting to consider fund raising', 1, 'neutral'],
  ['Acme Auto shares jump 3%', 1, 'neutral'],
  ['Epsilon Bank CEO resigns amid accounting lapses', 1, 'negative'],
  ['Acme Pharma gets USFDA approval for generic drug', 1, 'positive'],
  ['Beta Pharma unit gets warning letter from USFDA', 1, 'negative'],
  ['Acme Cars November sales rise 10%', 1, 'positive'],
  ['Fire at Acme Petroleum refinery halts output', 1, 'negative'],
  ['Zeta Bank Q3 loss narrows to ₹200 crore', 1, 'positive'],
  ['Acme Mobile reports net loss of ₹7,000 crore, loss widens', 1, 'negative'],
  ['Profit booking drags Acme Tech lower', 1, 'neutral'],
  ['Acme Mining OFS: government to sell 2% stake', 1, 'negative'],
  ['Fine Chemicals Q2 profit rises 20%', 1, 'positive'],
  ['Acme Finance Q2 results: profit up 25% vs loss last year', 1, 'positive'],
  ['Sensex falls 600 points; Acme Industries, Delta Bank drag', 2, 'market neutral'],
  ['Stocks to watch: Acme, Beta, Gamma, Delta, Epsilon', 5, 'market neutral'],
  ['FIIs turn net buyers, pump ₹3,000 crore into Indian equities', 0, 'market positive'],
  ['FPIs pull out ₹10,000 crore from Indian stocks in November', 0, 'market negative'],
  ['RBI cuts repo rate by 25 bps', 0, 'market positive'],
  ['Rupee falls to record low against the dollar', 0, 'market negative'],
  ['Crude oil climbs 2% on supply worries', 0, 'market negative'],
  ['Retail inflation eases to 3.1% in November', 0, 'market positive'],
  ['US announces new tariffs on Indian goods', 0, 'market negative'],
  ['India and US sign trade deal, tariffs cut', 0, 'market positive'],
  ['Celebrity wedding photos go viral', 0, 'none'],
];
test('word rules read headlines: direction for each stock, or for the market', () => {
  for (const [title, n, want] of HEADLINES) {
    const syms = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].slice(0, n), r = readHeadline(title, syms);
    const got = !r.length ? 'none' : r[0].symbol === 'MARKET' ? `market ${r[0].tone}` : r[0].tone;
    assert.equal(got, want, title);
    if (r.length && r[0].symbol !== 'MARKET') assert.deepEqual(r.map((e) => e.symbol), syms, 'one reading per named stock');
  }
});
test('word rules: strength, reasons and the words they came from', () => {
  const [big] = readHeadline('Acme Steel wins its largest-ever export order', ['AAA']);
  assert.deepEqual([big.tone, big.strength, big.reason], ['positive', 3, 'Wins an order or contract'], '"largest" adds strength');
  assert.deepEqual(big.words, ['wins its largest-ever export order']);
  const [two] = readHeadline('Acme Tech Q2 profit rises 8%, beats estimates', ['AAA']);
  assert.deepEqual([two.strength, two.reason], [2, 'Results above estimates; profit up']);
  const [mix] = readHeadline('Delta Bank profit falls but revenue rises', ['AAA']);
  assert.deepEqual([mix.tone, mix.strength, mix.reason], ['negative', 1, 'Profit down; but sales or margins up'], 'news both ways is weaker');
  const [fraud] = readHeadline('Lenders flag fraud at Acme Engineering', ['AAA']);
  assert.equal(fraud.strength, 3);
  assert.equal(readHeadline('Gamma IT profit rises but revenue misses estimates', ['AAA'])[0].reason, 'Mixed: profit up, but results below estimates');
});

test('index weights: refitted to daily moves, and points per member', () => {
  const day = 86400000, t0 = ist('2026-08-03T15:30:00'), n = 100;
  const true_ = { AAA: 0.5, BBB: 0.3, CCC: 0.2 };
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const members = { AAA: [], BBB: [], CCC: [] }, index = [];
  const px = { AAA: 100, BBB: 200, CCC: 50 };
  let lvl = 10000;
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (const s of Object.keys(px)) { const x = rnd() * 0.04; if (i) { px[s] *= 1 + x; r += true_[s] * x; } members[s].push([t0 + i * day, px[s], px[s], px[s], px[s], 1000]); }
    if (i) lvl *= 1 + r;
    index.push([t0 + i * day, lvl, lvl, lvl, lvl, 0]);
  }
  const listed = { AAA: 34, BBB: 33, CCC: 33 }; // a poor starting guess
  const W = A.indexWeights(index, members, listed);
  assert.equal(W.fitted, true); assert.ok(W.r2 > 0.99);
  for (const s of Object.keys(true_)) assert.ok(Math.abs(W.weights[s] - true_[s]) < 0.03, `${s} ${W.weights[s]}`);
  const flat = A.indexWeights(index.slice(0, 10), members, listed);
  assert.equal(flat.fitted, false, 'too few sessions: the listed weights, as fractions');
  assert.ok(Math.abs(flat.weights.AAA - 0.34) < 1e-9);
  const mv = A.indexMovers(index, A.snapshots(members), W.weights);
  assert.equal(mv.rows.length, 3);
  assert.ok(Math.abs(mv.est - mv.chg) < Math.abs(mv.chg) * 0.05 + 1, 'the members add up to the index move');
  const a = mv.rows.find((r) => r.sym === 'AAA');
  assert.ok(Math.abs(a.pts - mv.prev * a.w * a.pct / 100) < 1e-9);
  assert.ok(mv.rows[0].pts >= mv.rows[2].pts, 'highest points first');
});

test('stock trend: day, 5 and 20 sessions, against the 20-day average', () => {
  const day = 86400000, t0 = ist('2026-11-02T15:30:00');
  const c = Array.from({ length: 30 }, (_, i) => [t0 + i * day, 100 + i, 100 + i, 100 + i, 100 + i, 1000]);
  const tr = A.stockTrend(c, ist('2026-12-20T12:00:00'));
  assert.ok(Math.abs(tr.pct - (129 / 128 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(tr.p5 - (129 / 124 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(tr.p20 - (129 / 109 - 1) * 100) < 1e-9);
  assert.equal(tr.closes.length, 20);
  assert.ok(tr.vsSma20 > 0);
});

test('sample news for the demo: marked as samples, no links, read with the same rules', () => {
  const u = JSON.parse(readFileSync(new URL('../public/universe.json', import.meta.url), 'utf8'));
  const d = demo.news(u, NAMES);
  assert.equal(d.source, 'demo');
  assert.ok(d.items.length >= 10);
  assert.ok(d.items.every((it) => it.title.startsWith('Sample: ') && it.link === '' && Array.isArray(it.read)));
  assert.ok(d.stocks.some((s) => s.tone === 'positive') && d.stocks.some((s) => s.tone === 'negative') && d.stocks.some((s) => s.tone === 'mixed'));
  assert.ok(d.items.some((it) => it.read.some((e) => e.symbol === 'MARKET')));
  for (const it of d.items) assert.deepEqual(it.read, readHeadline(it.title.replace(/^Sample: /, ''), it.syms));
});

test('index weights in universe.json cover each index\'s members', () => {
  const u = JSON.parse(readFileSync(new URL('../public/universe.json', import.meta.url), 'utf8'));
  for (const [id, sector] of [['NIFTY', 'Nifty 50'], ['BANKNIFTY', 'Bank']]) {
    const ix = u.indices.find((x) => x.id === id), members = u.sectors.find((s) => s.name === sector).stocks;
    assert.deepEqual(Object.keys(ix.weights).sort(), [...members].sort(), id);
    const tot = Object.values(ix.weights).reduce((s, x) => s + x, 0);
    assert.ok(tot > 98 && tot < 102, `${id} weights add up to ${tot}`);
    for (const s of members) assert.ok(NAMES[s], `${s} has a company name`);
  }
});
