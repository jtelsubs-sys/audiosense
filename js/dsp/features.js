// AudioSense DSP — measured audio features shared by live and file analysis.
// Everything here is deterministic signal measurement; interpretation lives in analyzer.js.

export const ISO_THIRDS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
export const GEQ_31 = ISO_THIRDS.slice(0, ISO_THIRDS.length); // 31-band graphic EQ uses ISO 1/3-octave centres (20 Hz–20 kHz)
GEQ_31.unshift(20);
export const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/** Analysis regions used for sound-characteristic descriptions. Ranges are diagnostic starting points. */
export const BANDS = [
  { key: 'sub', lo: 20, hi: 56, label: 'Sub-bass' },
  { key: 'bass', lo: 56, hi: 140, label: 'Bass' },
  { key: 'warmth', lo: 140, hi: 224, label: 'Upper bass' },
  { key: 'mud', lo: 224, hi: 450, label: 'Low-mids' },
  { key: 'box', lo: 450, hi: 900, label: 'Mids' },
  { key: 'honk', lo: 900, hi: 1800, label: 'Upper mids' },
  { key: 'presence', lo: 1800, hi: 3550, label: 'Presence' },
  { key: 'harsh', lo: 3550, hi: 5600, label: 'Upper presence' },
  { key: 'sib', lo: 5600, hi: 11200, label: 'Sibilance / brilliance' },
  { key: 'air', lo: 11200, hi: 18000, label: 'Air' },
];

/** Reference long-term spectral shapes (dB per 1/3-octave, relative). These are not "ideal" curves —
 *  they describe what typical well-balanced material of each kind measures like, so deviations are
 *  judged against the right expectation instead of a flat line.
 *  speech: after Byrne et al. (1994) long-term average speech spectrum; music: typical broadband mix
 *  tilt; cinema: music-like with extended low end. */
export const TARGETS = {
  speech: [[50, -26], [63, -20], [80, -14], [100, -10], [125, -6], [160, -2], [200, 0], [250, 0], [315, 0], [400, -1], [500, -2],
    [630, -3.5], [800, -5], [1000, -7], [1250, -8], [1600, -9], [2000, -10], [2500, -11], [3150, -12], [4000, -13.5], [5000, -15],
    [6300, -16.5], [8000, -18], [10000, -20], [12500, -23], [16000, -28]],
  music: [[25, -3], [31.5, -1.5], [40, 0], [63, 0], [100, 0], [160, -0.8], [250, -1.6], [400, -2.6], [630, -3.6], [1000, -4.6],
    [1600, -5.6], [2500, -6.6], [4000, -8], [6300, -9.8], [10000, -12.5], [12500, -14.5], [16000, -18]],
  cinema: [[25, 0], [40, 1], [63, 1], [100, 0.5], [160, -0.5], [250, -1.5], [400, -2.5], [630, -3.5], [1000, -4.5],
    [1600, -5.5], [2500, -6.5], [4000, -8], [6300, -10], [10000, -13], [16000, -19]],
};

export function targetAt(table, f) {
  if (f <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (f <= table[i][0]) {
      const [f0, d0] = table[i - 1], [f1, d1] = table[i];
      const x = Math.log(f / f0) / Math.log(f1 / f0);
      return d0 + (d1 - d0) * x;
    }
  }
  return table[table.length - 1][1];
}

export const toDb = (p) => (p > 1e-20 ? 10 * Math.log10(p) : -200);
export const ampDb = (a) => (a > 1e-10 ? 20 * Math.log10(a) : -200);
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function percentile(arr, p) {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  const i = clamp((s.length - 1) * p, 0, s.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
export const median = (a) => percentile(a, 0.5);
export function mean(a) { let s = 0; for (const x of a) s += x; return a.length ? s / a.length : NaN; }
export function std(a) { const m = mean(a); let s = 0; for (const x of a) s += (x - m) ** 2; return a.length > 1 ? Math.sqrt(s / (a.length - 1)) : 0; }

/** Per-1/3-octave power density (linear, per octave) from a dB magnitude spectrum. Bands above
 *  the usable bandwidth return null. */
export function thirdOctavePowers(specDb, sampleRate, fftSize, centers = ISO_THIRDS) {
  const out = new Array(centers.length).fill(null);
  const binHz = sampleRate / fftSize, nyq = sampleRate / 2;
  const g = Math.pow(2, 1 / 6);
  for (let i = 0; i < centers.length; i++) {
    const lo = centers[i] / g, hi = centers[i] * g;
    if (hi > nyq * 0.96) continue;
    let k0 = Math.ceil(lo / binHz), k1 = Math.floor(hi / binHz);
    if (k0 < 1) k0 = 1;
    if (k1 < k0) k1 = k0 = Math.max(1, Math.round(centers[i] / binHz)); // narrower than one bin: nearest bin
    let p = 0;
    for (let k = k0; k <= k1; k++) { const d = specDb[k]; if (d > -200) p += Math.pow(10, d / 10); }
    // Scale bins that were "borrowed" for very narrow low bands to their true bandwidth share.
    const covered = (k1 - k0 + 1) * binHz, width = hi - lo;
    if (covered > width * 1.5) p *= width / covered;
    out[i] = p / (1 / 3);
  }
  return out;
}

/** Combine 1/3-octave densities into analysis-region densities (power average). */
export function regionLevels(thirds, centers = ISO_THIRDS, bands = BANDS) {
  const res = {};
  for (const b of bands) {
    let p = 0, n = 0;
    for (let i = 0; i < centers.length; i++) {
      if (centers[i] >= b.lo && centers[i] < b.hi && thirds[i] != null) { p += thirds[i]; n++; }
    }
    res[b.key] = n ? toDb(p / n) : null;
  }
  return res;
}

/** Time-domain statistics of a block of samples. */
export function blockStats(x, from = 0, to = x.length) {
  let s = 0, peak = 0, clipped = 0;
  for (let i = from; i < to; i++) {
    const v = x[i], a = v < 0 ? -v : v;
    s += v * v;
    if (a > peak) peak = a;
    if (a >= 0.9995) clipped++;
  }
  const n = Math.max(1, to - from);
  return { rmsDb: ampDb(Math.sqrt(s / n)), peakDb: ampDb(peak), clipped, n };
}

/** Spectral flatness (Wiener entropy, 0 = tonal, 1 = white noise) between two frequencies. */
export function spectralFlatness(specDb, sampleRate, fftSize, lo = 200, hi = 8000) {
  const binHz = sampleRate / fftSize;
  const k0 = Math.max(1, Math.floor(lo / binHz)), k1 = Math.min(specDb.length - 1, Math.floor(hi / binHz));
  let logSum = 0, sum = 0, n = 0;
  for (let k = k0; k <= k1; k++) {
    const p = Math.pow(10, Math.max(specDb[k], -200) / 10) + 1e-20;
    logSum += Math.log(p); sum += p; n++;
  }
  return n ? Math.exp(logSum / n) / (sum / n) : 0;
}

export function nearestBand(f, list = GEQ_31) {
  let best = list[0];
  for (const c of list) if (Math.abs(Math.log(f / c)) < Math.abs(Math.log(f / best))) best = c;
  return best;
}

export function hzLabel(f, digits) {
  if (f == null || !isFinite(f)) return '—';
  if (f >= 1000) {
    const k = f / 1000;
    const d = digits ?? (k >= 10 ? 1 : 2);
    return `${(+k.toFixed(d)).toString()} kHz`;
  }
  return `${Math.round(f)} Hz`;
}

export function hzExact(f) {
  return `${Math.round(f).toLocaleString('en-US')} Hz`;
}

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export function noteName(f) {
  const m = Math.round(12 * Math.log2(f / 440) + 69);
  return NOTES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
}
