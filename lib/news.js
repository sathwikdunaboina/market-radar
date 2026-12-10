// Market news for the day: headlines from free RSS feeds, matched to stocks by company name, and (with an Anthropic
// key) read by Claude for which stocks they move, which way and how strongly. Only headlines and links are kept.
import { createHash } from 'node:crypto';
import { newsWindow, newsSummary } from '../public/js/analytics.js';
import { JsonFile } from './desk.js';


// ---------- feeds ----------
// Each entry is "Name|URL" or a bare URL. NEWS_FEEDS replaces the list (comma or newline separated).
export const DEFAULT_FEEDS = [
  'Pulse|https://pulse.zerodha.com/feed.xml',
  'Economic Times|https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms',
  'Mint|https://www.livemint.com/rss/markets',
  'Google News|https://news.google.com/rss/search?q=(NSE%20OR%20Nifty%20OR%20Sensex)%20shares%20when%3A1d&hl=en-IN&gl=IN&ceid=IN%3Aen',
];
// A search for one company's news, for the day's big movers that no feed has covered.
export const DEFAULT_SEARCH = 'https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN%3Aen';

export function parseFeedList(text) {
  return String(text || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf('|');
    const url = (i >= 0 ? s.slice(i + 1) : s).trim(), name = i >= 0 ? s.slice(0, i).trim() : hostName(url);
    return { name: name || url, url };
  }).filter((f) => /^https?:\/\//i.test(f.url));
}

const SOURCES = {
  'economictimes.indiatimes.com': 'Economic Times', 'livemint.com': 'Mint', 'moneycontrol.com': 'Moneycontrol',
  'business-standard.com': 'Business Standard', 'thehindubusinessline.com': 'BusinessLine', 'financialexpress.com': 'Financial Express',
  'ndtvprofit.com': 'NDTV Profit', 'cnbctv18.com': 'CNBC-TV18', 'reuters.com': 'Reuters', 'bloomberg.com': 'Bloomberg',
  'zeebiz.com': 'Zee Business', 'businesstoday.in': 'Business Today', 'thehindu.com': 'The Hindu', 'news.google.com': 'Google News',
};
function hostName(url) {
  try { const h = new URL(url).hostname.replace(/^www\./, ''); return SOURCES[h] || h; } catch { return ''; }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', rupee: '₹' };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
const text = (s) => decodeEntities(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml); return m ? m[1] : ''; };
const attr = (xml, name, a) => { const m = new RegExp(`<${name}\\s[^>]*\\b${a}=["']([^"']+)["']`, 'i').exec(xml); return m ? decodeEntities(m[1]) : ''; };

// RSS 2.0 items or Atom entries: [{title, link, source, at}]. Google News puts " - Source" after each title.
export function parseFeed(xml) {
  const out = [], s = String(xml || '');
  const blocks = s.match(/<item[\s>][\s\S]*?<\/item>/gi) || s.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    let title = text(tag(b, 'title'));
    let link = text(tag(b, 'link')) || attr(b, 'link', 'href') || text(tag(b, 'guid'));
    const source = text(tag(b, 'source'));
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3)).trim();
    const when = text(tag(b, 'pubDate')) || text(tag(b, 'published')) || text(tag(b, 'updated')) || text(tag(b, 'dc:date'));
    const at = Date.parse(when);
    if (!/^https?:\/\//i.test(link)) link = '';
    if (title.length < 12) continue;
    out.push({ title: title.slice(0, 300), link, source: source || hostName(link), at: Number.isFinite(at) ? at : null });
  }
  return out;
}

// ---------- matching headlines to stocks by name ----------
// Short forms that headlines use but company names do not show.
export const ALIASES = {
  RELIANCE: ['RIL'], SBIN: ['SBI'], LT: ['L&T'], 'M&M': ['M&M'], HINDUNILVR: ['HUL'], BHARTIARTL: ['Airtel'], KOTAKBANK: ['Kotak Bank', 'Kotak'],
  ETERNAL: ['Zomato', 'Blinkit'], INDIGO: ['IndiGo'], DMART: ['DMart', 'D-Mart'], PAYTM: ['Paytm'], NYKAA: ['Nykaa'], POLICYBZR: ['Policybazaar'],
  NAUKRI: ['Naukri'], TMPV: ['Tata Motors', 'TMPV'], MARUTI: ['Maruti'], SUNPHARMA: ['Sun Pharma'], HCLTECH: ['HCL Tech', 'HCLTech'],
  DRREDDY: ["Dr Reddy's", 'Dr Reddy', "Dr. Reddy's"], DIVISLAB: ["Divi's Labs", 'Divis Labs'], ULTRACEMCO: ['UltraTech'],
  ADANIPORTS: ['Adani Ports', 'APSEZ'], ADANIGREEN: ['Adani Green'], ADANIENSOL: ['Adani Energy'], HDFCAMC: ['HDFC AMC'], ICICIPRULI: ['ICICI Pru Life', 'ICICI Prudential Life'], SBICARD: ['SBI Card', 'SBI Cards'], MOTILALOFS: ['Motilal Oswal'],
  LICHSGFIN: ['LIC Housing'], LICI: ['LIC'], HINDPETRO: ['HPCL'], IOC: ['IOCL', 'Indian Oil'], BANKBARODA: ['BoB'], AUBANK: ['AU Bank', 'AU SFB'],
  IDFCFIRSTB: ['IDFC First'], INDUSINDBK: ['IndusInd'], INDHOTEL: ['IHCL'], NATIONALUM: ['Nalco'], CONCOR: ['Concor'], MAXHEALTH: ['Max Healthcare'],
  JINDALSTEL: ['JSPL', 'Jindal Steel & Power'], UNIONBANK: ['Union Bank'], EICHERMOT: ['Royal Enfield'], MOTHERSON: ['Motherson'],
  CHOLAFIN: ['Chola', 'Cholamandalam'], LTIM: ['LTIM'], BALKRISIND: ['BKT'], SONACOMS: ['Sona Comstar'], LODHA: ['Macrotech'],
  JUBLFOOD: ['Jubilant Foodworks'], 'NAM-INDIA': ['Nippon India AMC', 'Nippon Life India AMC'], BSE: ['BSE Ltd', 'BSE shares'],
  MCX: ['MCX shares', 'Multi Commodity Exchange'], TATACONSUM: ['Tata Consumer'], GODREJCP: ['Godrej Consumer'], COLPAL: ['Colgate'],
  OFSS: ['OFSS', 'Oracle Financial'], KFINTECH: ['KFin Tech'], ICICIGI: ['ICICI Lombard'], PGEL: ['PG Electroplast'], VMM: ['Vishal Mega Mart'],
};
// Symbols that are also common market words (the exchange, its commodity prices, "public sector banks"), and first words
// shared by several companies: neither is matched on its own.
const NO_AUTO = new Set(['BSE', 'MCX', 'PSB']);
const STOP = new Set(['Reliance', 'Adani', 'Tata', 'Bajaj', 'Godrej', 'Mahindra', 'Jindal', 'JSW', 'Hindustan', 'Bharat', 'Indian', 'India', 'Bank', 'Max',
  'Apollo', 'Sun', 'Torrent', 'Piramal', 'Aditya', 'Birla', 'Shriram', 'Solar', 'Amber', 'Supreme', 'Premier', 'United', 'Union', 'Central', 'National',
  'State', 'Power', 'Oil', 'Gas', 'Steel', 'Coal', 'Blue', 'Star', 'Page', 'Hero', 'Inox', 'Sona', 'Uno', 'Phoenix', 'Oberoi', 'Prestige', 'Brigade',
  'Cochin', 'Crompton', 'Jubilant', 'Patanjali', 'Mankind', 'Muthoot', 'Info', 'One', 'Global', 'First', 'Motor', 'Life', 'Capital']);

export function coreName(name) {
  let s = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().replace(/^The\s+/i, '');
  for (let i = 0; i < 3; i++) s = s.replace(/\s*(?:\(India\)|Limited|Ltd\.?)$/i, '').trim();
  return s.replace(/\s*\(India\)/i, '').trim();
}
const GENERIC = /\s+(?:Industries|Enterprises?|Company|Corporation|Technologies|Laboratories|Pharmaceuticals|India|Institute|International|Insurance|Services)$/i;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// names: {SYM: "Company Name Limited"}. Returns title => [SYM, ...]; where two names overlap ("Bank of India" inside
// "State Bank of India") the longer one wins.
export function buildMatcher(names, aliases = ALIASES) {
  const phrases = [];
  const add = (sym, p, exact) => {
    p = String(p || '').trim();
    if (p.length < 2) return;
    // One-word names and symbols must match their capitals ("Trent", "TCS"); longer names match in any case.
    const flags = exact || !/\s/.test(p) ? '' : 'i';
    phrases.push({ sym, len: p.length, re: new RegExp(`(?<![A-Za-z0-9&])${escRe(p)}(?![A-Za-z0-9&])`, flags + 'g') });
  };
  const cores = {};
  for (const [sym, name] of Object.entries(names || {})) cores[sym] = coreName(name);
  const shortCount = {};
  const shorts = {};
  for (const [sym, core] of Object.entries(cores)) {
    let s = core;
    while (GENERIC.test(s)) s = s.replace(GENERIC, '');
    if (s && s !== core && !STOP.has(s) && s.length >= 3) { shorts[sym] = s; shortCount[s] = (shortCount[s] || 0) + 1; }
  }
  const allCores = Object.values(cores);
  for (const [sym, core] of Object.entries(cores)) {
    if (!NO_AUTO.has(sym)) {
      if (core && !(core.split(' ').length === 1 && STOP.has(core))) add(sym, core);
      const s = shorts[sym];
      // A short form shared with another company ("Adani" in four names) is left out.
      if (s && shortCount[s] === 1 && !allCores.some((c) => c !== core && (c === s || c.startsWith(s + ' ')))) add(sym, s);
      if (/^[A-Z]{3,}$/.test(sym)) add(sym, sym, true);
    }
  }
  for (const [sym, list] of Object.entries(aliases || {})) if (names[sym] || cores[sym] !== undefined) for (const a of list) add(sym, a, /^[A-Z&-]+$/.test(a));
  return (title) => {
    const hits = [];
    for (const p of phrases) { p.re.lastIndex = 0; let m; while ((m = p.re.exec(title))) hits.push({ sym: p.sym, a: m.index, b: m.index + m[0].length, len: p.len }); }
    hits.sort((x, y) => y.len - x.len || x.a - y.a);
    const kept = [];
    for (const h of hits) if (!kept.some((k) => h.a < k.b && k.a < h.b)) kept.push(h);
    return [...new Set(kept.sort((x, y) => x.a - y.a).map((h) => h.sym))];
  };
}

const titleKey = (t) => String(t).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
export const itemId = (title) => createHash('sha1').update(titleKey(title)).digest('hex').slice(0, 12);

// ---------- the news desk ----------
const MAX_ITEMS = 600;
export class NewsDesk {
  // fetchText(url) -> text; names() -> {SYM: name}; movers() -> [SYM] with big moves today; reader: a ClaudeReader or null.
  constructor({ fetchText, feeds = parseFeedList(DEFAULT_FEEDS.join('\n')), names = () => ({}), movers = () => [], reader = null, file = null,
    every = () => 10 * 60000, searchUrl = DEFAULT_SEARCH, searchMax = 8, batch = 40, now = () => Date.now() } = {}) {
    Object.assign(this, { fetchText, feeds, names, movers, reader, every, searchUrl, searchMax, batch, now });
    this.f = new JsonFile(file, { day: '', items: [], searched: {} });
    this.feedState = Object.fromEntries(feeds.map((f) => [f.url, { name: f.name, ok: null, n: 0, error: '', at: 0 }]));
    this.matcher = null; this.matcherKey = ''; this.at = 0; this.running = null; this.timer = null;
  }
  get items() { return this.f.data.items; }
  // Rebuilt when the list of names changes (a stock joins F&O, or Yahoo supplies a missing name).
  match(title) {
    const names = this.namesNow || this.names(), key = Object.entries(names).map((e) => e.join('=')).join('|');
    if (!this.matcher || key !== this.matcherKey) { this.matcher = buildMatcher(names); this.matcherKey = key; }
    return this.matcher(title);
  }
  roll() {
    const w = newsWindow(this.now()), d = this.f.data;
    if (d.day !== w.day) { d.day = w.day; d.searched = {}; }
    d.items = d.items.filter((it) => (it.at || 0) >= w.since);
    return w;
  }
  add(raw, w, hint = null) {
    const now = this.now();
    let added = 0;
    for (const r of raw) {
      const at = r.at && r.at <= now + 3600e3 ? r.at : now;
      if (at < w.since) continue;
      const id = itemId(r.title);
      if (this.items.some((x) => x.id === id)) continue;
      let syms = this.match(r.title);
      if (!syms.length && hint) syms = [hint];
      this.items.push({ id, title: r.title, link: r.link, source: r.source, at, syms, read: null, tries: 0 });
      added++;
    }
    if (this.items.length > MAX_ITEMS) { this.items.sort((a, b) => b.at - a.at); this.items.length = MAX_ITEMS; }
    return added;
  }
  async refresh() {
    this.running ||= (async () => {
      const w = this.roll();
      this.namesNow = this.names();
      let added = 0;
      for (const f of this.feeds) {
        const st = this.feedState[f.url];
        try {
          const list = parseFeed(await this.fetchText(f.url));
          added += this.add(list, w);
          Object.assign(st, { ok: true, n: list.length, error: '', at: this.now() });
        } catch (e) { Object.assign(st, { ok: false, error: e.message, at: this.now() }); }
      }
      added += await this.searchMovers(w);
      if (this.reader) await this.readNew();
      this.at = this.now();
      if (added || this.reader) this.f.save();
    })().catch((e) => console.warn(`[news] ${e.message}`)).finally(() => { this.running = null; this.namesNow = null; });
    return this.running;
  }
  // The day's big movers with no headline yet: one news search each, at most every three hours.
  async searchMovers(w) {
    if (!this.searchUrl || !this.searchMax) return 0;
    const names = this.namesNow || this.names(), d = this.f.data, now = this.now();
    const covered = new Set(this.items.flatMap((it) => (it.read ? it.read.map((e) => e.symbol) : it.syms)));
    const todo = this.movers().filter((s) => names[s] && !covered.has(s) && now - (d.searched[s] || 0) > 3 * 3600e3).slice(0, this.searchMax);
    let added = 0;
    for (const sym of todo) {
      d.searched[sym] = now;
      const q = encodeURIComponent(`"${coreName(names[sym])}" shares when:1d`);
      try { added += this.add(parseFeed(await this.fetchText(this.searchUrl.replace('{q}', q))).slice(0, 8), w, sym); }
      catch (e) { console.warn(`[news] search for ${sym}: ${e.message}`); }
    }
    return added;
  }
  // Claude reads each headline once; a batch that fails is retried on the next refresh, at most three times.
  async readNew() {
    const ok = await this.reader.ready(), st = this.reader.status();
    if (st.state !== this.readerSaid) { // say once in the console whether Claude is reading, and why not
      this.readerSaid = st.state;
      console.log(`[news] ${st.state === 'ready' ? `headlines are read by Claude (${st.model}, effort ${this.reader.effort})` : st.note}`);
    }
    if (!ok) return;
    const names = this.namesNow || this.names();
    const todo = this.items.filter((it) => !it.read && it.tries < 3).sort((a, b) => b.at - a.at);
    for (let i = 0; i < todo.length; i += this.batch) {
      const part = todo.slice(i, i + this.batch);
      part.forEach((it) => { it.tries++; });
      try {
        const got = await this.reader.read(part, names);
        for (const it of part) { it.read = got.get(it.id) || []; }
      } catch (e) {
        console.warn(`[news] reading headlines: ${e.message}`);
        if (!this.reader.usable) break;
      }
      this.f.save();
    }
  }
  start() {
    const loop = async () => { await this.refresh(); this.timer = setTimeout(loop, this.every()); if (this.timer.unref) this.timer.unref(); };
    loop();
  }
  toJSON() {
    const w = newsWindow(this.now()), items = [...this.items].filter((it) => (it.at || 0) >= w.since).sort((a, b) => b.at - a.at);
    const read = items.filter((it) => it.read).length;
    return {
      asOf: this.at, day: w.day, since: w.since,
      feeds: Object.values(this.feedState),
      reader: this.reader ? { ...this.reader.status(), read, unread: items.length - read } : { state: 'off', read: 0, unread: items.length },
      items: items.map(({ id, title, link, source, at, syms, read: r }) => ({ id, title, link, source, at, syms, read: r })),
      stocks: newsSummary(items),
    };
  }
}
