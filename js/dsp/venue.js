// AudioSense — Venue Setup Planner engine (pure, deterministic, testable).
//
// Coordinates (metres): x across the room (0 = left wall seen from the audience), y from the stage wall (0)
// to the back wall (L), z height above the floor. Aim 0° = pointing straight at the back wall; positive =
// towards +x. Tilt = degrees down.
//
// Everything here is GEOMETRY: nominal coverage angles, distances, inverse-square level and a simple
// off-axis roll-off. It is an estimate for planning, NOT an acoustic simulation (no reflections, no
// frequency dependence, no interference except a flag where comb filtering is likely). Results say so.

import * as A from './acoustics.js';
import * as G from './room.js';

export const ASSUMED = { hDisp: 90, vDisp: 60, fillH: 90, fillV: 60, mountMax: 2.5 };

export function defaultVenue() {
  return {
    name: '', indoor: true, type: '', L: null, W: null, H: null, shape: 'rectangle',
    floor: 'wood', walls: 'plaster', ceiling: 'plaster', glassArea: 0, treatmentArea: 0,
    stage: { w: null, d: null, h: 0.4, pos: 'front', x: null },
    outline: null, pillars: [], balconies: [], doors: [],
    seating: 'rows', audience: null, standing: false, obstacles: '', event: 'mixed', tempC: 20,
    gear: {
      mains: { count: 2, hDisp: null, vDisp: null, maxSpl: null, label: '' },
      subs: { count: 0 }, monitors: { count: 0 }, mics: { count: 1, pattern: 'cardioid' },
      fills: { count: null, hDisp: null }, delays: { count: null, hDisp: null, vDisp: null },
      mixer: '', mountMax: null,
    },
  };
}

// ------------------------------------------------------------------------------------------------ parsing
const NUM = { one: 1, a: 1, an: 1, single: 1, two: 2, pair: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const UNITS = { m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm', cm: 'cm', ft: 'ft', feet: 'ft', foot: 'ft', "'": 'ft', in: 'in', inch: 'in', inches: 'in', '"': 'in' };
const U = "(m|meters?|metres?|cm|ft|feet|foot|'|in|inch(?:es)?|\")";
const num = (s) => (s == null ? null : /^\d/.test(s) ? parseFloat(s) : NUM[s.toLowerCase()] ?? null);
const len = (v, u) => A.toMetres(parseFloat(v), UNITS[(u || 'm').toLowerCase()] || 'm');

/**
 * Extract venue facts from a natural-language description. Returns { venue, found: [labels], missing: [labels] }.
 * Only what is actually stated is filled in.
 */
export function parseDescription(text, base = defaultVenue()) {
  const v = structuredClone(base), t = ` ${text.toLowerCase().replace(/[,;]/g, ' , ')} `, found = [];
  const set = (path, val, label) => { const k = path.split('.'); let o = v; for (let i = 0; i < k.length - 1; i++) o = o[k[i]]; o[k[k.length - 1]] = val; found.push(label); };
  let m;
  // "25 x 15 x 4 m" — explicit "long/wide/high" wins; "stage 8 x 4 m" and "90x40°" are not the room
  const axb = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${U}?\\s*(?:x|×|by)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?(?:\\s*(?:x|×|by)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?)?`, 'g');
  const roomAxB = () => {
    for (const mm of t.matchAll(axb)) {
      if (/stage[^.]{0,25}$/.test(t.slice(0, mm.index)) || /^\s*°/.test(t.slice(mm.index + mm[0].length))) continue;
      const u = mm[6] || mm[4] || mm[2];
      if (!u) continue; // a room size needs a unit
      const a = len(mm[1], mm[2] || u), b = len(mm[3], mm[4] || u);
      if (v.L == null) set('L', Math.max(a, b), 'length');
      if (v.W == null) set('W', Math.min(a, b), 'width');
      if (mm[5] && v.H == null) set('H', len(mm[5], mm[6] || u), 'height');
      return;
    }
  };
  const dim = (words) => t.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${U}\\s*(?:${words})`)) || t.match(new RegExp(`(?:${words})\\s*(?:of|is|:)?\\s*(?:about|approximately|approx\\.?)?\\s*(\\d+(?:\\.\\d+)?)\\s*${U}`));
  if (v.L == null && (m = dim('long|in length|length|deep'))) set('L', len(m[1], m[2]), 'length');
  if (v.W == null && (m = dim('wide|in width|width|across'))) set('W', len(m[1], m[2]), 'width');
  if (v.H == null && (m = dim('high|tall|ceiling height|ceiling|height'))) set('H', len(m[1], m[2]), 'height');
  if (v.L == null || v.W == null) roomAxB();
  if (/outdoor|outside|open[- ]air|field|park|tent/.test(t)) set('indoor', false, 'outdoor');
  for (const [re, ty] of [[/banquet|ballroom|reception hall|function hall/, 'banquet hall'], [/church|chapel|sanctuary|cathedral/, 'church'], [/auditorium|theat(?:er|re)/, 'auditorium'], [/conference|meeting room|boardroom/, 'conference room'], [/gym|sports hall|arena/, 'sports hall'], [/classroom|lecture/, 'lecture room'], [/club|bar|pub|restaurant/, 'club / restaurant'], [/hall/, 'hall']]) if (re.test(t)) { set('type', ty, 'venue type'); break; }
  if (/l[- ]shaped/.test(t)) set('shape', 'l-shape', 'shape'); else if (/rectangular|rectangle|square/.test(t)) set('shape', 'rectangle', 'shape'); else if (/fan[- ]shaped|round|circular|oval/.test(t)) set('shape', 'irregular', 'shape');
  const floorM = [[/carpet/, 'carpet'], [/tile|tiled|marble|terrazzo|stone floor/, 'tile'], [/wood(?:en)? floor|parquet|hardwood|timber floor/, 'wood'], [/concrete floor/, 'concrete'], [/vinyl|linoleum/, 'vinyl']];
  for (const [re, mat] of floorM) if (re.test(t)) { set('floor', mat, 'floor material'); break; }
  if ((m = t.match(/(glass|brick|concrete|plaster|wood(?:en)?|panel(?:led|ed)?|curtain(?:ed)?|drywall|gypsum)[a-z ]{0,12}walls?/))) set('walls', matKey(m[1]), 'wall material');
  if ((m = t.match(/(acoustic tile|tile|wood(?:en)?|plaster|concrete|metal|drywall|gypsum)[a-z ]{0,12}ceiling/))) set('ceiling', matKey(m[1]), 'ceiling material');
  if ((m = t.match(/(\d+)\s*(?:seated\s+|standing\s+)?(?:attendees|people|guests|persons|participants|audience|seats|congregants|delegates)/))) set('audience', +m[1], 'audience size');
  if (/standing/.test(t)) set('standing', true, 'standing audience'); else if (/seated|seating|chairs|tables/.test(t)) set('standing', false, 'seated audience');
  if (/round tables|banquet tables|tables/.test(t)) set('seating', 'tables', 'seating arrangement'); else if (/rows|theat(?:er|re) style|pews/.test(t)) set('seating', 'rows', 'seating arrangement');
  if ((m = t.match(/stage[^.]{0,40}?(?:at|on|in) the (front|back|rear|side|left|right|center|centre|middle)/))) set('stage.pos', /back|rear/.test(m[1]) ? 'front' : m[1].replace('centre', 'center'), 'stage location');
  else if (/stage/.test(t)) set('stage.pos', 'front', 'stage location');
  if ((m = t.match(new RegExp(`stage[^.]{0,30}?(\\d+(?:\\.\\d+)?)\\s*${U}?\\s*(?:x|×|by)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}`)))) { set('stage.w', len(m[1], m[2] || m[4]), 'stage width'); set('stage.d', len(m[3], m[4]), 'stage depth'); }
  const count = (words) => { const r = t.match(new RegExp(`(\\d+|one|a|an|single|two|pair of|couple of|three|four|five|six|seven|eight|nine|ten|twelve)\\s+(?:[a-z-]+\\s+){0,2}?(?:${words})`)); return r ? num(r[1].replace(/ of$/, '')) : null; };
  let c;
  if ((c = count('main speakers?|mains|speakers? (?:on stands|for the audience)|pa speakers?|loudspeakers?|tops'))) set('gear.mains.count', c, 'main speakers');
  else if ((c = count('speakers?'))) set('gear.mains.count', c, 'main speakers');
  if ((c = count('subwoofers?|subs\\b|bass bins?'))) set('gear.subs.count', c, 'subwoofers');
  if ((c = count('(?:stage |floor |wedge )?monitors?|wedges?'))) set('gear.monitors.count', c, 'monitors');
  if ((c = count('(?:wireless |handheld |lapel |lavalier |headset |vocal )?(?:microphones?|mics?)'))) set('gear.mics.count', c, 'microphones');
  if ((c = count('front[- ]fills?'))) set('gear.fills.count', c, 'front fills');
  if ((c = count('delay speakers?|delays?'))) set('gear.delays.count', c, 'delay speakers');
  if ((m = t.match(/(\d+)\s*°?\s*(?:x|×|by)\s*(\d+)\s*°/))) { set('gear.mains.hDisp', +m[1], 'speaker horizontal dispersion'); set('gear.mains.vDisp', +m[2], 'speaker vertical dispersion'); }
  if ((m = t.match(/(supercardioid|hypercardioid|cardioid|omni(?:directional)?)/))) set('gear.mics.pattern', m[1].replace('directional', ''), 'mic pattern');
  if ((m = t.match(/(-?\d+(?:\.\d+)?)\s*°?\s*(c|f)\b(?!\w)/)) && /°|degrees|temperature|celsius|fahrenheit/.test(t)) set('tempC', m[2] === 'f' ? A.fToC(+m[1]) : +m[1], 'temperature');
  for (const [re, ev] of [[/wedding|banquet|gala|dinner/, 'mixed'], [/conference|seminar|lecture|sermon|speech|talk|meeting/, 'speech'], [/concert|band|gig|dj|party/, 'music'], [/worship|service|church/, 'mixed']]) if (re.test(t)) { set('event', ev, 'event type'); break; }
  if ((m = t.match(/(behringer|midas|yamaha|allen\s*&?\s*heath|soundcraft|presonus|mackie|digico|roland)\s*([a-z0-9-]+)?/))) set('gear.mixer', `${cap(m[1])}${m[2] ? ' ' + m[2].toUpperCase() : ''}`, 'mixer');
  return { venue: v, found: [...new Set(found)], missing: missingDetails(v) };
}
function matKey(w) {
  w = w.replace(/(en|led|ed)$/, '');
  return { glass: 'glass', brick: 'brick', concrete: 'concrete', plaster: 'plaster', wood: 'wood', woode: 'wood', panel: 'woodPanel', pane: 'woodPanel', curtain: 'curtain', curtai: 'curtain', drywall: 'gypsum', gypsum: 'gypsum', tile: 'tile', 'acoustic tile': 'acousticTile', metal: 'metal' }[w] || 'plaster';
}
const cap = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** The details that matter most for the recommendations and are still unknown. */
export function missingDetails(v) {
  const m = [];
  if (!(v.L > 0)) m.push('Room length');
  if (!(v.W > 0)) m.push('Room width');
  if (v.indoor && !(v.H > 0)) m.push('Ceiling height');
  if (!(v.audience > 0)) m.push('Audience size');
  if (!(v.gear.mains.hDisp > 0) || !(v.gear.mains.vDisp > 0)) m.push('Main speaker dispersion (from the data sheet)');
  if (!(v.gear.mountMax > 0)) m.push('Maximum speaker mounting height (stand/rigging limit)');
  if (!(v.stage.w > 0) || !(v.stage.d > 0)) m.push('Stage size');
  return m;
}

// ------------------------------------------------------------------------------------------------ model
/** Resolved geometry with explicit assumptions. */
export function resolve(v) {
  const assumptions = [];
  const take = (val, def, msg) => { if (val > 0 || (val === 0 && def === 0)) return val; assumptions.push(msg); return def; };
  const W = v.W, L = v.L, H = v.indoor ? take(v.H, 4, 'Ceiling height not given — assumed 4 m.') : null;
  const poly = G.roomOutline(v), drawn = Array.isArray(v.outline) && v.outline.length >= 3;
  const area = Math.abs(G.polyArea(poly)), perimeter = G.polyPerimeter(poly);
  const front0 = G.spanAt(poly, 0.05, v.stage.x ?? W / 2) || [0, W];
  const stage = {
    w: take(v.stage.w, Math.min((front0[1] - front0[0]) * 0.5, 8), `Stage width not given — assumed ${Math.min((front0[1] - front0[0]) * 0.5, 8).toFixed(1)} m.`),
    d: take(v.stage.d, Math.min(L * 0.15, 4), `Stage depth not given — assumed ${Math.min(L * 0.15, 4).toFixed(1)} m.`),
    h: v.stage.h ?? 0.4,
    x: v.stage.x > 0 ? v.stage.x : (front0[0] + front0[1]) / 2,
  };
  if (drawn) assumptions.push(`Room shape as drawn: ${area.toFixed(0)} m² floor, ${perimeter.toFixed(0)} m of wall. Walls are treated as straight and vertical.`);
  const feat = G.features(v);
  if (feat.pillars.length) assumptions.push(`${feat.pillars.length} pillar${feat.pillars.length > 1 ? 's' : ''}: treated as blocking the direct sound behind ${feat.pillars.length > 1 ? 'them' : 'it'} (high frequencies are shadowed; low frequencies bend around).`);
  if (feat.balconies.length) assumptions.push('Balconies: seats on a balcony are evaluated at balcony height; sound paths through a balcony floor count as blocked.');
  const ear = v.standing ? 1.7 : 1.2;
  assumptions.push(`Ear height ${ear} m (${v.standing ? 'standing' : 'seated'} audience), flat floor.`);
  const gear = v.gear, mains = { ...gear.mains };
  if (!(mains.hDisp > 0)) { mains.hDisp = ASSUMED.hDisp; mains.assumedH = true; assumptions.push(`Main speaker horizontal coverage not given — assumed ${ASSUMED.hDisp}° (enter your model's specification).`); }
  if (!(mains.vDisp > 0)) { mains.vDisp = ASSUMED.vDisp; mains.assumedV = true; assumptions.push(`Main speaker vertical coverage not given — assumed ${ASSUMED.vDisp}°.`); }
  const mountMax = take(gear.mountMax, ASSUMED.mountMax, `Maximum mounting height not given — assumed speakers on stands up to ${ASSUMED.mountMax} m (bottom of the cabinet). Check the stand's rated height and load.`);
  // audience zone: in front of the stage with a clear zone, aisles at the sides, space at the back
  const front = stage.d + Math.max(1.5, Math.min(3, L * 0.08));
  const back = L - Math.max(1, Math.min(2, L * 0.05));
  const side = Math.max(0.8, Math.min(1.5, W * 0.06));
  const zone = { x0: side, x1: W - side, y0: front, y1: Math.max(front + 1, back) };
  const sx0 = stage.x - stage.w / 2, sx1 = stage.x + stage.w / 2;
  // a seat: inside the room, away from the walls, in front of the stage clearance, not on a pillar
  const inAud = (p) => p.y >= zone.y0 - 1e-9 && p.y <= zone.y1 + 1e-9 && G.pointInPoly(p, poly) && G.wallDist(p, poly) >= side - 1e-6
    && !(p.y < stage.d && p.x > sx0 && p.x < sx1) && !feat.pillars.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.r + 0.3);
  const audArea = drawn || feat.pillars.length ? estimateArea(zone, inAud) : (zone.x1 - zone.x0) * (zone.y1 - zone.y0);
  if (v.audience > 0) {
    const balArea = feat.balconies.reduce((a, b) => a + b.w * b.d * 0.8, 0);
    const per = (audArea + balArea) / v.audience;
    if (per < (v.standing ? 0.5 : 0.9)) assumptions.push(`The audience area (${(audArea + balArea).toFixed(0)} m²) is tight for ${v.audience} people (${per.toFixed(2)} m² each) — check the seating plan and capacity limits.`);
  }
  return { v, W, L, H, stage, ear, mains, mountMax, zone, assumptions, tempC: v.tempC ?? 20, poly, drawn, area, perimeter, audArea, side, inAud, ...feat };
}

function estimateArea(zone, inAud) {
  const n = 60, dx = (zone.x1 - zone.x0) / n, dy = (zone.y1 - zone.y0) / n;
  let k = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (inAud({ x: zone.x0 + (i + 0.5) * dx, y: zone.y0 + (j + 0.5) * dy })) k++;
  return k * dx * dy;
}

// ------------------------------------------------------------------------------------------------ evaluation
const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;
const wrap = (a) => ((a + 540) % 360) - 180;

/** Off-axis attenuation (dB): 0 on axis, −6 at the nominal coverage edge, steeper outside (simplified). */
function offAxis(hOff, vOff, hDisp, vDisp) {
  const rh = Math.abs(hOff) / (hDisp / 2), rv = Math.abs(vOff) / (vDisp / 2), r = Math.max(rh, rv);
  return r <= 1 ? -6 * r * r : Math.max(-30, -6 - 18 * (r - 1));
}

/** Direct level (dB, re 1 m on-axis) from speaker s at point p; also whether p is inside its coverage. */
export function contribution(s, p) {
  const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z;
  const dh = Math.hypot(dx, dy), d = Math.max(0.3, Math.hypot(dh, dz));
  const bearing = deg(Math.atan2(dx, dy));          // 0 = towards +y
  const hOff = wrap(bearing - s.aim);
  const elev = deg(Math.atan2(-dz, dh));            // degrees below horizontal
  const vOff = elev - s.tilt;
  const inside = Math.abs(hOff) <= s.hDisp / 2 && Math.abs(vOff) <= s.vDisp / 2;
  // audience shadowing (simplified): when the path grazes the heads of the row in front (< 0.15 m clearance
  // over 1 m), high frequencies are absorbed — up to −6 dB. Only for listeners beyond the first 2 m.
  const slope = -dz / dh, shadow = dh > 2 && p.z != null ? 6 * Math.min(1, Math.max(0, (0.15 - slope) / 0.15)) : 0;
  return { level: -20 * Math.log10(d) + offAxis(hOff, vOff, s.hDisp, s.vDisp) - shadow, inside, d, shadow };
}

const SOURCES = new Set(['main', 'fill', 'delay']);

/** Is the direct path from source s to point p blocked by a pillar or a balcony floor? */
export function blocked(R, s, p) {
  for (const c of R.pillars || []) if (G.segHitsCircle(s, p, c, c.r)) return 'pillar';
  for (const b of R.balconies || []) if (G.segHitsSlab(s, p, b)) return 'balcony';
  return null;
}
const BLOCK_DB = 12; // high-frequency shadow behind an obstacle (simplified; low frequencies diffract around)

/** Evaluate a layout over the audience zone (and any balconies). */
export function evaluate(R, layout, { step } = {}) {
  const { zone, ear } = R;
  const nx = Math.max(6, Math.min(40, Math.round((zone.x1 - zone.x0) / (step || 0.75)))), ny = Math.max(6, Math.min(48, Math.round((zone.y1 - zone.y0) / (step || 0.75))));
  const srcs = layout.filter((o) => SOURCES.has(o.type) && o.hDisp && o.vDisp);
  const inAud = R.inAud || (() => true);
  const grid = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const p = { x: zone.x0 + ((zone.x1 - zone.x0) * i) / nx, y: zone.y0 + ((zone.y1 - zone.y0) * j) / ny, z: ear };
    if (inAud(p)) grid.push(p);
  }
  for (const b of R.balconies || []) {
    const bx = Math.max(2, Math.round(b.w / (step || 0.75))), by = Math.max(1, Math.round(b.d / (step || 0.75)));
    for (let j = 0; j <= by; j++) for (let i = 0; i <= bx; i++) {
      const p = { x: b.x0 + 0.3 + ((b.w - 0.6) * i) / bx, y: b.y0 + 0.3 + ((b.d - 0.6) * j) / by, z: b.z + ear, bal: b.id || true };
      if (!R.poly || G.pointInPoly(p, R.poly)) grid.push(p);
    }
  }
  const pts = [];
  for (const p of grid) {
    let sum = 0, covered = false, mainsIn = [], best = -999, shadow = null;
    for (const s of srcs) {
      const c = contribution(s, p);
      const blk = R.pillars?.length || R.balconies?.length ? blocked(R, s, p) : null;
      if (blk) { c.level -= BLOCK_DB; c.inside = false; if (!shadow) shadow = blk; }
      sum += 10 ** (c.level / 10);
      if (c.inside) covered = true;
      if (c.level > best) best = c.level;
      if (s.type === 'main' && c.inside) mainsIn.push({ s, ...c });
    }
    // comb-filter risk: two mains inside coverage, within 4 dB, arriving > 1 ms apart
    let overlap = false;
    for (let a = 0; a < mainsIn.length; a++) for (let b = a + 1; b < mainsIn.length; b++) {
      if (Math.abs(mainsIn[a].level - mainsIn[b].level) < 4 && Math.abs(mainsIn[a].d - mainsIn[b].d) / A.speedOfSound(R.tempC) > 0.001) overlap = true;
    }
    pts.push({ ...p, level: sum ? 10 * Math.log10(sum) : -99, covered, overlap, shadow: covered ? null : shadow });
  }
  const cov = pts.filter((p) => p.covered);
  const lv = cov.map((p) => p.level).sort((a, b) => a - b);
  const q = (f) => (lv.length ? lv[Math.min(lv.length - 1, Math.floor(f * (lv.length - 1)))] : null);
  const spread = lv.length ? q(0.95) - q(0.05) : null;
  // front-to-back on the centre line (direct sound, all sources)
  const cxl = R.stage?.x ?? (zone.x0 + zone.x1) / 2, half = (zone.x1 - zone.x0) / nx / 2 + 1e-9;
  const col = pts.filter((p) => !p.bal && Math.abs(p.x - cxl) <= half);
  const centre = col.length > 1 ? col : pts.filter((p) => !p.bal && Math.abs(p.x - (zone.x0 + zone.x1) / 2) <= half);
  const ftb = centre.length > 1 ? centre[0].level - centre[centre.length - 1].level : null;
  return {
    pts, nx, ny, coverage: pts.length ? cov.length / pts.length : 0, spread, frontToBack: ftb, median: q(0.5),
    gaps: pts.filter((p) => !p.covered), overlap: pts.filter((p) => p.overlap), shadowed: pts.filter((p) => p.shadow),
  };
}

// ------------------------------------------------------------------------------------------------ recommendation
let uid = 0;
const obj = (type, props) => ({ id: `${type}-${++uid}`, type, ...props });

/** Score of a mains arrangement: coverage first, then even level, then staying off the side walls. */
function score(ev) { return ev.coverage * 100 - (ev.spread ?? 30) * 1.5 - ev.overlap.length / Math.max(1, ev.pts.length) * 10; }

function mainsCandidate(R, xs, aims, z, tilt) {
  return xs.map((x, i) => obj('main', { label: xs.length === 1 ? 'Main (centre)' : i === 0 ? 'Main L' : i === xs.length - 1 ? 'Main R' : 'Main C', x, y: R.stage.d + 0.3, z, aim: aims[i], tilt, hDisp: R.mains.hDisp, vDisp: R.mains.vDisp, maxSpl: R.mains.maxSpl || null }));
}

/** Choose the vertical aim so the pattern spans first → last row (or reaches the last row when it can't). */
function tiltFor(R, z, y) {
  const near = A.aimDown(z, R.ear, Math.max(0.5, R.zone.y0 - y)), far = A.aimDown(z, R.ear, R.zone.y1 - y);
  const v = R.mains.vDisp;
  return near - far <= v ? (near + far) / 2 : far + v / 2 - 2; // top edge just above the last row
}

/**
 * Generate a recommended layout from venue facts. Returns { R, layout, ev, notes, warnings, measure, delays, rt }.
 */
export function recommend(v) {
  if (!(v.L > 0 && v.W > 0)) throw new Error('Room length and width are needed.');
  uid = 0;
  const R = resolve(v);
  const { W, L, H, stage, zone, ear } = R;
  const notes = [], measure = [];
  const n = Math.max(1, Math.round(v.gear.mains.count || 2));
  const zMax = Math.min((H ?? 99) - 0.4, R.mountMax + 0.3); // acoustic centre ≈ 0.3 m above the cabinet bottom
  const zMin = Math.min(zMax, Math.max(ear + 0.6, (stage.h || 0) + 1.6));
  const ys = stage.d + 0.3;
  const heights = []; for (let z = zMax; z >= zMin - 1e-9; z -= 0.25) heights.push(+z.toFixed(2));
  if (!heights.length) heights.push(+zMax.toFixed(2));

  // ---- mains: search positions/angles against the real geometry
  let best = null;
  const coarse = { step: Math.max(0.75, Math.min(W, L) / 14) };
  const consider = (xs, aims, z) => {
    const lay = mainsCandidate(R, xs, aims, z, tiltFor(R, z, ys));
    const ev = evaluate(R, lay, coarse), sc = score(ev) + z * 0.5; // slight preference for height (sightlines, feedback, uniformity)
    if (!best || sc > best.sc) best = { sc, lay, xs, aims, z };
  };
  const margin = 0.5;
  // the room's width at the speaker line (follows angled or stepped walls); the stage may be off-centre
  const [wl, wr] = G.spanAt(R.poly, ys, stage.x) || [0, W];
  const sx0 = stage.x - stage.w / 2, sx1 = stage.x + stage.w / 2;
  for (const z of heights) {
    if (n === 1) consider([stage.x], [0], z);
    else {
      // mains flank the stage (sightlines, and microphones stay behind/between them): from the side-wall
      // clearance up to the stage edge; if the stage fills the width, up to 1 m inside its edge
      const edgeL = sx0 - wl, edgeR = wr - sx1, stageEdge = Math.min(edgeL, edgeR);
      const offMax = stageEdge >= margin + 0.3 ? stageEdge - 0.3 : Math.min((wr - wl) / 2 - 1, margin + 1);
      for (let off = margin; off <= offMax + 1e-9; off += Math.max(0.25, (wr - wl) / 60)) {
        for (let toe = 0; toe <= 35; toe += 2.5) {
          // symmetric about the stage when there is room on both sides, otherwise against each wall
          const xL = edgeL >= margin + 0.3 && edgeR >= margin + 0.3 ? sx0 - (stageEdge - off) : wl + off;
          const xR = edgeL >= margin + 0.3 && edgeR >= margin + 0.3 ? sx1 + (stageEdge - off) : wr - off;
          const xs = [xL, xR], aims = [toe, -toe];
          if (n >= 3) { xs.splice(1, 0, stage.x); aims.splice(1, 0, 0); }
          consider(xs, aims, z);
        }
      }
    }
  }
  const layout = best.lay;
  for (const m of layout) m.tilt = +m.tilt.toFixed(1);
  if (n > 3) notes.push(`${n} main speakers were listed; the plan uses ${layout.length}. Extra cabinets can be used as side fills for very wide rooms or kept as spares.`);

  // ---- subwoofers
  const nSub = Math.max(0, Math.round(v.gear.subs.count || 0));
  if (nSub === 1) layout.push(obj('sub', { label: 'Sub', x: stage.x, y: stage.d + 0.5, z: 0.3, aim: 0 }));
  else if (nSub >= 2) {
    // a centred, coupled stack avoids the "power alley" and dead spots of a spaced pair
    for (let i = 0; i < nSub; i++) layout.push(obj('sub', { label: `Sub ${i + 1}`, x: stage.x + (i - (nSub - 1) / 2) * 0.7, y: stage.d + 0.5, z: 0.3, aim: 0 }));
    const mains = layout.filter((o) => o.type === 'main');
    if (mains.length >= 2) {
      const sep = Math.abs(mains[mains.length - 1].x - mains[0].x);
      notes.push(`Subwoofers are grouped at the centre. If they must go under the mains (${sep.toFixed(1)} m apart), expect alternating loud and weak bass across the width (for seats off-centre the first cancellation is from about ${(A.speedOfSound(R.tempC) / (2 * sep)).toFixed(0)} Hz upward) — walk the room to check.`);
    }
  }

  // ---- microphones and monitors (on stage, behind the main speaker line)
  const nMic = Math.max(0, Math.round(v.gear.mics.count || 0)), pattern = (v.gear.mics.pattern || 'cardioid').toLowerCase();
  const micY = Math.max(0.6, stage.d - 1.0);
  const mics = [];
  for (let i = 0; i < nMic; i++) {
    const x = nMic === 1 ? stage.x : sx0 + 0.8 + ((stage.w - 1.6) * i) / Math.max(1, nMic - 1);
    const m = obj('mic', { label: nMic === 1 ? 'Mic' : `Mic ${i + 1}`, x, y: micY, z: (stage.h || 0) + 1.5, aim: 180, pattern });
    mics.push(m); layout.push(m);
  }
  const nMon = Math.max(0, Math.round(v.gear.monitors.count || 0));
  // monitors go in the microphone's rear null: cardioid 180°, super-/hypercardioid ≈ 125°/110° (pair either side)
  const nullOff = /hyper/.test(pattern) ? 70 : /super/.test(pattern) ? 55 : /omni/.test(pattern) ? null : 0;
  for (let i = 0; i < nMon; i++) {
    const m = mics.length ? mics[i % mics.length] : { x: stage.x, y: micY };
    const k = mics.length ? Math.floor(i / mics.length) : 0;
    const perMic = mics.length ? Math.ceil(nMon / mics.length) : nMon;
    const side = nullOff ? (k % 2 ? 1 : -1) : 0;
    const ang = rad((nullOff || 0) * side), r = 1.3;
    // several wedges for one cardioid mic sit side by side on the rear axis
    const spread = !nullOff && perMic > 1 ? (k - (perMic - 1) / 2) * 0.8 : 0;
    const x = m.x + Math.sin(ang) * r + spread, y = Math.min(stage.d - 0.2, m.y + Math.cos(ang) * r);
    layout.push(obj('monitor', { label: nMon === 1 ? 'Monitor' : `Monitor ${i + 1}`, x, y, z: (stage.h || 0) + 0.3, aim: deg(Math.atan2(m.x - x, m.y - y)), tilt: -35, hDisp: 60, vDisp: 60 }));
  }
  if (nMon && nullOff === null) notes.push('Omnidirectional microphones have no rear null — keep monitor levels low or use in-ear monitors.');

  // ---- front fills: front rows below the mains' pattern, or a gap between L and R at the first row
  let ev = evaluate(R, layout);
  const firstY = Math.min(...ev.pts.filter((p) => !p.bal).map((p) => p.y));
  const firstRow = ev.pts.filter((p) => !p.bal && p.y === firstY);
  const frontGap = firstRow.filter((p) => !p.covered).length / Math.max(1, firstRow.length);
  const fillsGiven = v.gear.fills.count;
  const fillH = v.gear.fills.hDisp > 0 ? v.gear.fills.hDisp : ASSUMED.fillH;
  if (frontGap > 0.15 || fillsGiven > 0) {
    const dFirst = zone.y0 - stage.d + 0.2;
    const fr = firstRow.length ? [Math.min(...firstRow.map((p) => p.x)), Math.max(...firstRow.map((p) => p.x))] : [zone.x0, zone.x1];
    const fw = Math.max(0.5, fr[1] - fr[0]);
    const need = Math.max(1, Math.ceil(fw / Math.max(0.5, A.coverageWidth(dFirst, fillH))));
    const nf = fillsGiven > 0 ? fillsGiven : need;
    for (let i = 0; i < nf; i++) {
      const x = fr[0] + (fw * (i + 0.5)) / nf;
      layout.push(obj('fill', { label: `Front fill ${i + 1}`, x, y: stage.d - 0.1, z: Math.max(0.4, stage.h || 0.4), aim: 0, tilt: Math.max(0, A.aimDown(Math.max(0.4, stage.h || 0.4), ear, dFirst + 1)), hDisp: fillH, vDisp: v.gear.fills.hDisp > 0 ? 60 : ASSUMED.fillV, assumed: !(v.gear.fills.hDisp > 0) }));
    }
    if (fillsGiven > 0 && fillsGiven < need) notes.push(`${fillsGiven} front fill${fillsGiven > 1 ? 's' : ''} listed; about ${need} would cover the full width of the first rows geometrically.`);
    else if (!fillsGiven) notes.push(`About ${(frontGap * 100).toFixed(0)}% of the first row is outside the main speakers' coverage. ${need} small front-fill speaker${need > 1 ? 's' : ''} at the stage edge would cover it.`);
  }

  // ---- reverberation estimate and delay speakers
  let rt = null;
  if (v.indoor && H) {
    const audArea = v.audience > 0 && !v.standing ? Math.min(R.audArea, v.audience * 0.6) : 0;
    const r = A.reverbTime(R.area * H, A.roomSurfaces({ L, W, H, area: R.area, perimeter: R.perimeter, floor: v.floor, walls: v.walls, ceiling: v.ceiling, audienceArea: audArea, glassArea: v.glassArea || 0, treatmentArea: v.treatmentArea || 0 }));
    const mid = (r[2].eyring + r[3].eyring) / 2;
    const Q = A.qFromCoverage(R.mains.hDisp, R.mains.vDisp);
    rt = { bands: r, mid, Dc: A.criticalDistance(Q, R.area * H, mid), Q };
  }
  const mainsNow = layout.filter((o) => o.type === 'main');
  const mainsOnly = evaluate(R, mainsNow);
  const med = mainsOnly.median;
  // depth at which the mains' direct sound on the centre line falls 8 dB below the audience median
  const clHalf = (zone.x1 - zone.x0) / mainsOnly.nx / 2 + 1e-9;
  let cl = mainsOnly.pts.filter((p) => !p.bal && Math.abs(p.x - stage.x) < clHalf);
  if (cl.length < 2) cl = mainsOnly.pts.filter((p) => !p.bal && Math.abs(p.x - (zone.x0 + zone.x1) / 2) < clHalf);
  const weakFrom = cl.find((p, i) => i > 0 && p.level < med - 8)?.y ?? null;
  const distBack = Math.hypot(zone.y1 - ys, mainsNow[0].z - ear);
  const dcMult = v.event === 'speech' ? 3 : 3.5;
  const reverbLimit = rt && v.event !== 'music' ? dcMult * rt.Dc : null; // beyond ≈ 3 × Dc speech intelligibility suffers
  let delayFrom = null, why = null;
  if (weakFrom != null && zone.y1 - weakFrom >= 4) { delayFrom = weakFrom; why = `the main speakers' direct sound is more than 8 dB below the audience average from about ${weakFrom.toFixed(1)} m`; }
  if (reverbLimit && distBack > reverbLimit) {
    const y = ys + Math.sqrt(Math.max(0, reverbLimit ** 2 - (mainsNow[0].z - ear) ** 2));
    if (y < zone.y1 - 4 && (delayFrom == null || y < delayFrom)) { delayFrom = y; why = `seats beyond ≈ ${reverbLimit.toFixed(0)} m (about ${dcMult}× the estimated critical distance of ${rt.Dc.toFixed(1)} m) hear much more room reflection than direct sound, which reduces speech clarity`; }
  }
  if (v.gear.delays.count === 0 && delayFrom != null) { notes.push(`Delay speakers would help: ${why}. None are listed, so consider them, or raise the main speakers / reduce reverberation.`); delayFrom = null; }
  const delays = [];
  if (delayFrom != null) {
    const dh = v.gear.delays.hDisp > 0 ? v.gear.delays.hDisp : ASSUMED.hDisp, dv = v.gear.delays.vDisp > 0 ? v.gear.delays.vDisp : ASSUMED.vDisp;
    const y = Math.max(zone.y0 + 2, delayFrom - 1.5);
    const zd = Math.min((H ?? 99) - 0.4, R.mountMax + 0.3);
    const depth = zone.y1 - y;
    const sp = G.spanAt(R.poly, y, stage.x) || [0, W], dx0 = Math.max(zone.x0, sp[0] + R.side), dx1 = Math.min(zone.x1, sp[1] - R.side);
    const need = Math.max(1, Math.ceil((dx1 - dx0) / Math.max(1, A.coverageWidth(Math.max(2, depth * 0.6), dh))));
    const nd = v.gear.delays.count > 0 ? v.gear.delays.count : Math.min(need, 4);
    for (let i = 0; i < nd; i++) {
      const x = nd === 1 ? (dx0 + dx1) / 2 : nd === 2 ? (i ? dx1 : dx0) : dx0 + ((dx1 - dx0) * i) / (nd - 1);
      const aim = nd === 2 ? (i ? -10 : 10) : 0;
      const p = { x, y, z: zd };
      const main = mainsNow.reduce((a, m) => (A.dist3(m, p) < A.dist3(a, p) ? m : a));
      const ms = A.delayMs(A.dist3(main, p), R.tempC);
      const d = obj('delay', { label: `Delay ${i + 1}`, x, y, z: zd, aim, tilt: +tiltForRange(zd, ear, 2.5, depth, dv).toFixed(1), hDisp: dh, vDisp: dv, delayMs: +(ms + 10).toFixed(1), refMain: main.label, assumed: !(v.gear.delays.hDisp > 0) });
      delays.push(d); layout.push(d);
    }
    notes.push(`Delay speakers recommended about ${y.toFixed(1)} m from the stage wall because ${why}. Starting delay ≈ ${delays.map((d) => d.delayMs).join(' / ')} ms (distance to ${delays[0].refMain} ÷ speed of sound at ${R.tempC} °C, + 10 ms so the sound still seems to come from the stage) — verify by measurement.`);
    if (zone.y1 - y > 15) notes.push('The area behind the delays is still deep; a second ring of delays may be needed — evaluate after placing the first.');
  }

  if (!delays.length && mainsOnly.frontToBack != null && mainsOnly.frontToBack > 10) {
    notes.push(`The last rows receive about ${mainsOnly.frontToBack.toFixed(0)} dB less direct sound than the first rows (centre line). If the back sounds distant or unclear, raise the main speakers, increase the down-tilt slightly, or add delay speakers — check by walking the room.`);
  }

  // ---- FOH (mixer) position: inside the main coverage, near the centre line, not against the back wall
  const fohY = Math.min(zone.y1 - 1.2, zone.y0 + (zone.y1 - zone.y0) * 0.66);
  let foh = obj('foh', { label: 'Mixer (FOH)', x: stage.x + Math.min(1.5, W * 0.06), y: Math.max(zone.y0 + 1, fohY), z: 1.2, w: 1.8, d: 1.2 });
  if (!R.inAud({ x: foh.x, y: foh.y })) { // drawn rooms / pillars: nearest free spot near the centre line
    const cand = ev.pts.filter((p) => !p.bal && p.covered).sort((a, b) => Math.hypot(a.x - foh.x, a.y - foh.y) - Math.hypot(b.x - foh.x, b.y - foh.y))[0];
    if (cand) { foh.x = cand.x; foh.y = cand.y; }
  }
  layout.push(foh);
  for (const b of R.balconies) {
    const under = Math.max(0, Math.min(b.y1, zone.y1) - Math.max(b.y0, zone.y0)), open = b.z;
    const lim = v.event === 'music' ? 1 : 2;
    if (under > lim * open) notes.push(`${b.label || 'Balcony'}: the seats underneath are about ${under.toFixed(1)} m deep under a ${b.z.toFixed(1)} m opening — deeper than about ${lim}× the opening height, so they will sound dull and distant. Plan small under-balcony fill speakers (delayed to the mains).`);
  }
  if (ev.shadowed?.length) notes.push(`${Math.round((ev.shadowed.length / Math.max(1, ev.pts.length)) * 100)}% of the seats have no clear line to any speaker (behind a pillar or under a balcony; shown with a dark dot). Move or add a speaker so these seats can "see" one, or avoid selling those seats.`);
  notes.push('Mixer position: within the main speakers\' coverage, near the centre line and away from the back wall, so the operator hears what the audience hears. Keep aisles and exits clear around it.');

  ev = evaluate(R, layout);
  const warnings = safetyWarnings(v, R, layout);
  measure.push(...measurementPoints(R, layout, ev));
  return { R, layout, ev, notes, warnings, measure, delays, rt, chosen: { height: best.z, spacing: n >= 2 ? Math.abs(mainsNow[mainsNow.length - 1].x - mainsNow[0].x) : 0 } };
}

function tiltForRange(z, ear, near, far, v) {
  const a = A.aimDown(z, ear, near), b = A.aimDown(z, ear, far);
  return a - b <= v ? (a + b) / 2 : b + v / 2 - 2;
}

/** Everything the plan should warn about — safety first. No rigging instructions. */
export function safetyWarnings(v, R, layout) {
  const w = [
    'Speaker stands: use stands rated for the cabinet weight and height, fully extended legs, safety pins in, and sandbags or weights on the legs. Never exceed the stand manufacturer\'s height or load limits.',
    'Keep every exit, emergency route and fire door clear of speakers, stands, cases and cables.',
    'Run cables along walls or under cable ramps / gaffer tape; never across walkways without protection.',
    'Flying or wall-mounting speakers needs rated hardware, approved rigging points and a qualified rigger — AudioSense does not provide structural rigging instructions.',
  ];
  if (!v.indoor) w.push('Outdoors: wind loads on speakers on stands are significant — reduce height, add weight, and follow the manufacturer\'s wind limits. Protect equipment and power from rain.');
  const mains = layout.filter((o) => o.type === 'main');
  if (mains.some((m) => m.z > 2.8)) w.push('Mains are higher than 2.8 m: this usually needs a lifting stand or rigging — confirm the equipment is rated for it.');
  return w;
}

/** Risk areas and where to measure. */
export function risks(R, layout, ev) {
  const out = [];
  const mains = layout.filter((o) => o.type === 'main'), mics = layout.filter((o) => o.type === 'mic'), mons = layout.filter((o) => o.type === 'monitor');
  for (const m of mics) {
    for (const s of mains) {
      const c = contribution(s, { x: m.x, y: m.y, z: m.z });
      const d = A.dist2(s, m);
      if (c.inside) out.push({ sev: 'critical', x: m.x, y: m.y, text: `${m.label} is inside ${s.label}'s coverage — high feedback risk. Move the microphone behind the speakers or re-aim them.` });
      else if (d < 2) out.push({ sev: 'warn', x: m.x, y: m.y, text: `${m.label} is only ${d.toFixed(1)} m from ${s.label} — feedback risk; keep microphones behind and away from the main speakers.` });
    }
    for (const mo of mons) {
      const ang = Math.abs(wrap(deg(Math.atan2(mo.x - m.x, mo.y - m.y)) - m.aim));
      const nullAt = /hyper/.test(m.pattern) ? 110 : /super/.test(m.pattern) ? 125 : /omni/.test(m.pattern) ? null : 180;
      if (A.dist2(mo, m) < 3 && nullAt != null && Math.abs(ang - nullAt) > 40 && ang < 120) out.push({ sev: 'warn', x: mo.x, y: mo.y, text: `${mo.label} is ${ang.toFixed(0)}° off ${m.label}'s axis — not in its rear null (${nullAt}° for ${m.pattern}). Feedback risk.` });
    }
  }
  // room: objects outside the walls, on pillars, or blocking a door / exit
  if (R.poly) for (const o of layout) {
    if (!G.pointInPoly(o, R.poly)) out.push({ sev: 'warn', x: o.x, y: o.y, text: `${o.label} is outside the room outline.` });
    for (const c of R.pillars || []) if (Math.hypot(o.x - c.x, o.y - c.y) < c.r + 0.2) out.push({ sev: 'warn', x: o.x, y: o.y, text: `${o.label} sits on ${c.label || 'a pillar'}.` });
  }
  for (const d of R.doors || []) {
    const near = layout.filter((o) => o.type !== 'mic' && Math.hypot(o.x - d.x, o.y - d.y) < d.w / 2 + 1.0);
    for (const o of near) out.push({ sev: d.exit ? 'critical' : 'warn', x: o.x, y: o.y, text: `${o.label} is within 1 m of ${d.label || 'a door'}${d.exit ? ' (emergency exit)' : ''} — keep doors and exit routes clear.` });
  }
  const gapShare = ev.gaps.length / Math.max(1, ev.pts.length);
  if (gapShare > 0.03) out.push({ sev: 'warn', text: `${(gapShare * 100).toFixed(0)}% of the audience area is outside every speaker's nominal coverage (shown hatched).` });
  const shade = (ev.shadowed?.length || 0) / Math.max(1, ev.pts.length);
  if (shade > 0.02) out.push({ sev: 'warn', text: `${(shade * 100).toFixed(0)}% of the seats have no clear line of sight to any speaker (behind a pillar or under a balcony) — they will sound dull and quiet.` });
  if (ev.overlap.length / Math.max(1, ev.pts.length) > 0.15) out.push({ sev: 'info', text: 'Large area where two main speakers overlap at similar level with different arrival times — comb filtering (uneven, "phasey" sound) is likely there.' });
  return out;
}

function measurementPoints(R, layout, ev) {
  const { zone } = R, out = [];
  const cx = R.stage?.x ?? (zone.x0 + zone.x1) / 2;
  out.push({ x: cx, y: zone.y0 + 0.5, label: 'First row, centre' });
  out.push({ x: cx, y: (zone.y0 + zone.y1) / 2, label: 'Middle, centre' });
  const midRow = ev.pts.filter((p) => !p.bal && Math.abs(p.y - (zone.y0 + zone.y1) / 2) < (zone.y1 - zone.y0) / ev.ny);
  const sideSeat = midRow.length ? midRow.reduce((a, p) => (p.x < a.x ? p : a)) : { x: zone.x0 + 0.5, y: (zone.y0 + zone.y1) / 2 };
  out.push({ x: sideSeat.x, y: sideSeat.y, label: 'Side seats near the wall' });
  if (ev.shadowed?.length) { const s = ev.shadowed[Math.floor(ev.shadowed.length / 2)]; out.push({ x: s.x, y: s.y, label: s.shadow === 'pillar' ? 'Seat behind a pillar' : 'Seat under the balcony' }); }
  for (const b of R.balconies || []) out.push({ x: b.x, y: b.y, label: `${b.label || 'Balcony'} (upstairs)` });
  out.push({ x: cx, y: zone.y1 - 0.5, label: 'Last row' });
  if (layout.some((o) => o.type === 'delay')) { const d = layout.find((o) => o.type === 'delay'); out.push({ x: d.x, y: Math.min(zone.y1 - 0.5, d.y + 4), label: 'Delay/main transition — check alignment' }); }
  if (layout.filter((o) => o.type === 'sub').length >= 2) out.push({ x: cx + 2, y: (zone.y0 + zone.y1) / 2, label: 'Walk across the width for bass evenness' });
  return out;
}

/** Summary metrics for comparing configurations. */
export function metrics(R, layout) {
  const ev = evaluate(R, layout);
  const mains = layout.filter((o) => o.type === 'main');
  const maxSpl = mains[0]?.maxSpl;
  let backSpl = null;
  if (maxSpl) {
    const back = ev.pts.filter((q) => !q.bal).reduce((a, q) => (q.y > a.y || (q.y === a.y && Math.abs(q.x - (R.stage?.x ?? 0)) < Math.abs(a.x - (R.stage?.x ?? 0))) ? q : a), { y: -1, x: 0 });
    const p = back.y >= 0 ? { x: back.x, y: back.y, z: R.ear } : { x: (R.zone.x0 + R.zone.x1) / 2, y: R.zone.y1, z: R.ear };
    const lv = mains.map((m) => maxSpl + contribution(m, p).level);
    backSpl = A.sumIncoherent(lv);
  }
  const r = risks(R, layout, ev);
  return { ev, coverage: ev.coverage, spread: ev.spread, frontToBack: ev.frontToBack, backSpl, risks: r, feedbackRisks: r.filter((x) => x.sev === 'critical' || /feedback/i.test(x.text)).length };
}
