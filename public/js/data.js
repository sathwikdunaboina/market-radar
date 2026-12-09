// Data layer: live API when the Node server is running, otherwise simulated data (marked as such everywhere).
import * as demo from './demo.js';
import { lastSession, resample } from './analytics.js';

export const state = { live: false, universe: null, health: null };

async function api(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) {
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

export async function getServerAlerts(since = 0) {
  if (!state.live) return [];
  try { return (await api(`api/alerts?since=${since}`)).alerts || []; } catch { return []; }
}
