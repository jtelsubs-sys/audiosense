// AudioSense — room shape geometry for the Venue Planner (pure, testable).
// A room is a floor outline (polygon, metres, stage wall along y = 0) plus pillars, balconies and doors.
// Coordinates match venue.js: x across the room, y from the stage wall towards the back, z height.

export const SHAPES = [
  ['rectangle', 'Rectangle'],
  ['l-shape', 'L-shape'],
  ['fan', 'Fan (narrow at the stage)'],
  ['t-shape', 'T / cross (transepts)'],
  ['octagon', 'Octagon'],
  ['round', 'Round / oval'],
];

const P = (x, y) => ({ x: +x.toFixed(3), y: +y.toFixed(3) });

/** Outline for a preset shape that fits a W × L bounding box. */
export function presetOutline(kind, W, L) {
  switch (kind) {
    case 'l-shape': return [P(0, 0), P(W, 0), P(W, L * 0.55), P(W * 0.55, L * 0.55), P(W * 0.55, L), P(0, L)];
    case 'fan': return [P(W * 0.25, 0), P(W * 0.75, 0), P(W, L), P(0, L)];
    case 't-shape': return [P(W * 0.25, 0), P(W * 0.75, 0), P(W * 0.75, L * 0.3), P(W, L * 0.3), P(W, L * 0.55), P(W * 0.75, L * 0.55), P(W * 0.75, L), P(W * 0.25, L), P(W * 0.25, L * 0.55), P(0, L * 0.55), P(0, L * 0.3), P(W * 0.25, L * 0.3)];
    case 'octagon': { const a = W * 0.29, b = L * 0.29; return [P(a, 0), P(W - a, 0), P(W, b), P(W, L - b), P(W - a, L), P(a, L), P(0, L - b), P(0, b)]; }
    case 'round': return Array.from({ length: 20 }, (_, i) => { const t = (i / 20) * Math.PI * 2; return P(W / 2 + (W / 2) * Math.sin(t), L / 2 - (L / 2) * Math.cos(t)); });
    default: return [P(0, 0), P(W, 0), P(W, L), P(0, L)];
  }
}

/** The room's outline: the drawn one, or the W × L rectangle. */
export function roomOutline(v) {
  if (Array.isArray(v.outline) && v.outline.length >= 3) return v.outline;
  return presetOutline('rectangle', v.W || 0, v.L || 0);
}

export function bbox(poly) {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  const b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  return { ...b, w: b.x1 - b.x0, h: b.y1 - b.y0, area: (b.x1 - b.x0) * (b.y1 - b.y0) };
}

/** Moves the outline so its bounding box starts at 0,0; returns { outline, W, L, dx, dy }. */
export function normalise(poly) {
  const b = bbox(poly);
  return { outline: poly.map((p) => P(p.x - b.x0, p.y - b.y0)), W: +b.w.toFixed(3), L: +b.h.toFixed(3), dx: -b.x0, dy: -b.y0 };
}

export function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}
export function polyPerimeter(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; s += Math.hypot(q.x - p.x, q.y - p.y); }
  return s;
}

export function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Distance from a point to a line segment, and the parameter t of the closest point. */
export function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return { d: Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)), t };
}

/** Shortest distance from a point to the room's walls. */
export function wallDist(pt, poly) {
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, segDist(pt, poly[i], poly[(i + 1) % poly.length]).d);
  return m;
}

/** Nearest wall edge to a point: { i, d, t, x, y } (i = index of the edge's first corner). */
export function nearestEdge(pt, poly) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], s = segDist(pt, a, b);
    if (!best || s.d < best.d) best = { i, d: s.d, t: s.t, x: a.x + (b.x - a.x) * s.t, y: a.y + (b.y - a.y) * s.t };
  }
  return best;
}

/** Interior span of the room along the horizontal line y, the stretch containing xHint (or the widest). */
export function spanAt(poly, y, xHint) {
  const xs = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
  xs.sort((a, b) => a - b);
  const spans = [];
  for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i], xs[i + 1]]);
  if (!spans.length) return null;
  if (xHint != null) { const s = spans.find(([a, b]) => xHint >= a && xHint <= b); if (s) return s; }
  return spans.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
}

/** Does the 2-D segment a→b pass through a round pillar (centre c, radius r)? Endpoints inside don't count. */
export function segHitsCircle(a, b, c, r) {
  const s = segDist(c, a, b);
  return s.d < r && s.t > 0.02 && s.t < 0.98;
}

/** Does the 3-D path a→b pass through a balcony slab (rectangle x0..x1, y0..y1 at height z)? */
export function segHitsSlab(a, b, slab) {
  const za = a.z ?? 0, zb = b.z ?? 0;
  if ((za - slab.z) * (zb - slab.z) >= 0) return false; // both on the same side of the slab level
  const t = (slab.z - za) / (zb - za);
  const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
  return x > slab.x0 && x < slab.x1 && y > slab.y0 && y < slab.y1;
}

/** Room features with safe defaults. */
export function features(v) {
  const pillars = (v.pillars || []).filter((p) => p && p.size > 0).map((p) => ({ ...p, r: p.size / 2 }));
  const balconies = (v.balconies || []).filter((b) => b && b.w > 0 && b.d > 0 && b.z > 0)
    .map((b) => ({ ...b, x0: b.x - b.w / 2, x1: b.x + b.w / 2, y0: b.y - b.d / 2, y1: b.y + b.d / 2 }));
  const doors = (v.doors || []).filter((d) => d && d.w > 0);
  return { pillars, balconies, doors };
}

/** Next free id for a room feature. */
export const featureId = (kind) => `${kind}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
