// AudioSense UI helpers: element builder, icons, formatting and canvas plotting.

// Conditional children are written as `cond ? el : null` throughout the UI. The native append()
// would render those as the text "null", so AudioSense's append skips null/false/undefined (and flattens arrays).
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  const native = proto.append;
  proto.append = function (...kids) { native.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false)); };
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** h('div.card#x', {onclick}, children...) */
export function h(tag, attrs, ...kids) {
  const m = tag.match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export function toast(msg, ms = 2600) {
  const t = h('div.toast', msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

export const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
export const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const dbfs = (v, d = 0) => (v == null || !isFinite(v) || v < -150 ? '—' : `${v.toFixed(d)}`);
export const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
export const confLabel = (c) => (c == null ? '' : c >= 0.8 ? 'high confidence' : c >= 0.6 ? 'medium confidence' : 'low confidence');
export const sevClass = (cat) => `sev-${cat === 'critical' ? 'critical' : cat === 'warn' ? 'warn' : cat === 'good' ? 'good' : 'info'}`;

export const LOGO = `<svg viewBox="0 0 96 64" width="46" height="31" aria-label="AudioSense logo"><defs><linearGradient id="as-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22D3DA"/><stop offset="1" stop-color="#0FB5BE"/></linearGradient></defs><path d="M3 62 L27 3 L36 3 L15 62 Z" fill="var(--logo-a, #2B3540)"/><path d="M33 9 L38 3 L52 36 L46 36 Z" fill="var(--logo-a, #2B3540)"/><rect x="11" y="44" width="14" height="4" rx="2" fill="var(--logo-a, #2B3540)" opacity=".55"/><g fill="url(#as-g)"><rect x="26" y="44.5" width="2.6" height="3" rx="1.3"/><rect x="30.5" y="43" width="2.6" height="6" rx="1.3"/><rect x="35" y="41" width="2.6" height="10" rx="1.3"/><rect x="39.5" y="37" width="2.6" height="18" rx="1.3"/><rect x="44" y="33" width="2.6" height="26" rx="1.3"/><rect x="48.5" y="36" width="2.6" height="20" rx="1.3"/><rect x="53" y="39.5" width="2.6" height="13" rx="1.3"/><rect x="57.5" y="42" width="2.6" height="8" rx="1.3"/><rect x="62" y="44" width="2.6" height="4" rx="1.3"/></g><path d="M90 12 C84 4 76 3 71 3 C60 3 55 9 55 17 C55 27 64 29 72 31 C81 33 89 36 89 46 C89 56 81 61 71 61 C66 61 62 59.5 59 57" fill="none" stroke="url(#as-g)" stroke-width="10"/></svg>`;

const P = {
  dash: 'M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z',
  ear: 'M17 8.5a5 5 0 0 0-10 0c0 2 1 3 2 4s1.5 2 1.5 3.5A2.5 2.5 0 0 0 13 18.5c1.4 0 2-1 2.5-2M9.5 8.5a2.5 2.5 0 0 1 5 0c0 1.2-1 1.8-1.5 2.5',
  alert: 'M12 3 2 20h20zM12 9v5m0 3v.5',
  wave: 'M2 12h3l2-6 3 12 3-9 2 6 2-3h5',
  file: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6',
  live: 'M3 5h18v12H3zM8 21h8M12 17v4M7 13l3-4 2 3 2-2 3 3',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-2-1.2L14.5 2h-5l-.4 2.6a7.3 7.3 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.3 7.3 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.3 7.3 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  venue: 'M3 21V8l9-5 9 5v13M9 21v-6h6v6',
  check: 'M4 12l5 5L20 6',
  gauge: 'M4 17a8 8 0 1 1 16 0M12 17l4-6M7 17h1m8 0h1',
  calc: 'M5 3h14v18H5zM8 7h8M8 12h2m4 0h2M8 16h2m4 0h2',
  box: 'M3 7l9-4 9 4-9 4zm0 0v10l9 4 9-4V7M12 11v10',
  chat: 'M4 5h16v11H9l-5 4z',
  mixer: 'M6 3v18M12 3v18M18 3v18M4 8h4M10 15h4M16 10h4',
  memory: 'M5 4h14v16H5zM9 8h6M9 12h6M9 16h3',
  compare: 'M4 6h7v12H4zm9 0h7v12h-7z',
  ab: 'M3 18 7 6l4 12M4.5 14h5M14 6h4a3 3 0 0 1 0 6h-4zm0 6h4.5a3 3 0 0 1 0 6H14z',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14m0 3v.5',
  play: 'M7 4v16l13-8z', stop: 'M6 6h12v12H6z', star: 'M12 3l2.8 5.8 6.2.9-4.5 4.3 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.7l6.2-.9z',
};
export function icon(name, cls = 'ic') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${P[name] || ''}"/></svg>`;
}
export function iconEl(name, cls) { return h('span', { html: icon(name, cls), style: { display: 'inline-flex' } }); }

export function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

/** Size a canvas to its CSS box × devicePixelRatio. Returns the 2D context. */
export function fitCanvas(c) {
  const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), hh = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: r.width, h: r.height };
}

/** Log-frequency plot frame. */
export class FreqPlot {
  constructor(canvas, { fMin = 20, fMax = 20000, dbMin = -100, dbMax = 0, padL = 38, padB = 20, step = null } = {}) {
    Object.assign(this, { canvas, fMin, fMax, dbMin, dbMax, padL, padB, step });
  }
  begin() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    Object.assign(this, { ctx, w, h, pw: w - this.padL - 6, ph: h - this.padB - 6 });
    ctx.clearRect(0, 0, w, h);
    return this;
  }
  x(f) { return this.padL + (Math.log(f / this.fMin) / Math.log(this.fMax / this.fMin)) * this.pw; }
  f(x) { return this.fMin * Math.pow(this.fMax / this.fMin, (x - this.padL) / this.pw); }
  y(db) { return 6 + (1 - (db - this.dbMin) / (this.dbMax - this.dbMin)) * this.ph; }
  db(y) { return this.dbMin + (1 - (y - 6) / this.ph) * (this.dbMax - this.dbMin); }
  grid() {
    const { ctx } = this, g = cssVar('--grid'), g2 = cssVar('--grid2'), mut = cssVar('--muted');
    ctx.font = '10.5px Segoe UI, sans-serif'; ctx.fillStyle = mut; ctx.lineWidth = 1;
    for (const f of [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000]) {
      if (f < this.fMin || f > this.fMax) continue;
      const major = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].includes(f);
      ctx.strokeStyle = major ? g2 : g; ctx.beginPath(); ctx.moveTo(this.x(f) + 0.5, 6); ctx.lineTo(this.x(f) + 0.5, 6 + this.ph); ctx.stroke();
      if (major) { ctx.textAlign = 'center'; ctx.fillText(f >= 1000 ? `${f / 1000}k` : f, this.x(f), this.h - 5); }
    }
    const step = this.step || ((this.dbMax - this.dbMin) > 60 ? 20 : 10);
    for (let d = Math.ceil(this.dbMin / step) * step; d <= this.dbMax; d += step) {
      ctx.strokeStyle = g; ctx.beginPath(); ctx.moveTo(this.padL, this.y(d) + 0.5); ctx.lineTo(this.padL + this.pw, this.y(d) + 0.5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillText(d, this.padL - 5, this.y(d) + 3.5);
    }
  }
  /** Draw a spectrum array (dB per bin). */
  line(spec, binHz, color, width = 1.5, fill = null) {
    const { ctx } = this;
    ctx.beginPath();
    let started = false, lastX = -1, maxInPx = -Infinity;
    const k0 = Math.max(1, Math.floor(this.fMin / binHz)), k1 = Math.min(spec.length - 1, Math.ceil(this.fMax / binHz));
    for (let k = k0; k <= k1; k++) {
      const x = Math.round(this.x(k * binHz) * 2) / 2;
      const v = Math.max(this.dbMin, Math.min(this.dbMax, isFinite(spec[k]) ? spec[k] : this.dbMin));
      if (x === lastX) { if (v > maxInPx) maxInPx = v; continue; }
      if (lastX >= 0 && maxInPx > -Infinity) { const yy = this.y(maxInPx); if (!started) { ctx.moveTo(lastX, yy); started = true; } else ctx.lineTo(lastX, yy); }
      lastX = x; maxInPx = v;
    }
    if (lastX >= 0) ctx.lineTo(lastX, this.y(maxInPx));
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
    if (fill) { ctx.lineTo(lastX, 6 + this.ph); ctx.lineTo(this.x(k0 * binHz), 6 + this.ph); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); }
  }
  bars(centers, values, color, bwFactor = Math.pow(2, 1 / 6)) {
    const { ctx } = this;
    ctx.fillStyle = color;
    centers.forEach((c, i) => {
      const v = values[i]; if (v == null || !isFinite(v)) return;
      const x0 = this.x(c / bwFactor) + 1, x1 = this.x(c * bwFactor) - 1, y = this.y(Math.max(this.dbMin, Math.min(this.dbMax, v)));
      if (x1 > x0) ctx.fillRect(x0, y, x1 - x0, 6 + this.ph - y);
    });
  }
  marker(f, color, label) {
    const { ctx } = this, x = this.x(f);
    ctx.strokeStyle = color; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x, 6 + this.ph); ctx.stroke(); ctx.setLineDash([]);
    if (label) { ctx.fillStyle = color; ctx.font = '600 11px Segoe UI, sans-serif'; ctx.textAlign = x > this.w - 80 ? 'right' : 'left'; ctx.fillText(label, x + (x > this.w - 80 ? -4 : 4), 18); }
  }
}

/** Download a text/blob file. */
export function download(name, data, type = 'text/plain') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
