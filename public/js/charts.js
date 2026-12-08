// Canvas candlestick chart, SVG gauge and sparkline. No libraries.
import { fmt, pctStr } from './analytics.js';

const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
// Colours may be given as var(--name), so a chart follows the light or dark theme when it redraws.
const paint = (c) => (typeof c === 'string' && c.startsWith('var(') ? cssVar(c.slice(4, -1)) || c : c);
const fTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const fDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
const dayKey = (t) => fDay.format(t);

function niceStep(range, target) {
  const raw = range / Math.max(1, target), p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

export class CandleChart {
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = { daily: false, priceFmt: (x) => fmt(x), ...opts };
    this.cv = document.createElement('canvas');
    this.cv.setAttribute('role', 'img');
    this.cv.setAttribute('aria-label', opts.label || 'Candlestick chart');
    el.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    this.c = []; this.lines = []; this.band = null; this.markers = []; this.levels = [];
    this.count = 0; this.offset = 0; this.hover = null; this.py = null; this.raf = 0;
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(el);
    const pos = (e) => { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let drag = null;
    this.cv.addEventListener('pointerdown', (e) => { drag = { x: pos(e)[0], off: this.offset }; this.cv.setPointerCapture(e.pointerId); });
    this.cv.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (drag && this.geom) {
        this.offset = Math.round(drag.off + (x - drag.x) / this.geom.step);
      }
      this.hx = x; this.py = y; this.schedule();
    });
    const end = () => { drag = null; };
    this.cv.addEventListener('pointerup', end);
    this.cv.addEventListener('pointercancel', end);
    this.cv.addEventListener('pointerleave', () => { this.hx = null; this.py = null; this.schedule(); });
    this.cv.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); this.zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15); }, { passive: false });
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  zoom(f) { const n = this.c.length; const cur = this.count || (this.geom ? this.geom.count : n); this.count = Math.max(15, Math.min(n, Math.round(cur * f))); this.draw(); }
  reset() { this.count = 0; this.offset = 0; this.draw(); }
  set({ candles = [], lines = [], band = null, markers = [], levels = [], keepView = false }) {
    if (!keepView) { this.count = 0; this.offset = 0; }
    Object.assign(this, { c: candles, lines, band, markers, levels });
    this.draw();
  }
  draw() {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1, ctx = this.ctx;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const col = { up: cssVar('--up'), down: cssVar('--down'), grid: cssVar('--grid'), axis: cssVar('--axis'), ink: cssVar('--ink'), muted: cssVar('--muted'), panel: cssVar('--panel'), accent: cssVar('--accent') };
    ctx.font = '12px Inter, system-ui, sans-serif';
    const c = this.c, n = c.length;
    if (!n) { ctx.fillStyle = col.muted; ctx.textAlign = 'center'; ctx.fillText('Waiting for data…', W / 2, H / 2); return; }
    const padL = 6, padR = W < 520 ? 58 : 70, padT = 30, padB = 22;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const hasVol = c.some((x) => x[5] > 0);
    const volH = hasVol ? Math.round(plotH * 0.16) : 0, priceH = plotH - volH - (hasVol ? 8 : 0);
    const defCount = Math.min(n, Math.max(20, Math.floor(plotW / (W < 520 ? 6 : 8))));
    const count = Math.max(Math.min(15, n), Math.min(n, this.count || defCount));
    this.offset = Math.max(0, Math.min(n - count, this.offset));
    const endI = n - this.offset, start = endI - count, step = plotW / count;
    const bw = Math.max(1, Math.min(13, step * 0.68));
    this.geom = { step, count, start };
    let lo = Infinity, hi = -Infinity;
    const take = (v) => { if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
    for (let i = start; i < endI; i++) { take(c[i][3]); take(c[i][2]); for (const l of this.lines) take(l.values[i]); if (this.band) { take(this.band.a[i]); take(this.band.b[i]); } }
    for (const lv of this.levels) if (lv.price > lo - (hi - lo) * 0.6 && lv.price < hi + (hi - lo) * 0.6) take(lv.price);
    const padP = (hi - lo) * 0.07 || hi * 0.01; lo -= padP; hi += padP;
    const y = (p) => padT + ((hi - p) / (hi - lo)) * priceH;
    const x = (i) => padL + (i - start + 0.5) * step;
    // grid + price axis
    const ps = niceStep(hi - lo, Math.max(3, Math.floor(priceH / 56)));
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let p = Math.ceil(lo / ps) * ps; p <= hi; p += ps) {
      const yy = Math.round(y(p)) + 0.5;
      ctx.strokeStyle = col.grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(this.opts.priceFmt(p), padL + plotW + 6, yy);
    }
    // time axis: labels at least 74px apart, a date when the day changes
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const every = Math.max(1, Math.ceil(74 / step));
    let prevDay = start > 0 ? dayKey(c[start - 1][0]) : null;
    for (let i = start; i < endI; i++) {
      const dk = dayKey(c[i][0]), newDay = dk !== prevDay; prevDay = dk;
      if ((i - start) % every !== 0) continue;
      const label = this.opts.daily || newDay ? dk : fTime.format(c[i][0]);
      const xx = x(i);
      if (xx < padL + 20 || xx > padL + plotW - 20) continue;
      ctx.fillStyle = col.muted; ctx.fillText(label, xx, H - 6);
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(Math.round(xx) + 0.5, padT); ctx.lineTo(Math.round(xx) + 0.5, padT + plotH); ctx.stroke();
    }
    ctx.save(); ctx.beginPath(); ctx.rect(padL, padT, plotW, plotH); ctx.clip();
    // band (e.g. ribbon between basis and stop), filled per run of equal colour
    if (this.band) {
      const { a, b, colorAt } = this.band;
      let i = start;
      while (i < endI) {
        if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) { i++; continue; }
        const colr = colorAt(i); let j = i;
        while (j + 1 < endI && Number.isFinite(a[j + 1]) && colorAt(j + 1) === colr) j++;
        ctx.beginPath(); ctx.moveTo(x(i), y(a[i]));
        for (let k = i + 1; k <= j; k++) ctx.lineTo(x(k), y(a[k]));
        for (let k = j; k >= i; k--) ctx.lineTo(x(k), y(b[k]));
        ctx.closePath(); ctx.fillStyle = colr; ctx.fill();
        i = j + 1;
      }
    }
    // overlay lines
    ctx.lineCap = 'round';
    for (const l of this.lines) {
      ctx.lineWidth = l.width || 1.5;
      const lc = paint(l.color);
      for (let i = start + 1; i < endI; i++) {
        const a = l.values[i - 1], b = l.values[i];
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        ctx.strokeStyle = l.colorAt ? paint(l.colorAt(i)) : lc;
        ctx.beginPath(); ctx.moveTo(x(i - 1), y(a)); ctx.lineTo(x(i), y(b)); ctx.stroke();
      }
    }
    ctx.lineCap = 'butt';
    // candles
    for (let i = start; i < endI; i++) {
      const [, o, h, l, cl] = c[i], up = cl >= o, xx = Math.round(x(i)) + 0.5;
      ctx.strokeStyle = ctx.fillStyle = up ? col.up : col.down;
      ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xx, y(h)); ctx.lineTo(xx, y(l)); ctx.stroke();
      const top = y(Math.max(o, cl)), hgt = Math.max(1, Math.abs(y(o) - y(cl)));
      ctx.fillRect(Math.round(xx - bw / 2), top, Math.max(1, Math.round(bw)), hgt);
    }
    ctx.restore();
    // volume
    if (hasVol) {
      let vmax = 0; for (let i = start; i < endI; i++) vmax = Math.max(vmax, c[i][5]);
      const vb = padT + plotH;
      ctx.globalAlpha = 0.45;
      for (let i = start; i < endI; i++) {
        const vh = vmax ? (c[i][5] / vmax) * volH : 0;
        ctx.fillStyle = c[i][4] >= c[i][1] ? col.up : col.down;
        ctx.fillRect(Math.round(x(i) - bw / 2), vb - vh, Math.max(1, Math.round(bw)), vh);
      }
      ctx.globalAlpha = 1;
    }
    // levels
    const tag = (p, bg, fg, text) => {
      const yy = Math.max(padT + 8, Math.min(padT + priceH - 8, y(p)));
      ctx.fillStyle = bg; ctx.fillRect(padL + plotW + 1, yy - 9, padR - 2, 18);
      ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, padL + plotW + 5, yy);
    };
    for (const lv of this.levels) {
      if (lv.price < lo || lv.price > hi) continue;
      const yy = Math.round(y(lv.price)) + 0.5;
      const lvc = paint(lv.color);
      ctx.setLineDash([4, 4]); ctx.strokeStyle = lvc; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke(); ctx.setLineDash([]);
      if (lv.label) {
        const tw = ctx.measureText(lv.label).width;
        ctx.fillStyle = col.panel; ctx.globalAlpha = 0.85; ctx.fillRect(padL + 2, yy - 17, tw + 8, 15); ctx.globalAlpha = 1;
        ctx.fillStyle = col.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(lv.label, padL + 6, yy - 4);
      }
    }
    // markers
    for (const m of this.markers) {
      if (m.idx < start || m.idx >= endI) continue;
      const xx = x(m.idx), up = m.dir > 0, s = Math.max(5, Math.min(8, step * 0.9));
      const yy = up ? y(c[m.idx][3]) + 6 : y(c[m.idx][2]) - 6;
      ctx.fillStyle = up ? col.up : col.down;
      ctx.beginPath();
      if (up) { ctx.moveTo(xx, yy); ctx.lineTo(xx - s, yy + s * 1.5); ctx.lineTo(xx + s, yy + s * 1.5); }
      else { ctx.moveTo(xx, yy); ctx.lineTo(xx - s, yy - s * 1.5); ctx.lineTo(xx + s, yy - s * 1.5); }
      ctx.fill();
      if (m.text) { ctx.textAlign = 'center'; ctx.textBaseline = up ? 'top' : 'bottom'; ctx.font = '600 11px Inter, system-ui, sans-serif'; ctx.fillText(m.text, xx, up ? yy + s * 1.5 + 2 : yy - s * 1.5 - 2); ctx.font = '12px Inter, system-ui, sans-serif'; }
    }
    // last price
    const lastC = c[endI - 1];
    tag(lastC[4], lastC[4] >= lastC[1] ? col.up : col.down, '#fff', this.opts.priceFmt(lastC[4]));
    // crosshair
    let hi_i = endI - 1;
    if (this.hx != null && this.hx >= padL && this.hx <= padL + plotW) {
      hi_i = Math.max(start, Math.min(endI - 1, Math.floor((this.hx - padL) / step) + start));
      const xx = Math.round(x(hi_i)) + 0.5;
      ctx.strokeStyle = col.axis; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + plotH); ctx.stroke();
      if (this.py != null && this.py > padT && this.py < padT + priceH) {
        const yy = Math.round(this.py) + 0.5;
        ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
        tag(hi - ((this.py - padT) / priceH) * (hi - lo), col.axis, col.ink, this.opts.priceFmt(hi - ((this.py - padT) / priceH) * (hi - lo)));
      }
    }
    // legend: OHLC of the hovered (or last) candle, then overlay names
    const k = c[hi_i], prevC = hi_i > 0 ? c[hi_i - 1][4] : k[1];
    const when = this.opts.daily ? dayKey(k[0]) : `${dayKey(k[0])} ${fTime.format(k[0])}`;
    const parts = [[when, col.muted], [`O ${this.opts.priceFmt(k[1])}`, col.ink], [`H ${this.opts.priceFmt(k[2])}`, col.ink], [`L ${this.opts.priceFmt(k[3])}`, col.ink], [`C ${this.opts.priceFmt(k[4])}`, col.ink], [pctStr((k[4] / prevC - 1) * 100), k[4] >= prevC ? col.up : col.down]];
    if (W >= 560) for (const l of this.lines) if (l.label) parts.push([l.label, col.muted, paint(l.legendColor || l.color)]);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    let lx = padL + 2, ly = 12;
    for (const [t, cc, sw] of parts) {
      const w = ctx.measureText(t).width + (sw ? 18 : 0);
      if (lx + w > W - 4) { lx = padL + 2; ly += 15; if (ly > 27) break; }
      if (sw) { ctx.strokeStyle = sw; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 12, ly); ctx.stroke(); }
      ctx.fillStyle = cc; ctx.fillText(t, lx + (sw ? 18 : 0), ly); lx += w + 10;
    }
  }
}

// Semicircle sentiment dial, score in [-100, 100].
export function gaugeSVG(score, W, H) {
  const r = Math.max(60, Math.min(W / 2 - 64, H - 78)), cx = W / 2, cy = r + 34;
  const ang = (s) => Math.PI * (1 - (s + 100) / 200);
  const pt = (s, rr) => [cx + rr * Math.cos(ang(s)), cy - rr * Math.sin(ang(s))];
  const zones = [[-100, -60, 'var(--down)'], [-60, -20, 'var(--down-soft)'], [-20, 20, 'var(--neutral)'], [20, 60, 'var(--up-soft)'], [60, 100, 'var(--up)']];
  const arcs = zones.map(([a, b, colr]) => { const [x1, y1] = pt(a + 1.2, r), [x2, y2] = pt(b - 1.2, r); return `<path d="M${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}" stroke="${colr}" stroke-width="14" fill="none"/>`; }).join('');
  const lab = [[-80, ['Strong', 'sell']], [-40, ['Sell']], [0, ['Neutral']], [40, ['Buy']], [80, ['Strong', 'buy']]].map(([s, words]) => {
    const [x, y] = pt(s, r + 20), anchor = s < -10 ? 'end' : s > 10 ? 'start' : 'middle';
    return `<text x="${x}" y="${y - (words.length - 1) * 7}" text-anchor="${anchor}" class="g-lab">${words.map((w, i) => `<tspan x="${x}" dy="${i ? 14 : 0}">${w}</tspan>`).join('')}</text>`;
  }).join('');
  const s = Math.max(-100, Math.min(100, score)), [nx, ny] = pt(s, r - 22);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Sentiment ${s}">${arcs}${lab}
    <line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="var(--ink)" stroke-width="3" stroke-linecap="round" class="needle"/>
    <circle cx="${cx}" cy="${cy}" r="7" fill="var(--panel)" stroke="var(--ink)" stroke-width="2.5"/></svg>`;
}

export function sparkSVG(values, w, h, colr, level) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return '';
  let lo = Math.min(...v), hi = Math.max(...v);
  if (Number.isFinite(level)) { lo = Math.min(lo, level); hi = Math.max(hi, level); }
  const pad = 3, sx = (i) => pad + (i / (v.length - 1)) * (w - 2 * pad), sy = (p) => pad + ((hi - p) / (hi - lo || 1)) * (h - 2 * pad);
  const pts = v.map((p, i) => `${sx(i).toFixed(1)},${sy(p).toFixed(1)}`).join(' ');
  const lv = Number.isFinite(level) ? `<line x1="${pad}" x2="${w - pad}" y1="${sy(level)}" y2="${sy(level)}" stroke="var(--muted)" stroke-dasharray="3 3" stroke-width="1"/>` : '';
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">${lv}<polyline points="${pts}" fill="none" stroke="${colr}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}

// Area sparkline for intraday prices, with a dashed reference line (the previous close). With a key, its points
// are kept in SPARKS so the page can draw a hover guide and tooltip (y is each point's height as a fraction).
export const SPARKS = new Map();
let gradId = 0;
export function areaSpark(values, { ref = NaN, h = 56, up = true, key = '', times = [], name = '' } = {}) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return `<div class="ispark none" style="height:${h}px"><span class="note">No intraday data yet</span></div>`;
  const w = 300, pad = 3;
  let lo = Math.min(...v), hi = Math.max(...v);
  if (Number.isFinite(ref)) { lo = Math.min(lo, ref); hi = Math.max(hi, ref); }
  const sx = (i) => (i / (v.length - 1)) * w, sy = (p) => pad + ((hi - p) / (hi - lo || 1)) * (h - 2 * pad);
  const line = v.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)} ${sy(p).toFixed(1)}`).join('');
  const col = up ? 'var(--up)' : 'var(--down)', id = `ag${++gradId}`;
  const rl = Number.isFinite(ref) ? `<line x1="0" x2="${w}" y1="${sy(ref).toFixed(1)}" y2="${sy(ref).toFixed(1)}" stroke="var(--axis)" stroke-dasharray="3 3" stroke-width="1" vector-effect="non-scaling-stroke"/>` : '';
  if (key) SPARKS.set(key, { v, t: times.slice(-v.length), y: v.map((p) => sy(p) / h), ref, name });
  return `<div class="ispark"${key ? ` data-spark="${key}"` : ''} style="height:${h}px"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" width="100%" height="${h}" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".3"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    ${rl}<path d="${line}L${w} ${h}L0 ${h}Z" fill="url(#${id})"/><path d="${line}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><i class="sg"></i><i class="sd"></i></div>`;
}
