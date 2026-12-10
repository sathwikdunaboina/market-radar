// Small helpers shared by the screens: DOM lookup, escaping, number and date formats, figure tiles.
import { fmt, pctStr } from './analytics.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
export const fT = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
export const fTS = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const fD = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
export const fDT = (t) => `${fD.format(t)}, ${fT.format(t)}`;
export const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
export const P = pctStr, F = fmt;
export const inr = (x) => (Number.isFinite(x) ? '₹' + F(x) : '–');
// Whole rupees with the sign in front: −₹3,450, +₹1,200 (sign optional).
export const rs = (x, sign = false) => (Number.isFinite(x) ? (x < 0 ? '−' : sign && x > 0 ? '+' : '') + '₹' + Math.abs(Math.round(x)).toLocaleString('en-IN') : '–');
export const fig = (k, v, d = '', c = '') => `<div><div class="fig-k">${esc(k)}</div><div class="fig-v">${esc(v)}</div><div class="fig-d ${c}">${esc(d)}</div></div>`;
const fExpF = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function fExp(iso) { const t = Date.parse(String(iso) + 'T00:00:00Z'); return Number.isFinite(t) ? fExpF.format(t) : String(iso || ''); }
const fExpS = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export function fExpShort(iso) { const t = Date.parse(String(iso) + 'T00:00:00Z'); return Number.isFinite(t) ? fExpS.format(t) : String(iso || ''); }
// Quantities in Indian units: 12.4 K, 3.25 L, 1.10 Cr.
export function qty(x, sign = false) {
  if (x == null || !Number.isFinite(x)) return '–';
  const a = Math.abs(x), s = x < 0 ? '−' : sign && x > 0 ? '+' : '';
  return s + (a >= 1e7 ? (a / 1e7).toFixed(2) + ' Cr' : a >= 1e5 ? (a / 1e5).toFixed(2) + ' L' : a >= 1e3 ? (a / 1e3).toFixed(1) + ' K' : String(Math.round(a)));
}
export const srcName = (source) => ({ demo: 'Simulated', yahoo: 'Yahoo, delayed', upstox: 'Upstox', nse: 'NSE', recorded: 'Recorded here' }[source] || 'Live');
export function srcTag(sel, source) {
  const el = typeof sel === 'string' ? $(sel) : sel;
  if (!el) return;
  el.hidden = !source;
  el.className = 'src ' + (source === 'demo' ? 'demo' : 'live');
  el.textContent = srcName(source);
}
// A key-value list: [[label, value, class?, tip?]].
export const kv = (rows) => rows.filter(Boolean).map(([k, v, c = '', tip = '']) => `<div${tip ? ` data-tip="${esc(tip)}"` : ''}><span>${esc(k)}</span><b class="${c}">${esc(v)}</b></div>`).join('');
// Days from today to an expiry date, in words.
export function daysWord(iso, now = Date.now()) {
  const d = Math.round((Date.parse(iso + 'T15:30:00+05:30') - now) / 86400000);
  return d <= 0 ? 'expires today' : d === 1 ? '1 day left' : `${d} days left`;
}
