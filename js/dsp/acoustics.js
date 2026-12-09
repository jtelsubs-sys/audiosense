// AudioSense — deterministic acoustics formulas used by the calculators and the venue planner.
// Pure functions, SI units (metres, seconds, °C, Hz, ohms, watts). No estimates without saying so.

export const C20 = 343.2; // m/s at 20 °C

/** Speed of sound in dry air: c = 331.3 · √(1 + T/273.15) m/s. */
export const speedOfSound = (tC = 20) => 331.3 * Math.sqrt(1 + tC / 273.15);
/** Propagation time over `m` metres, in milliseconds. */
export const delayMs = (m, tC = 20) => (m / speedOfSound(tC)) * 1000;
export const wavelength = (f, tC = 20) => speedOfSound(tC) / f;
export const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

/** Width covered at distance d by a nominal coverage angle (°): 2·d·tan(θ/2). */
export const coverageWidth = (d, angleDeg) => 2 * d * Math.tan((angleDeg * Math.PI) / 360);
/** Angle (°) needed to cover width w at distance d. */
export const coverageAngle = (d, w) => (2 * Math.atan(w / (2 * d)) * 180) / Math.PI;
/** Downward aim (°) from a source at height hs to a target at height ht, horizontal distance d. */
export const aimDown = (hs, ht, d) => (Math.atan2(hs - ht, d) * 180) / Math.PI;

/** Free-field (inverse-square) level change from d1 to d2: −20·log10(d2/d1) dB. */
export const inverseSquare = (d1, d2) => -20 * Math.log10(d2 / d1);
export const splAt = (spl1m, d) => spl1m - 20 * Math.log10(Math.max(d, 1e-6));

// ---- decibels
export const dbFromVoltageRatio = (r) => 20 * Math.log10(r);
export const dbFromPowerRatio = (r) => 10 * Math.log10(r);
export const voltageRatioFromDb = (db) => 10 ** (db / 20);
export const powerRatioFromDb = (db) => 10 ** (db / 10);
export const dBuToVolts = (dbu) => 0.7746 * 10 ** (dbu / 20);
export const voltsTodBu = (v) => 20 * Math.log10(v / 0.7746);
export const dBVToVolts = (dbv) => 10 ** (dbv / 20);
/** Sum of uncorrelated (incoherent) sources. */
export const sumIncoherent = (levels) => 10 * Math.log10(levels.reduce((a, l) => a + 10 ** (l / 10), 0));
/** Sum of identical coherent (in-phase) sources — best case, e.g. two identical subs together. */
export const sumCoherentIdentical = (level, n) => level + 20 * Math.log10(n);

// ---- loads and power
export const seriesOhms = (rs) => rs.reduce((a, r) => a + r, 0);
export const parallelOhms = (rs) => 1 / rs.reduce((a, r) => a + 1 / r, 0);
export const powerFromVoltage = (v, r) => (v * v) / r;
export const voltageFromPower = (p, r) => Math.sqrt(p * r);
export const currentFromPower = (p, r) => Math.sqrt(p / r);
/** Passive speaker: maximum SPL at d from sensitivity (dB SPL @ 1 W / 1 m) and power (theoretical, before compression). */
export const splFromSensitivity = (sens, watts, d = 1) => sens + 10 * Math.log10(watts) - 20 * Math.log10(d);
export const wattsForSpl = (sens, targetSpl, d = 1) => 10 ** ((targetSpl - sens + 20 * Math.log10(d)) / 10);

// ---- latency, microphones
export const samplesToMs = (n, sr) => (n / sr) * 1000;
export const msToMetres = (ms, tC = 20) => (ms / 1000) * speedOfSound(tC);
/** First comb-filter notch for a path difference Δd (m): f = c / (2·Δd); further notches at odd multiples. */
export const combNotches = (dd, tC = 20, count = 4) => Array.from({ length: count }, (_, k) => ((2 * k + 1) * speedOfSound(tC)) / (2 * dd));

// ---- rooms
/** Rectangular-room modes up to fMax: f = c/2 · √((nx/L)² + (ny/W)² + (nz/H)²). */
export function roomModes(L, W, H, { tC = 20, fMax = 200, maxOrder = 6 } = {}) {
  const c = speedOfSound(tC), out = [];
  for (let a = 0; a <= maxOrder; a++) for (let b = 0; b <= maxOrder; b++) for (let d = 0; d <= maxOrder; d++) {
    if (!a && !b && !d) continue;
    const f = (c / 2) * Math.sqrt((a / L) ** 2 + (b / W) ** 2 + (d / H) ** 2);
    if (f > fMax) continue;
    const nz = [a, b, d].filter(Boolean).length;
    out.push({ f, n: [a, b, d], type: nz === 1 ? 'axial' : nz === 2 ? 'tangential' : 'oblique' });
  }
  return out.sort((x, y) => x.f - y.f);
}

/** Typical published absorption coefficients (octave bands 125 Hz–4 kHz). Textbook averages, not a specific product. */
export const BANDS_OCT = [125, 250, 500, 1000, 2000, 4000];
export const MATERIALS = {
  concrete: { name: 'Concrete / painted block', a: [0.01, 0.01, 0.02, 0.02, 0.02, 0.03] },
  brick: { name: 'Brick, unglazed', a: [0.03, 0.03, 0.03, 0.04, 0.05, 0.07] },
  plaster: { name: 'Plaster on masonry', a: [0.01, 0.02, 0.02, 0.03, 0.04, 0.05] },
  gypsum: { name: 'Gypsum board on studs', a: [0.29, 0.10, 0.05, 0.04, 0.07, 0.09] },
  wood: { name: 'Wood floor / boards', a: [0.15, 0.11, 0.10, 0.07, 0.06, 0.07] },
  woodPanel: { name: 'Thin wood panelling', a: [0.42, 0.21, 0.10, 0.08, 0.06, 0.06] },
  tile: { name: 'Tile / marble / terrazzo', a: [0.01, 0.01, 0.01, 0.02, 0.02, 0.02] },
  vinyl: { name: 'Vinyl / linoleum on concrete', a: [0.02, 0.03, 0.03, 0.03, 0.03, 0.02] },
  carpet: { name: 'Carpet on concrete', a: [0.02, 0.06, 0.14, 0.37, 0.60, 0.65] },
  carpetPad: { name: 'Carpet on underlay', a: [0.08, 0.24, 0.57, 0.69, 0.71, 0.73] },
  glass: { name: 'Window glass', a: [0.35, 0.25, 0.18, 0.12, 0.07, 0.04] },
  curtain: { name: 'Heavy curtains (draped)', a: [0.07, 0.31, 0.49, 0.75, 0.70, 0.60] },
  acousticTile: { name: 'Acoustic ceiling tile', a: [0.70, 0.66, 0.72, 0.92, 0.88, 0.75] },
  metal: { name: 'Metal deck / sheet', a: [0.05, 0.05, 0.05, 0.05, 0.05, 0.05] },
  fabricPanel: { name: 'Fabric-covered absorber panel (≈ 50 mm)', a: [0.20, 0.55, 0.95, 1.0, 1.0, 1.0] },
  audience: { name: 'Seated audience (per m² of area)', a: [0.60, 0.74, 0.88, 0.96, 0.93, 0.85] },
  open: { name: 'Open (outdoors / open doorway)', a: [1, 1, 1, 1, 1, 1] },
};

/**
 * Reverberation estimate from surfaces [{area, material}] and volume.
 * Returns per octave band Sabine and Eyring T60 (s). Air absorption ignored (small below 2 kHz in small rooms).
 */
export function reverbTime(volume, surfaces) {
  const S = surfaces.reduce((a, s) => a + s.area, 0);
  return BANDS_OCT.map((f, i) => {
    const A = surfaces.reduce((a, s) => a + s.area * (MATERIALS[s.material]?.a[i] ?? 0), 0);
    const am = Math.min(A / S, 0.999);
    return { f, A, alpha: am, sabine: (0.161 * volume) / A, eyring: (0.161 * volume) / (-S * Math.log(1 - am)) };
  });
}

/** Surfaces of a room (floor, ceiling, walls; rectangular unless area/perimeter are given) with chosen materials; audience covers part of the floor. */
export function roomSurfaces({ L, W, H, area = null, perimeter = null, floor = 'wood', ceiling = 'plaster', walls = 'plaster', audienceArea = 0, glassArea = 0, treatmentArea = 0 }) {
  // area / perimeter: for rooms that are not rectangular (drawn outline); otherwise L × W
  const fa = area > 0 ? area : L * W, wallArea = (perimeter > 0 ? perimeter : 2 * (L + W)) * H;
  const out = [
    { name: 'Floor', area: Math.max(0, fa - audienceArea), material: floor },
    { name: 'Ceiling', area: fa, material: ceiling },
    { name: 'Walls', area: Math.max(0, wallArea - glassArea - treatmentArea), material: walls },
  ];
  if (audienceArea > 0) out.push({ name: 'Audience', area: audienceArea, material: 'audience' });
  if (glassArea > 0) out.push({ name: 'Windows', area: glassArea, material: 'glass' });
  if (treatmentArea > 0) out.push({ name: 'Acoustic treatment', area: treatmentArea, material: 'fabricPanel' });
  return out;
}

/** Critical distance (m): Dc ≈ 0.057 · √(Q·V / T60). Beyond it reverberant sound dominates direct sound. */
export const criticalDistance = (Q, V, t60) => 0.057 * Math.sqrt((Q * V) / t60);
/** Directivity factor Q from nominal −6 dB coverage angles (°): Molloy's approximation Q = 180° / asin(sin(h/2)·sin(v/2)). */
export const qFromCoverage = (h, v) => 180 / ((Math.asin(Math.sin((h * Math.PI) / 360) * Math.sin((v * Math.PI) / 360)) * 180) / Math.PI);
/** Schroeder frequency (Hz): above it the room behaves statistically; below it modes dominate. */
export const schroeder = (t60, V) => 2000 * Math.sqrt(t60 / V);

// ---- units
export const UNIT = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };
export const toMetres = (v, unit = 'm') => v * (UNIT[unit] ?? 1);
export const fromMetres = (m, unit = 'm') => m / (UNIT[unit] ?? 1);
export const fToC = (f) => ((f - 32) * 5) / 9;
export const cToF = (c) => (c * 9) / 5 + 32;
