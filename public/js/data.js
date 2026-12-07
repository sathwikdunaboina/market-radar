// Data layer: live API when the Node server is running, otherwise simulated data (marked as such everywhere).
import * as demo from './demo.js';
import { lastSession, resample } from './analytics.js';

export const state = { live: false, universe: null };
let directBinance = true; // browser -> Binance public data, works when the page is served from a normal origin

async function api(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

export async function init() {
  state.universe = await (await fetch('universe.json')).json();
  try {
    const r = await fetch('api/health', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) state.live = !!(await r.json()).ok;
  } catch { state.live = false; }
  return state.universe;
}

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
      const j = await api(`api/candles?symbol=${encodeURIComponent(id)}&interval=${tf === '3m' ? '1m' : tf}`);
      let c = lastSession(j.candles || [], sessions);
      if (tf === '3m') c = resample(c, 3);
      if (c.length) return { candles: c, source: 'live' };
    } catch (e) { console.warn(e); }
  }
  let c = demo.indexCandles(state.universe, id, sessions);
  if (TF_MIN[tf] > 1) c = resample(c, TF_MIN[tf]);
  return { candles: c, source: 'demo' };
}

export async function getOptions(id) {
  if (state.live) {
    try { const j = await api(`api/options?symbol=${encodeURIComponent(id)}`); if (j && j.strikes && j.strikes.length) return { ...j, source: 'live' }; }
    catch (e) { return { unavailable: true, reason: 'NSE did not return the option chain (it often blocks scripted requests). Retrying next refresh.' }; }
    return { unavailable: true, reason: 'No option chain for this index.' };
  }
  const d = demo.optionChain(state.universe, id);
  return d || { unavailable: true, reason: 'Options are not tracked for this index.' };
}

export async function getCrypto(symbol, tf, limit = 300) {
  if (state.live) {
    try { const j = await api(`api/crypto/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`); if (j.candles && j.candles.length) return { candles: j.candles, source: j.source || 'live' }; }
    catch (e) { console.warn(e); }
  }
  if (directBinance) {
    try {
      const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const rows = await r.json();
      return { candles: rows.map((k) => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]), source: 'binance' };
    } catch { directBinance = false; }
  }
  return { candles: demo.cryptoKlines(state.universe, symbol, tf, limit), source: 'demo' };
}

export async function getServerAlerts(since = 0) {
  if (!state.live) return [];
  try { return (await api(`api/alerts?since=${since}`)).alerts || []; } catch { return []; }
}
