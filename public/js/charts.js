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
    this.c = []; this.lines = []; this.band = null; this.markers = []; this.levels = []; this.zones = [];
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
  // zones: [{from: bar index, top, bot, color, label}], shaded from that bar to the right edge (order blocks).
  set({ candles = [], lines = [], band = null, markers = [], levels = [], zones = [], keepView = false }) {
    if (!keepView) { this.count = 0; this.offset = 0; }
    Object.assign(this, { c: candles, lines, band, markers, levels, zones });
    this.draw();
  }
  draw() {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1, ctx = this.ctx;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
    const col = { up: v('--up'), down: v('--down'), grid: v('--grid'), axis: v('--axis'), ink: v('--ink'), muted: v('--muted'), panel: v('--panel'), accent: v('--accent') };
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
    for (const z of this.zones) if (z.from < endI && z.bot > lo - (hi - lo) * 0.6 && z.top < hi + (hi - lo) * 0.6) { take(z.top); take(z.bot); }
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
    // zones: a translucent box from the block's bar to the right edge, outlined in its colour
    for (const z of this.zones) {
      if (z.from >= endI) continue;
      const x0 = Math.max(padL, x(Math.max(z.from, start)) - step / 2), y0 = y(z.top), y1 = y(z.bot), zc = paint(z.color);
      ctx.fillStyle = zc; ctx.globalAlpha = 0.14; ctx.fillRect(x0, y0, padL + plotW - x0, Math.max(1, y1 - y0));
      ctx.globalAlpha = 0.7; ctx.strokeStyle = zc; ctx.lineWidth = 1; ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(padL + plotW - x0) - 1, Math.max(1, Math.round(y1 - y0)));
      ctx.globalAlpha = 1;
      if (z.label) {
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        const tw = ctx.measureText(z.label).width, lx = padL + plotW - tw - 10, ly = Math.max(padT + 9, Math.min(padT + priceH - 9, (y0 + y1) / 2));
        if (lx > x0) {
          ctx.fillStyle = col.panel; ctx.globalAlpha = 0.85; ctx.fillRect(lx - 4, ly - 8, tw + 8, 16); ctx.globalAlpha = 1;
          ctx.fillStyle = col.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(z.label, lx, ly);
        }
        ctx.font = '12px Inter, system-ui, sans-serif';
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

// The session fan: every stock's change since the previous close through the day, one thin line each, green when it
// is up on the day and red when down. Hover finds the nearest line; click picks it. series: [{sym, pts: [[t, %], ...]}]
export class FanChart {
  // strip: end in a column with a bar per stock at its change now (length: s.bar, 0 to 1) and the count each side,
  // in place of the name labels; onDraw runs after every draw (the flow board redraws its links).
  constructor(el, { onPick = () => {}, onHover = () => {}, onDraw = () => {}, label = 'Session fan chart', strip = false } = {}) {
    this.el = el; this.onPick = onPick; this.onHover = onHover; this.onDraw = onDraw; this.strip = strip;
    this.cv = document.createElement('canvas');
    this.cv.setAttribute('role', 'img'); this.cv.setAttribute('aria-label', label);
    el.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    this.series = []; this.sel = ''; this.hov = ''; this.x0 = 0; this.x1 = 1; this.raf = 0;
    new ResizeObserver(() => this.draw()).observe(el);
    const near = (e) => {
      const r = this.cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, g = this.g;
      if (!g || mx < g.padL || mx > g.padL + g.w) return null;
      const t = this.x0 + ((mx - g.padL) / g.w) * (this.x1 - this.x0);
      let best = null;
      for (const s of this.series) {
        const v = valueAt(s.pts, t);
        if (v == null) continue;
        const d = Math.abs(g.y(v) - my);
        if (d < 18 && (!best || d < best.d)) best = { d, s, v, t: Math.min(t, s.pts[s.pts.length - 1][0]) };
      }
      return best;
    };
    this.cv.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const b = near(e), sym = b ? b.s.sym : '';
      if (sym !== this.hov) { this.hov = sym; this.schedule(); }
      this.cv.style.cursor = b ? 'pointer' : 'default';
      this.onHover(b && { sym, pct: b.v, t: b.t }, e);
    });
    this.cv.addEventListener('pointerleave', () => { this.hov = ''; this.schedule(); this.onHover(null); });
    this.cv.addEventListener('click', (e) => { const b = near(e); if (b) this.onPick(b.s.sym); });
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  set({ series = [], x0, x1, sel = '' }) { Object.assign(this, { series, x0, x1, sel }); this.draw(); }
  draw() {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1, ctx = this.ctx;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
    const col = { up: v('--up'), down: v('--down'), grid: v('--grid'), axis: v('--axis'), ink: v('--ink'), muted: v('--muted'), panel: v('--panel') };
    ctx.font = '12px Inter, system-ui, sans-serif';
    const S = this.series.filter((s) => s.pts.length);
    if (!S.length) { ctx.fillStyle = col.muted; ctx.textAlign = 'center'; ctx.fillText('Waiting for data…', W / 2, H / 2); this.g = null; this.onDraw(); return; }
    const SW = this.strip ? Math.min(72, Math.max(44, W * 0.16)) : 0;
    const padL = 46, padR = this.strip ? SW + 10 : W < 520 ? 84 : 104, padT = this.strip ? 26 : 10, padB = this.strip ? 26 : 22, w = W - padL - padR, h = H - padT - padB;
    let lo = 0, hi = 0;
    for (const s of S) for (const [, v] of s.pts) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const pad = (hi - lo) * 0.06 || 0.5; lo -= pad; hi += pad;
    const x = (t) => padL + ((t - this.x0) / (this.x1 - this.x0)) * w, y = (v) => padT + ((hi - v) / (hi - lo)) * h;
    this.g = { padL, w, y, padT, h, stripX: padL + w + 10, stripW: SW };
    // grid: % steps on the right, hours along the bottom, a stronger line at 0
    const ps = niceStep(hi - lo, Math.max(3, Math.floor(h / 48)));
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(lo / ps) * ps; v <= hi; v += ps) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.strokeStyle = Math.abs(v) < ps / 2 ? col.axis : col.grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + w, yy); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(Math.abs(v) < ps / 2 ? '0%' : `${v > 0 ? '+' : '−'}${Math.abs(+v.toFixed(2))}%`, padL - 6, yy);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const hrs = (w / ((this.x1 - this.x0) / 3600000)) < 48 ? 2 : 1; // every other hour when the chart is narrow
    for (let t = Math.ceil(this.x0 / 3600000) * 3600000 + 1800000; t < this.x1; t += hrs * 3600000) { // 10:00, 11:00, ... IST (UTC+5:30)
      const xx = Math.round(x(t)) + 0.5;
      if (xx < padL + 16 || xx > padL + w - 16) continue;
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(fTime.format(t), xx, H - 6);
    }
    ctx.save(); ctx.beginPath(); ctx.rect(padL, padT, w, h); ctx.clip();
    // every line, thin and faint, one path per colour
    const lastOf = (s) => s.pts[s.pts.length - 1][1];
    ctx.lineWidth = 1; ctx.globalAlpha = S.length > 80 ? 0.28 : 0.45; ctx.lineJoin = 'round';
    for (const [sign, c] of [[1, col.up], [-1, col.down]]) {
      ctx.beginPath();
      for (const s of S) {
        if ((lastOf(s) >= 0 ? 1 : -1) !== sign || s.sym === this.sel || s.sym === this.hov) continue;
        s.pts.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v))));
      }
      ctx.strokeStyle = c; ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const hi2 = S.filter((s) => s.sym === this.sel || s.sym === this.hov);
    for (const s of hi2) {
      ctx.lineWidth = s.sym === this.hov ? 2.5 : 2; ctx.strokeStyle = lastOf(s) >= 0 ? col.up : col.down;
      ctx.beginPath(); s.pts.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v)))); ctx.stroke();
      const [lt, lv] = s.pts[s.pts.length - 1];
      ctx.fillStyle = col.panel; ctx.beginPath(); ctx.arc(x(lt), y(lv), 4.5, 0, 7); ctx.fill();
      ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x(lt), y(lv), 4.5, 0, 7); ctx.stroke();
    }
    ctx.restore();
    if (this.strip) { this.drawStrip(S, col, y, padL + w + 10, SW, padT, h); this.onDraw(); return; }
    // end labels in the right gutter: the three strongest each way, plus the picked and hovered stocks
    const ranked = [...S].sort((a, b) => lastOf(b) - lastOf(a));
    const want = new Map();
    for (const s of [...ranked.slice(0, 3), ...ranked.slice(-3), ...hi2]) want.set(s.sym, s);
    const labels = [...want.values()].map((s) => ({ s, v: lastOf(s), yy: y(lastOf(s)) })).sort((a, b) => a.yy - b.yy);
    for (let i = 1; i < labels.length; i++) labels[i].yy = Math.max(labels[i].yy, labels[i - 1].yy + 14);
    const over = labels.length ? labels[labels.length - 1].yy - (padT + h) : 0;
    if (over > 0) for (const l of labels) l.yy -= over;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const l of labels) {
      const strong = l.s.sym === this.sel || l.s.sym === this.hov;
      ctx.fillStyle = l.v >= 0 ? col.up : col.down; ctx.fillRect(padL + w + 6, l.yy - 1, 6, 2);
      ctx.font = `${strong ? 700 : 500} 11px Inter, system-ui, sans-serif`; ctx.fillStyle = strong ? col.ink : col.muted;
      let name = l.s.sym;
      while (name.length > 3 && ctx.measureText(name).width > padR - 18) name = name.slice(0, -2) + '…';
      ctx.fillText(name, padL + w + 15, l.yy);
    }
    ctx.font = '12px Inter, system-ui, sans-serif';
    this.onDraw();
  }
  // The split column: every stock's change now as a bar from the left edge, rising stocks green and falling red, a
  // line at 0% and the count each side (by s.dir when given); the picked and hovered stocks drawn on top in full strength.
  drawStrip(S, col, y, sx, sw, padT, h) {
    const ctx = this.ctx, lastOf = (s) => s.pts[s.pts.length - 1][1];
    const side = (s) => (s.dir != null ? s.dir : Math.sign(lastOf(s))), up = S.filter((s) => side(s) > 0).length, dn = S.filter((s) => side(s) < 0).length;
    ctx.fillStyle = col.grid; ctx.fillRect(sx, padT, sw, h);
    const y0 = Math.max(padT, Math.min(padT + h, y(0)));
    ctx.fillStyle = col.axis; ctx.fillRect(sx - 10, Math.round(y0), sw + 10, 1);
    const seg = (s) => { const yy = Math.round(y(lastOf(s))) + 0.5; ctx.moveTo(sx, yy); ctx.lineTo(sx + Math.max(4, (Number.isFinite(s.bar) ? s.bar : 0.5) * sw), yy); };
    const strong = (s) => s.sym === this.sel || s.sym === this.hov;
    ctx.globalAlpha = 0.55; ctx.lineWidth = 1;
    for (const [sign, c] of [[1, col.up], [-1, col.down]]) { // one path per colour: a stroke per bar is slow with 200 stocks
      ctx.beginPath();
      for (const s of S) if (!strong(s) && (lastOf(s) >= 0 ? 1 : -1) === sign) seg(s);
      ctx.strokeStyle = c; ctx.stroke();
    }
    ctx.globalAlpha = 1; ctx.lineWidth = 2.5;
    for (const s of S) if (strong(s)) { ctx.strokeStyle = lastOf(s) >= 0 ? col.up : col.down; ctx.beginPath(); seg(s); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.font = '700 15px "Space Grotesk", Inter, sans-serif';
    ctx.fillStyle = col.up; ctx.fillText(`▲ ${up}`, sx, padT - 8);
    ctx.fillStyle = col.down; ctx.textBaseline = 'top'; ctx.fillText(`▼ ${dn}`, sx, padT + h + 8);
    ctx.font = '12px Inter, system-ui, sans-serif'; ctx.textBaseline = 'alphabetic';
  }
  // Where a stock's bar ends in the strip, in CSS pixels within the chart (for the board's links): {x, y} or null.
  endOf(sym) {
    const s = this.series.find((z) => z.sym === sym), g = this.g;
    if (!s || !g || !s.pts.length) return null;
    const len = Math.max(4, (Number.isFinite(s.bar) ? s.bar : 0.5) * g.stripW);
    return { x: g.stripX + len, y: Math.max(g.padT, Math.min(g.padT + g.h, g.y(s.pts[s.pts.length - 1][1]))) };
  }
}
// Value of a line at time t, by straight-line interpolation; null before the first point or after the last.
function valueAt(pts, t) {
  if (!pts.length || t < pts[0][0] - 1) return null;
  if (t >= pts[pts.length - 1][0]) return t - pts[pts.length - 1][0] <= 600000 ? pts[pts.length - 1][1] : null;
  let a = 0, b = pts.length - 1;
  while (b - a > 1) { const m = (a + b) >> 1; if (pts[m][0] <= t) a = m; else b = m; }
  const [t0, v0] = pts[a], [t1, v1] = pts[b];
  return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0 || 1);
}

// Short money and quantity labels: ₹12.4K, ₹3.2L, ₹1.1Cr (and the same without ₹).
export function short(x, rupee = true) {
  if (!Number.isFinite(x)) return '–';
  const a = Math.abs(x), s = x < 0 ? '−' : '', r = rupee ? '₹' : '';
  // Drop trailing zeros after the decimal point only: 1.50 -> 1.5, 2.00 -> 2, but 150 stays 150.
  const t = (v, d) => { const f = v.toFixed(d); return f.includes('.') ? f.replace(/\.?0+$/, '') : f; };
  const n = a >= 1e7 ? t(a / 1e7, a >= 1e9 ? 0 : 2) + 'Cr' : a >= 1e5 ? t(a / 1e5, a >= 1e6 ? 1 : 2) + 'L'
    : a >= 1e3 ? t(a / 1e3, a >= 1e4 ? 0 : 1) + 'K' : a >= 10 ? a.toFixed(0) : t(a, a >= 1 ? 1 : 2) || '0';
  return s + r + n;
}
const fDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
function canvasIn(el, label) {
  const cv = document.createElement('canvas');
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', label);
  el.appendChild(cv);
  return cv;
}
function fit(cv, el) {
  const W = el.clientWidth, H = el.clientHeight, dpr = window.devicePixelRatio || 1, ctx = cv.getContext('2d');
  if (!W || !H) return null;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  ctx.font = '12px Inter, system-ui, sans-serif';
  return { W, H, ctx };
}
const themeCols = () => ({ up: cssVar('--up'), down: cssVar('--down'), grid: cssVar('--grid'), axis: cssVar('--axis'), ink: cssVar('--ink'), muted: cssVar('--muted'), panel: cssVar('--panel'), accent: cssVar('--accent'), line: cssVar('--line') });

// A few series on one value axis, along time (IST), calendar dates or plain numbers. Each series: {name, pts: [[x, y]],
// color, width, dash, dots}. hlines/vlines: reference lines [{y | x, label, color}]. Hovering draws a guide and calls
// onHover({x, rows: [{name, y, color}]}, event), or onHover(null) on leaving.
export class LineChart {
  constructor(el, { label = 'Line chart', x = 'time', xFmt = null, yFmt = (v) => fmt(v), onHover = () => {}, ends = true } = {}) {
    Object.assign(this, { el, xType: x, xFmt, yFmt, onHover, ends });
    this.cv = canvasIn(el, label);
    this.series = []; this.hlines = []; this.vlines = []; this.hx = null; this.raf = 0;
    new ResizeObserver(() => this.draw()).observe(el);
    this.cv.addEventListener('pointermove', (e) => { const r = this.cv.getBoundingClientRect(); this.hx = e.clientX - r.left; this.schedule(); this.hover(e); });
    this.cv.addEventListener('pointerleave', () => { this.hx = null; this.schedule(); this.onHover(null); });
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  set({ series = [], hlines = [], vlines = [], zero = false, yMin = null, yMax = null, empty = 'Waiting for data…' }) {
    Object.assign(this, { series: series.filter((s) => s.pts && s.pts.length), hlines, vlines, zero, yMin, yMax, empty });
    this.draw();
  }
  fmtX(v) {
    if (this.xFmt) return this.xFmt(v);
    return this.xType === 'time' ? fTime.format(v) : this.xType === 'date' ? fDate.format(v) : fmt(v, 0);
  }
  at(s, xv) { // the point of series s nearest x
    let best = null;
    for (const p of s.pts) if (!best || Math.abs(p[0] - xv) < Math.abs(best[0] - xv)) best = p;
    return best;
  }
  hover(e) {
    const g = this.g;
    if (!g || this.hx == null || this.hx < g.padL || this.hx > g.padL + g.w) { this.onHover(null); return; }
    const xv = g.x0 + ((this.hx - g.padL) / g.w) * (g.x1 - g.x0), ref = this.series.reduce((a, s) => (s.pts.length > (a ? a.pts.length : 0) ? s : a), null);
    const p = ref && this.at(ref, xv);
    if (!p) { this.onHover(null); return; }
    this.onHover({ x: p[0], label: this.fmtX(p[0]), rows: this.series.map((s) => { const q = this.at(s, p[0]); return { name: s.name, y: q && Math.abs(q[0] - p[0]) <= Math.abs((g.x1 - g.x0) / 40) ? q[1] : null, color: s.color }; }) }, e);
  }
  draw() {
    const f = fit(this.cv, this.el);
    if (!f) return;
    const { W, H, ctx } = f, col = themeCols(), S = this.series;
    if (!S.length) { ctx.fillStyle = col.muted; ctx.textAlign = 'center'; ctx.fillText(this.empty || 'Waiting for data…', W / 2, H / 2); this.g = null; return; }
    let x0 = Infinity, x1 = -Infinity, lo = Infinity, hi = -Infinity;
    for (const s of S) for (const [a, b] of s.pts) { if (a < x0) x0 = a; if (a > x1) x1 = a; if (Number.isFinite(b)) { lo = Math.min(lo, b); hi = Math.max(hi, b); } }
    for (const l of this.hlines) if (Number.isFinite(l.y)) { lo = Math.min(lo, l.y); hi = Math.max(hi, l.y); }
    if (this.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (this.yMin != null) lo = Math.min(lo, this.yMin);
    if (this.yMax != null) hi = Math.max(hi, this.yMax);
    if (x1 === x0) { x0 -= 1; x1 += 1; }
    const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
    ctx.font = '12px Inter, system-ui, sans-serif';
    const ps = niceStep(hi - lo, Math.max(3, Math.floor((H - 40) / 46)));
    let labW = 0;
    for (let v = Math.ceil(lo / ps) * ps; v <= hi; v += ps) labW = Math.max(labW, ctx.measureText(this.yFmt(v)).width);
    const ends = this.ends && W >= 420, padL = Math.ceil(labW) + 12, padR = ends ? Math.min(120, 28 + Math.max(...S.map((s) => ctx.measureText(s.name).width))) : 14, padT = 12, padB = 24;
    const w = W - padL - padR, h = H - padT - padB;
    const x = (v) => padL + ((v - x0) / (x1 - x0)) * w, y = (v) => padT + ((hi - v) / (hi - lo)) * h;
    this.g = { padL, w, x0, x1 };
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(lo / ps) * ps; v <= hi; v += ps) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.strokeStyle = Math.abs(v) < ps / 2 && lo < 0 ? col.axis : col.grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + w, yy); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(this.yFmt(Math.abs(v) < ps / 1e6 ? 0 : v), padL - 6, yy);
    }
    // x labels at least 80px apart
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const n = Math.max(2, Math.floor(w / 80));
    let ticks = [];
    if (this.xType === 'time') { const st = [5, 15, 30, 60, 120, 240].map((m) => m * 60000).find((s) => (x1 - x0) / s <= n) || 480 * 60000; for (let t = Math.ceil((x0 + 1800000) / st) * st - 1800000; t <= x1; t += st) ticks.push(t); }
    else if (this.xType === 'date') { const st = [1, 2, 5, 7, 14, 30, 61, 91].map((d) => d * 86400000).find((s) => (x1 - x0) / s <= n) || 182 * 86400000; for (let t = x0; t <= x1 + 1; t += st) ticks.push(t); }
    else { const st = niceStep(x1 - x0, n); for (let v = Math.ceil(x0 / st) * st; v <= x1; v += st) ticks.push(v); }
    for (const t of ticks) {
      const xx = Math.round(x(t)) + 0.5;
      if (xx < padL + 14 || xx > padL + w - 14) continue;
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(this.fmtX(t), xx, H - 6);
    }
    // reference lines
    ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    for (const l of this.hlines) {
      if (!Number.isFinite(l.y)) continue;
      const yy = Math.round(y(l.y)) + 0.5;
      ctx.strokeStyle = paint(l.color || 'var(--axis)'); ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + w, yy); ctx.stroke();
      if (l.label) { ctx.setLineDash([]); ctx.fillStyle = col.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(l.label, padL + 4, yy - 3); ctx.setLineDash([4, 4]); }
    }
    for (const l of this.vlines) {
      if (!Number.isFinite(l.x) || l.x < x0 || l.x > x1) continue;
      const xx = Math.round(x(l.x)) + 0.5;
      ctx.strokeStyle = paint(l.color || 'var(--axis)'); ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      if (l.label) { ctx.setLineDash([]); ctx.fillStyle = col.muted; ctx.textAlign = xx > padL + w - 60 ? 'right' : 'left'; ctx.textBaseline = 'top'; ctx.fillText(l.label, xx + (xx > padL + w - 60 ? -4 : 4), padT + 2); ctx.setLineDash([4, 4]); }
    }
    ctx.setLineDash([]);
    // series
    ctx.save(); ctx.beginPath(); ctx.rect(padL, padT - 4, w, h + 8); ctx.clip();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const s of S) {
      const c = paint(s.color || 'var(--s1)');
      ctx.strokeStyle = c; ctx.lineWidth = s.width || 2; ctx.setLineDash(s.dash || []);
      ctx.beginPath();
      let pen = false;
      for (const [a, b] of s.pts) { if (!Number.isFinite(b)) { pen = false; continue; } if (pen) ctx.lineTo(x(a), y(b)); else { ctx.moveTo(x(a), y(b)); pen = true; } }
      ctx.stroke(); ctx.setLineDash([]);
      if (s.dots || s.pts.length === 1) for (const [a, b] of s.pts) if (Number.isFinite(b)) { ctx.fillStyle = col.panel; ctx.beginPath(); ctx.arc(x(a), y(b), 4, 0, 7); ctx.fill(); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x(a), y(b), 4, 0, 7); ctx.stroke(); }
    }
    ctx.restore();
    // end labels
    if (ends) {
      const labels = S.map((s) => { const last = [...s.pts].reverse().find((p) => Number.isFinite(p[1])); return last && { s, yy: y(last[1]) }; }).filter(Boolean).sort((a, b) => a.yy - b.yy);
      for (let i = 1; i < labels.length; i++) labels[i].yy = Math.max(labels[i].yy, labels[i - 1].yy + 14);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '500 11px Inter, system-ui, sans-serif';
      for (const l of labels) { ctx.fillStyle = paint(l.s.color || 'var(--s1)'); ctx.fillRect(padL + w + 6, l.yy - 1, 8, 2); ctx.fillStyle = col.muted; ctx.fillText(l.s.name, padL + w + 18, l.yy); }
      ctx.font = '12px Inter, system-ui, sans-serif';
    }
    // hover guide
    if (this.hx != null && this.hx >= padL && this.hx <= padL + w) {
      const xv = x0 + ((this.hx - padL) / w) * (x1 - x0), ref = S.reduce((a, s) => (s.pts.length > a.pts.length ? s : a), S[0]), p = this.at(ref, xv), xx = Math.round(x(p[0])) + 0.5;
      ctx.strokeStyle = col.axis; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      for (const s of S) { const q = this.at(s, p[0]); if (!q || !Number.isFinite(q[1]) || Math.abs(q[0] - p[0]) > Math.abs((x1 - x0) / 40)) continue; ctx.fillStyle = paint(s.color || 'var(--s1)'); ctx.beginPath(); ctx.arc(x(q[0]), y(q[1]), 4, 0, 7); ctx.fill(); ctx.strokeStyle = col.panel; ctx.lineWidth = 2; ctx.stroke(); }
    }
  }
}

// Strategy payoff: P&L across underlying prices at the first expiry (solid, shaded green above zero and red below)
// and on a chosen date (dashed), with spot, breakevens and the ±1 standard-deviation range marked.
export class PayoffChart {
  constructor(el, { label = 'Strategy payoff chart', onHover = () => {} } = {}) {
    Object.assign(this, { el, onHover });
    this.cv = canvasIn(el, label);
    this.d = null; this.hx = null; this.raf = 0;
    new ResizeObserver(() => this.draw()).observe(el);
    this.cv.addEventListener('pointermove', (e) => { const r = this.cv.getBoundingClientRect(); this.hx = e.clientX - r.left; this.schedule(); this.hover(e); });
    this.cv.addEventListener('pointerleave', () => { this.hx = null; this.schedule(); this.onHover(null); });
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  set(d) { this.d = d; this.draw(); }
  hover(e) {
    const g = this.g, d = this.d;
    if (!g || !d || this.hx == null || this.hx < g.padL || this.hx > g.padL + g.w) { this.onHover(null); return; }
    const i = Math.max(0, Math.min(d.xs.length - 1, Math.round(((this.hx - g.padL) / g.w) * (d.xs.length - 1))));
    this.onHover({ price: d.xs[i], exp: d.atExp[i], at: d.atT[i], spot: d.spot }, e);
  }
  draw() {
    const f = fit(this.cv, this.el);
    if (!f) return;
    const { W, H, ctx } = f, col = themeCols(), d = this.d;
    if (!d || !d.xs || !d.xs.length) { ctx.fillStyle = col.muted; ctx.textAlign = 'center'; ctx.fillText((d && d.empty) || 'Add a leg to see the payoff.', W / 2, H / 2); this.g = null; return; }
    const { xs, atExp, atT } = d, n = xs.length;
    let lo = Math.min(0, ...atExp, ...atT), hi = Math.max(0, ...atExp, ...atT);
    const pad = (hi - lo) * 0.1 || 100; lo -= pad; hi += pad;
    const ps = niceStep(hi - lo, Math.max(3, Math.floor((H - 50) / 46)));
    let labW = 0;
    for (let v = Math.ceil(lo / ps) * ps; v <= hi; v += ps) labW = Math.max(labW, ctx.measureText(short(v)).width);
    const padL = Math.ceil(labW) + 12, padR = 14, padT = 26, padB = 24, w = W - padL - padR, h = H - padT - padB;
    const x0 = xs[0], x1 = xs[n - 1], x = (v) => padL + ((v - x0) / (x1 - x0)) * w, y = (v) => padT + ((hi - v) / (hi - lo)) * h, y0 = y(0);
    this.g = { padL, w };
    // ±1 SD band
    if (d.band && d.band.hi > x0 && d.band.lo < x1) {
      const a = x(Math.max(x0, d.band.lo)), b = x(Math.min(x1, d.band.hi));
      ctx.fillStyle = col.accent; ctx.globalAlpha = 0.07; ctx.fillRect(a, padT, b - a, h); ctx.globalAlpha = 1;
    }
    // grid
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(lo / ps) * ps; v <= hi; v += ps) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.strokeStyle = Math.abs(v) < ps / 2 ? col.axis : col.grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + w, yy); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(Math.abs(v) < ps / 2 ? '0' : short(v), padL - 6, yy);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const xs2 = niceStep(x1 - x0, Math.max(2, Math.floor(w / 90)));
    for (let v = Math.ceil(x0 / xs2) * xs2; v <= x1; v += xs2) {
      const xx = Math.round(x(v)) + 0.5;
      if (xx < padL + 20 || xx > padL + w - 20) continue;
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      ctx.fillStyle = col.muted; ctx.fillText(fmt(v, 0), xx, H - 6);
    }
    // profit and loss areas under the expiry line
    ctx.save(); ctx.beginPath(); ctx.rect(padL, padT, w, h); ctx.clip();
    for (const [sign, c] of [[1, col.up], [-1, col.down]]) {
      ctx.beginPath(); ctx.moveTo(x(xs[0]), y0);
      for (let i = 0; i < n; i++) ctx.lineTo(x(xs[i]), y(sign > 0 ? Math.max(0, atExp[i]) : Math.min(0, atExp[i])));
      ctx.lineTo(x(xs[n - 1]), y0); ctx.closePath(); ctx.fillStyle = c; ctx.globalAlpha = 0.16; ctx.fill(); ctx.globalAlpha = 1;
    }
    const line = (vals, c, dash, width) => { ctx.strokeStyle = c; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath(); vals.forEach((v, i) => (i ? ctx.lineTo(x(xs[i]), y(v)) : ctx.moveTo(x(xs[i]), y(v)))); ctx.stroke(); ctx.setLineDash([]); };
    ctx.lineJoin = 'round';
    line(atT, paint('var(--s2)'), [6, 4], 2);
    line(atExp, paint('var(--s1)'), [], 2.25);
    ctx.restore();
    // spot and breakevens
    const placed = [];
    const vline = (v, text, c) => {
      if (!(v > x0 && v < x1)) return;
      const xx = Math.round(x(v)) + 0.5;
      ctx.strokeStyle = c; ctx.setLineDash([3, 3]); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(text).width + 8, lx = Math.max(padL + 2, Math.min(padL + w - tw, xx - tw / 2));
      let row = 0;
      while (placed.some((p) => p.row === row && lx < p.r + 4 && lx + tw > p.l - 4)) row++;
      placed.push({ l: lx, r: lx + tw, row });
      const ly = padT + h - 17 - row * 17;
      ctx.fillStyle = col.panel; ctx.fillRect(lx, ly, tw, 15);
      ctx.fillStyle = c; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, lx + 4, ly + 7.5);
      ctx.font = '12px Inter, system-ui, sans-serif';
    };
    vline(d.spot, `Spot ${fmt(d.spot, 0)}`, col.accent);
    for (const b of d.breakevens || []) { vline(b, `BE ${fmt(b, 0)}`, col.muted); ctx.fillStyle = col.ink; ctx.beginPath(); ctx.arc(x(b), y0, 3.5, 0, 7); ctx.fill(); }
    // hover guide
    if (this.hx != null && this.hx >= padL && this.hx <= padL + w) {
      const i = Math.max(0, Math.min(n - 1, Math.round(((this.hx - padL) / w) * (n - 1)))), xx = Math.round(x(xs[i])) + 0.5;
      ctx.strokeStyle = col.axis; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + h); ctx.stroke();
      for (const [v, c] of [[atT[i], paint('var(--s2)')], [atExp[i], paint('var(--s1)')]]) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(xx, y(v), 4.5, 0, 7); ctx.fill(); ctx.strokeStyle = col.panel; ctx.lineWidth = 2; ctx.stroke(); }
    }
    // legend
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    let lx = padL + 2;
    const items = [['At expiry', paint('var(--s1)'), []], [d.tLabel || 'Today', paint('var(--s2)'), [6, 4]]];
    if (d.band) items.push(['±1σ to expiry', col.accent, null]);
    for (const [t, c, dash] of items) {
      if (dash) { ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(lx, 10); ctx.lineTo(lx + 16, 10); ctx.stroke(); ctx.setLineDash([]); }
      else { ctx.fillStyle = c; ctx.globalAlpha = 0.22; ctx.fillRect(lx, 4, 16, 12); ctx.globalAlpha = 1; }
      ctx.fillStyle = col.muted; ctx.fillText(t, lx + 22, 10); lx += 22 + ctx.measureText(t).width + 14;
    }
  }
}
