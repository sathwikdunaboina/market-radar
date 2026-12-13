// Data layer: live API when the Node server is running, otherwise simulated data (marked as such everywhere).
import * as demo from './demo.js';
import { lastSession, resample } from './analytics.js';

export const state = { live: false, universe: null, health: null };

// The server asks for its PIN again (the login expired or the PIN changed): reload, which shows the PIN page.
const loginGone = (r) => { if (r.status === 401 && state.live) location.reload(); };
async function api(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) {
    loginGone(r);
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `${path}: HTTP ${r.status}`);
  }
  return r.json();
}

export async function init() {
  state.universe = await (await fetch('universe.json')).json();
  try {
    const r = await fetch('api/health', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) { state.health = await r.json(); state.live = !!state.health.ok; }
  } catch { state.live = false; }
  return state.universe;
}
export async function refreshHealth() {
  if (!state.live) return null;
  try { state.health = await api('api/health'); } catch { /* keep the last known status */ }
  return state.health;
}
// Today's bar for every symbol; cheap enough to poll every couple of seconds while Upstox streams.
export const getQuotes = () => api('api/quotes');

export async function getMarket() {
  if (state.live) {
    try {
      const m = await api('api/market');
      if (m && m.stocks && Object.keys(m.stocks).length) return m;
    } catch (e) { console.warn(e); }
  }
  return demo.market(state.universe);
}

const TF_MIN = { '1m': 1, '3m': 3, '5m': 5, '15m': 15 };
export async function getIndexCandles(id, tf) {
  const sessions = tf === '15m' ? 3 : 2; // the prior session gives indicators enough history at the open
  if (state.live) {
    try {
      const j = await api(`api/candles?symbol=${encodeURIComponent(id)}&interval=${tf}`);
      const c = lastSession(j.candles || [], sessions);
      if (c.length) return { candles: c, source: j.source || 'live' };
    } catch (e) { console.warn(e); }
  }
  let c = demo.indexCandles(state.universe, id, sessions);
  if (!c.length) c = demo.stockCandles(state.universe, id, sessions); // an F&O stock, for Stock picks
  if (TF_MIN[tf] > 1) c = resample(c, TF_MIN[tf]);
  return { candles: c, source: 'demo' };
}

export async function getOptions(id, expiry) {
  if (state.live) {
    try {
      const j = await api(`api/options?symbol=${encodeURIComponent(id)}${expiry ? '&expiry=' + expiry : ''}`);
      if (j && j.strikes && j.strikes.length) return { ...j, source: j.source || 'live' };
    } catch (e) { return { unavailable: true, reason: /HTTP 5\d\d|fetch|NSE|blocked|HTTP 4\d\d:/.test(e.message) ? 'The option chain did not load (NSE often blocks scripted requests; Upstox gives it reliably). Retrying next refresh.' : e.message }; }
    return { unavailable: true, reason: 'No option chain for this symbol.' };
  }
  const d = demo.optionChain(state.universe, id, expiry);
  return d || { unavailable: true, reason: id === 'SENSEX' ? 'Sensex options trade on BSE. With the server running and Upstox connected they appear here.' : `${id} is not in F&O, so it has no options.` };
}

// Order flow for the F&O stocks. With the server running, its data even while it is still loading (covered < total),
// unless `demoIfEmpty` (the rest of the page is on simulated prices too).
export async function getFlow(demoIfEmpty = false) {
  if (state.live) {
    try {
      const j = await api('api/flow');
      if (j && j.stocks && (j.covered || !demoIfEmpty)) return j;
    } catch (e) { console.warn(e); }
  }
  return demo.flow(state.universe);
}

// The day's market news (headlines, their readings, a summary per stock). names: {SYM: company} for the sample.
export async function getNews(names) {
  if (state.live) {
    try { return { ...(await api('api/news')), source: 'live' }; }
    catch (e) { return { unavailable: true, reason: e.message }; }
  }
  return demo.news(state.universe, names);
}

export async function getServerAlerts(since = 0) {
  if (!state.live) return [];
  try { return (await api(`api/alerts?since=${since}`)).alerts || []; } catch { return []; }
}

// ---------- F&O desk ----------
// Each returns the server's answer when it is running, else simulated data (marked source: 'demo'). A failed live
// request returns {unavailable: true, reason}.
async function liveOr(path, demoFn) {
  if (!state.live) return demoFn();
  try { return await api(path); } catch (e) { return { unavailable: true, reason: e.message }; }
}
async function send(path, method, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-Market-Radar': '1' }, body: body ? JSON.stringify(body) : undefined });
  loginGone(r);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path}: HTTP ${r.status}`);
  return j;
}
const q = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
export const getStraddle = (sym, expiry, strike) => liveOr(`api/straddle?${q({ symbol: sym, expiry, strike })}`, () => demo.straddle(state.universe, sym, expiry, strike));
export const getTerm = (sym) => liveOr(`api/term?symbol=${encodeURIComponent(sym)}`, () => demo.term(state.universe, sym));
export const getVol = (sym) => liveOr(`api/vol?symbol=${encodeURIComponent(sym)}`, () => demo.vol(state.universe, sym));
export const getOiHistory = (sym) => liveOr(`api/oi-history?symbol=${encodeURIComponent(sym)}`, () => demo.oiHistory(state.universe, sym));
export const getSweep = () => liveOr('api/sweep', () => demo.sweep(state.universe));
export const getFutures = () => liveOr('api/futures', () => demo.futures(state.universe));
export const getParticipants = () => liveOr('api/participants', () => demo.participants());
export const getPositions = () => liveOr('api/positions', () => demo.positions(state.universe));
// Exact margin from Upstox for legs with instrument keys; null when that is not possible here.
export async function getMargin(legs) {
  if (!state.live || !state.health || !state.health.upstox || !state.health.upstox.connected) return null;
  try { return await send('api/margin', 'POST', { legs }); } catch (e) { return { error: e.message }; }
}
// Risk alerts and the journal live on the server; without it, in this browser only.
const LOCAL = { risk: 'mr-demo-risk', journal: 'mr-demo-journal' };
const loadLocal = (k, d) => { try { return JSON.parse(localStorage.getItem(LOCAL[k])) || d; } catch { return d; } };
const saveLocal = (k, v) => { try { localStorage.setItem(LOCAL[k], JSON.stringify(v)); } catch { /* storage unavailable */ } };
const newId = () => Math.random().toString(36).slice(2, 10);
export async function getRiskAlerts() {
  if (state.live) return api('api/risk-alerts');
  return { rules: loadLocal('risk', []), connected: false, telegram: false, local: true };
}
export async function saveRiskAlert(rule) {
  if (state.live) return send('api/risk-alerts', 'POST', rule);
  const list = loadLocal('risk', []);
  if (rule.id) { const r = list.find((x) => x.id === rule.id); if (r) { Object.assign(r, rule); if (rule.active) r.firedAt = 0; } }
  else list.push({ id: newId(), kind: rule.kind, value: +rule.value, sym: String(rule.sym || '').toUpperCase(), note: rule.note || '', active: true, created: Date.now(), firedAt: 0 });
  saveLocal('risk', list);
  return list;
}
export async function deleteRiskAlert(id) {
  if (state.live) return send(`api/risk-alerts?id=${encodeURIComponent(id)}`, 'DELETE', {});
  saveLocal('risk', loadLocal('risk', []).filter((x) => x.id !== id));
  return { removed: true };
}
export async function getJournal() {
  if (state.live) return { ...(await api('api/journal')), local: false };
  let trades = loadLocal('journal', null);
  if (!trades) { trades = demo.sampleJournal(); saveLocal('journal', trades); }
  return { trades, local: true };
}
export async function saveTrades(trades) {
  if (state.live) return send('api/journal', 'POST', { trades });
  const list = loadLocal('journal', []);
  for (const t of trades) { const c = { ...t, id: t.id || newId() }; const i = list.findIndex((x) => x.id === c.id); if (i >= 0) list[i] = c; else list.push(c); }
  saveLocal('journal', list);
  return trades;
}
export async function deleteTrade(id) {
  if (state.live) return send(`api/journal?id=${encodeURIComponent(id)}`, 'DELETE', {});
  saveLocal('journal', loadLocal('journal', []).filter((x) => x.id !== id));
  return { removed: true };
}
