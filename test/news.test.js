// News screen: feed parsing, matching headlines to stocks, the news day, the per-stock summary, the news desk,
// Claude's reading (against a local stand-in for the API, so no real requests) and the index movers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import * as A from '../public/js/analytics.js';
import * as demo from '../public/js/demo.js';
import { parseFeed, parseFeedList, buildMatcher, coreName, NewsDesk, decodeEntities } from '../lib/news.js';
import { ClaudeReader, parseReading, NEWS_SCHEMA } from '../lib/reader.js';

const ist = (s) => Date.parse(s + '+05:30');
const NAMES = JSON.parse(readFileSync(new URL('../public/stock-names.json', import.meta.url), 'utf8'));
let sdk = true;
try { await import('@anthropic-ai/sdk'); } catch { sdk = false; }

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
  assert.deepEqual([s.BBB.score, s.BBB.tone, s.BBB.n], [0, 'mixed', 2]);
  assert.deepEqual([s.CCC.tone, s.CCC.score, s.CCC.reason], ['negative', -2, 'Probe.']);
  assert.equal(s.DDD.tone, null, 'not read yet: listed by name match, no reading');
  assert.equal(s.EEE, undefined, 'read, with no effect on the stock');
  assert.equal(s.MARKET, undefined);
  assert.equal(A.newsSummary(items)[0].sym, 'AAA', 'strongest news first');
});

test('news desk: keeps the day\'s headlines once, searches big movers, reads each headline once', async (t) => {
  const file = path.join(os.tmpdir(), `mr-news-${process.pid}.json`);
  t.after(() => rmSync(file, { force: true }));
  let now = ist('2026-12-10T10:00:00');
  const feed = (items) => `<rss><channel>${items.map(([title, at]) => `<item><title>${title}</title><link>https://example.com/${encodeURIComponent(title)}</link><pubDate>${new Date(at).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const pages = {
    'https://feed.example/a': feed([['Tata Steel gains on firm steel prices', ist('2026-12-10T09:00:00')], ['Old news about Infosys from Tuesday', ist('2026-12-08T11:00:00')]]),
    'https://feed.example/b': feed([['Tata Steel gains on firm steel prices!', ist('2026-12-10T09:05:00')], ['Rupee opens flat against the dollar', ist('2026-12-10T09:10:00')]]),
  };
  const asked = [];
  const fetchText = async (url) => { asked.push(url); if (url.startsWith('https://search.example/')) return feed([['Why the stock jumped today, explained', now - 60000]]); if (!pages[url]) throw new Error('HTTP 404 from feed.example'); return pages[url]; };
  const reads = [];
  const reader = {
    usable: true, ready: async () => true, status: () => ({ state: 'ready', model: 'm', note: '' }),
    read: async (items, names) => { reads.push(items.map((i) => i.title)); assert.ok(names.TATASTEEL); return new Map(items.filter((i) => i.syms.includes('TATASTEEL')).map((i) => [i.id, [{ symbol: 'TATASTEEL', tone: 'positive', strength: 2, reason: 'Higher prices.' }]])); },
  };
  const names = { TATASTEEL: 'Tata Steel Limited', INFY: 'Infosys Limited', SBIN: 'State Bank of India' };
  const desk = new NewsDesk({
    fetchText, feeds: parseFeedList('A|https://feed.example/a\nB|https://feed.example/b\nC|https://feed.example/c'), names: () => names, movers: () => ['SBIN'],
    reader, file, searchUrl: 'https://search.example/?q={q}', now: () => now,
  });
  await desk.refresh();
  let j = desk.toJSON();
  assert.deepEqual(j.items.map((i) => i.title).sort(), ['Rupee opens flat against the dollar', 'Tata Steel gains on firm steel prices', 'Why the stock jumped today, explained']);
  assert.deepEqual(j.items.find((i) => i.title.startsWith('Why')).syms, ['SBIN'], 'a mover\'s search result is tied to it');
  assert.ok(asked.some((u) => u.includes(encodeURIComponent('"State Bank of India" shares'))));
  assert.deepEqual(j.feeds.map((f) => f.ok), [true, true, false]);
  assert.match(j.feeds[2].error, /404/);
  assert.equal(reads.length, 1); assert.equal(reads[0].length, 3);
  assert.equal(j.reader.read, 3); assert.equal(j.reader.unread, 0);
  assert.deepEqual(j.stocks.map((s) => [s.sym, s.tone]), [['TATASTEEL', 'positive']], 'headlines read as having no effect are not listed');
  // Next refresh: nothing new to read, and the mover is not searched again within three hours.
  now += 10 * 60000; asked.length = 0;
  await desk.refresh();
  assert.equal(reads.length, 1, 'each headline is read once');
  assert.ok(!asked.some((u) => u.startsWith('https://search.example/')));
  await new Promise((r) => setTimeout(r, 2100)); // the file is written at most every two seconds
  const again = new NewsDesk({ fetchText: async () => '<rss></rss>', feeds: [], names: () => names, reader: null, file, now: () => now });
  assert.equal(again.toJSON().items.length, 3, 'headlines and readings survive a restart');
  // The next news day drops yesterday's headlines.
  now = ist('2026-12-11T08:30:00');
  await again.refresh();
  assert.equal(again.toJSON().items.length, 0);
});

test('Claude reading: parse and validate the structured reply', () => {
  const items = [{ id: 'a' }, { id: 'b' }];
  const got = parseReading({ items: [
    { i: 1, effects: [{ symbol: 'tatasteel', tone: 'positive', strength: 5, reason: '  Higher   prices. ' }, { symbol: 'FAKE', tone: 'positive', strength: 1, reason: 'x' }, { symbol: 'TATASTEEL', tone: 'negative', strength: 1, reason: 'dup' }, { symbol: 'MARKET', tone: 'bullish', strength: 1, reason: 'bad tone' }] },
    { i: 2, effects: [] }, { i: 9, effects: [{ symbol: 'TATASTEEL', tone: 'positive', strength: 1, reason: 'no such headline' }] },
  ] }, items, new Set(['TATASTEEL']));
  assert.deepEqual([...got], [['a', [{ symbol: 'TATASTEEL', tone: 'positive', strength: 3, reason: 'Higher prices.' }]], ['b', []]]);
  assert.equal(NEWS_SCHEMA.properties.items.items.properties.effects.items.additionalProperties, false);
});

test('Claude reading: off, no SDK, and no credentials', async () => {
  const off = new ClaudeReader({ env: { NEWS_AI: 'off' } });
  assert.equal(await off.ready(), false); assert.equal(off.status().state, 'off');
  const noSdk = new ClaudeReader({ env: {}, load: () => Promise.reject(new Error('Cannot find package')) });
  assert.equal(await noSdk.ready(), false); assert.equal(noSdk.status().state, 'no-sdk'); assert.match(noSdk.status().note, /npm install/);
  class NoKey { constructor() { throw new Error('Could not resolve authentication method. Expected either apiKey or authToken to be set.'); } }
  const noKey = new ClaudeReader({ env: {}, load: async () => ({ default: NoKey }) });
  assert.equal(await noKey.ready(), false); assert.equal(noKey.status().state, 'no-key'); assert.match(noKey.status().note, /ANTHROPIC_API_KEY/);
});

// A stand-in for the Anthropic API on localhost: lists models and answers messages with a canned reply.
async function fakeApi(reply) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    const body = b ? JSON.parse(b) : null;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const [status, out] = req.url.startsWith('/v1/models')
      ? [200, { data: [{ type: 'model', id: 'test-sonnet', display_name: 'S', created_at: '2026-10-01T00:00:00Z' }, { type: 'model', id: 'test-opus-old', display_name: 'O1', created_at: '2026-01-01T00:00:00Z' }, { type: 'model', id: 'test-opus-new', display_name: 'O2', created_at: '2026-09-01T00:00:00Z' }], has_more: false, first_id: 'a', last_id: 'b' }]
      : reply(body, seen);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
const message = (json, stop = 'end_turn') => [200, { id: 'msg_1', type: 'message', role: 'assistant', model: 'test-opus-new', stop_reason: stop, stop_sequence: null,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(json) }], usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } }];

test('Claude reading: picks the newest Opus model and sends a structured, cached request', { skip: !sdk && 'npm install adds the Anthropic SDK' }, async (t) => {
  const api = await fakeApi(() => message({ items: [{ i: 1, effects: [{ symbol: 'TATASTEEL', tone: 'positive', strength: 2, reason: 'Higher prices lift margins.' }] }, { i: 2, effects: [] }] }));
  t.after(api.close);
  const r = new ClaudeReader({ env: {}, clientOptions: { apiKey: 'test-key', baseURL: api.url, maxRetries: 0 } });
  assert.equal(await r.ready(), true);
  assert.equal(r.status().model, 'test-opus-new');
  const items = [{ id: 'a', title: 'Tata Steel gains on firm steel prices', source: 'Mint', at: ist('2026-12-10T09:00:00'), syms: ['TATASTEEL'] }, { id: 'b', title: 'Rupee flat', source: 'ET', at: ist('2026-12-10T09:05:00'), syms: [] }];
  const got = await r.read(items, { TATASTEEL: 'Tata Steel Limited', SBIN: 'State Bank of India' });
  assert.deepEqual(got.get('a'), [{ symbol: 'TATASTEEL', tone: 'positive', strength: 2, reason: 'Higher prices lift margins.' }]);
  assert.deepEqual(got.get('b'), []);
  const m = api.seen.find((s) => s.method === 'POST');
  assert.equal(m.url.split('?')[0], '/v1/messages');
  assert.match(m.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(m.body.fallbacks, 'default');
  assert.equal(m.body.model, 'test-opus-new');
  assert.deepEqual(m.body.output_config.format, { type: 'json_schema', schema: NEWS_SCHEMA });
  assert.equal(m.body.output_config.effort, 'low');
  assert.deepEqual(m.body.system[0].cache_control, { type: 'ephemeral' });
  assert.match(m.body.system[0].text, /\nSBIN: State Bank of India\nTATASTEEL: Tata Steel$/);
  assert.match(m.body.messages[0].content, /^Headlines:\n1\. \[Mint, 09:00 IST\] Tata Steel gains on firm steel prices \(names found: TATASTEEL\)\n2\. \[ET, 09:05 IST\] Rupee flat$/);
  assert.equal('temperature' in m.body, false);
  assert.deepEqual(r.status().usage, { requests: 1, headlines: 2, input: 100, output: 50, cacheRead: 2000, cacheWrite: 0 });
});

test('Claude reading: a refusal, a long reply, a rejected fallback and a bad key', { skip: !sdk && 'npm install adds the Anthropic SDK' }, async (t) => {
  let mode = 'refusal';
  const api = await fakeApi((body) => {
    if (mode === 'refusal') return message({ items: [] }, 'refusal');
    if (mode === 'long') return body.messages[0].content.split('\n').length > 2 ? message({ items: [] }, 'max_tokens') : message({ items: [{ i: 1, effects: [{ symbol: 'SBIN', tone: 'negative', strength: 1, reason: 'r' }] }] });
    if (mode === 'nofallback') return body.fallbacks ? [400, { type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks: not supported for this model' } }] : message({ items: [] });
    return [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }];
  });
  t.after(api.close);
  const r = new ClaudeReader({ env: { NEWS_MODEL: 'pinned-model' }, clientOptions: { apiKey: 'k', baseURL: api.url, maxRetries: 0 } });
  assert.equal(await r.ready(), true);
  assert.equal(r.status().model, 'pinned-model', 'NEWS_MODEL skips the model list');
  const items = [{ id: 'a', title: 'one', at: 0, syms: [] }, { id: 'b', title: 'two', at: 0, syms: [] }];
  const names = { SBIN: 'State Bank of India' };
  assert.equal((await r.read(items, names)).size, 0); assert.match(r.status().note, /declined/);
  mode = 'long';
  const got = await r.read(items, names);
  assert.deepEqual([...got.keys()], ['a', 'b'], 'halved until each part fits');
  mode = 'nofallback';
  await r.read(items, names);
  assert.equal(r.fallbacks, false, 'the request is sent again without fallbacks');
  mode = 'auth';
  await assert.rejects(r.read(items, names));
  assert.equal(r.status().state, 'no-key'); assert.equal(r.usable, false);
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

test('sample news for the demo: marked as samples, no links, read and summarised', () => {
  const u = JSON.parse(readFileSync(new URL('../public/universe.json', import.meta.url), 'utf8'));
  const d = demo.news(u, NAMES);
  assert.equal(d.source, 'demo');
  assert.ok(d.items.length >= 10);
  assert.ok(d.items.every((it) => it.title.startsWith('Sample: ') && it.link === '' && Array.isArray(it.read)));
  assert.ok(d.stocks.some((s) => s.tone === 'positive') && d.stocks.some((s) => s.tone === 'negative') && d.stocks.some((s) => s.tone === 'mixed'));
  assert.ok(d.items.some((it) => it.read.some((e) => e.symbol === 'MARKET')));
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
