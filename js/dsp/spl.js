// AudioSense — sound level metering and microphone calibration (pure; no DOM).
//
// Levels are computed from FFT power spectra (Hann window, Parseval-normalised) so frequency weightings
// (A, C, Z — IEC 61672 formulas) and a microphone calibration file can be applied per frequency bin.
// Time weighting: Fast (125 ms) and Slow (1 s) exponential averaging of the weighted mean square.
//
// AudioSense is NOT a certified sound level meter. Levels are dB SPL only after the operator calibrated this
// exact microphone + input + gain; otherwise they are reported as dBFS (relative to digital full scale).

import { FFT } from './fft.js';

export const aWeightDb = (f) => {
  if (f <= 0) return -200;
  const f2 = f * f;
  const ra = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return 20 * Math.log10(ra) + 2.0;
};
export const cWeightDb = (f) => {
  if (f <= 0) return -200;
  const f2 = f * f;
  const rc = (12194 ** 2 * f2) / ((f2 + 20.6 ** 2) * (f2 + 12194 ** 2));
  return 20 * Math.log10(rc) + 0.06;
};
export const weightDb = (w, f) => (w === 'A' ? aWeightDb(f) : w === 'C' ? cWeightDb(f) : 0);
export const WEIGHTINGS = ['A', 'C', 'Z'];
const TAU = { fast: 0.125, slow: 1 };
const db10 = (p) => (p > 1e-30 ? 10 * Math.log10(p) : -300);

/** Level change from applying weighting `w` to a set of band powers (linear) at the given centre frequencies. */
export function weightedOffsetDb(centers, powers, w) {
  let s = 0, sw = 0;
  centers.forEach((f, i) => { const p = powers[i]; if (p > 0) { s += p; sw += p * 10 ** (weightDb(w, f) / 10); } });
  return s > 0 ? db10(sw / s) : null;
}

export class SplMeter {
  /** correction: optional function f → dB to ADD (inverse microphone response from a calibration file). */
  constructor({ sr, n = 4096, offsetDb = null, correction = null } = {}) {
    this.sr = sr; this.n = n; this.offsetDb = offsetDb;
    this.fft = new FFT(n);
    this.win = new Float64Array(n); let sw = 0;
    for (let i = 0; i < n; i++) { this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); sw += this.win[i] ** 2; }
    this.norm = 1 / (n * sw);
    this.ring = new Float32Array(n); this.re = new Float64Array(n); this.im = new Float64Array(n);
    this.setCorrection(correction);
    this.reset();
  }

  setCorrection(correction) {
    const half = this.n / 2, df = this.sr / this.n;
    this.wt = {};
    for (const w of WEIGHTINGS) {
      const a = new Float64Array(half);
      for (let k = 1; k < half; k++) {
        const f = k * df;
        a[k] = f < 10 || f > 22000 ? 0 : 10 ** ((weightDb(w, f) + (correction ? correction(f) : 0)) / 10);
      }
      this.wt[w] = a;
    }
    this.correction = correction;
  }

  reset() {
    this.L = {};
    for (const w of WEIGHTINGS) this.L[w] = { fast: 0, slow: 0, sum: 0, max: 0 };
    this.time = 0; this.peak = 0; this.filled = 0;
    this.spec = new Float64Array(this.n / 2);
  }

  push(x) {
    const n = this.n, r = this.ring, len = x.length;
    if (len >= n) r.set(x.subarray(len - n)); else { r.copyWithin(0, len); r.set(x, n - len); }
    this.filled = Math.min(n, this.filled + len);
    for (let i = 0; i < len; i++) { const a = Math.abs(x[i]); if (a > this.peak) this.peak = a; }
    if (this.filled < n) return;
    const { re, im, win } = this;
    for (let i = 0; i < n; i++) { re[i] = r[i] * win[i]; im[i] = 0; }
    this.fft.transform(re, im);
    const half = n / 2;
    for (let k = 1; k < half; k++) this.spec[k] = 2 * (re[k] * re[k] + im[k] * im[k]) * this.norm; // mean-square per bin
    const dt = len / this.sr;
    this.time += dt;
    for (const w of WEIGHTINGS) {
      const wt = this.wt[w]; let ms = 0;
      for (let k = 1; k < half; k++) ms += this.spec[k] * wt[k];
      const L = this.L[w];
      const af = 1 - Math.exp(-dt / TAU.fast), as = 1 - Math.exp(-dt / TAU.slow);
      if (!L.started) { L.fast = ms; L.slow = ms; L.started = true; } else { L.fast += af * (ms - L.fast); L.slow += as * (ms - L.slow); }
      L.sum += ms * dt;
      if (L.fast > L.max) L.max = L.fast;
    }
  }

  /** Mean-square level (dB re full-scale mean square) of the band [lo, hi] in the latest spectrum, plus the peak bin. */
  band(lo, hi) {
    const df = this.sr / this.n; let s = 0, best = 0, bk = 0, tot = 0;
    for (let k = 1; k < this.n / 2; k++) {
      const v = this.spec[k]; tot += v;
      const f = k * df;
      if (f >= lo && f <= hi) s += v;
      if (v > best) { best = v; bk = k; }
    }
    return { bandDb: db10(s), totalDb: db10(tot), peakHz: bk * df };
  }

  /** Readings in dB. `calibrated` levels (dB SPL) are only produced with an offset; otherwise dBFS. */
  read() {
    const off = this.offsetDb, out = { calibrated: off != null, unit: off != null ? 'dB SPL' : 'dBFS', time: this.time };
    const lv = (ms) => (ms > 0 ? db10(ms) + (off ?? 0) : null);
    for (const w of WEIGHTINGS) {
      const L = this.L[w];
      out[w] = { fast: lv(L.fast), slow: lv(L.slow), leq: this.time > 0 ? lv(L.sum / this.time) : null, max: lv(L.max) };
    }
    // peak: instantaneous sample peak (unweighted). A sine's peak is 3 dB above its RMS level, as on any SLM.
    out.peak = this.peak > 0 ? 20 * Math.log10(this.peak) + (off ?? 0) : null;
    return out;
  }
}

// ------------------------------------------------------------------------------------- calibration
/**
 * Evaluate a calibrator measurement. samples: [{ bandDb, totalDb, peakHz }] collected over a few seconds,
 * where bandDb is the 1/3-octave band level around the calibrator frequency.
 * Returns { ok, offsetDb, measuredDb, problems[] } — offset such that dB SPL = dBFS(mean square) + offset.
 */
export function evaluateCalibrator(samples, { refDb = 94, freq = 1000 } = {}) {
  const problems = [];
  if (samples.length < 10) return { ok: false, problems: ['Not enough data — measure for at least 3 seconds.'] };
  const b = samples.map((s) => s.bandDb), t = samples.map((s) => s.totalDb);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const mb = 10 * Math.log10(mean(b.map((v) => 10 ** (v / 10)))), mt = 10 * Math.log10(mean(t.map((v) => 10 ** (v / 10))));
  const sd = Math.sqrt(mean(b.map((v) => (v - mean(b)) ** 2)));
  const peaks = samples.map((s) => s.peakHz).sort((x, y) => x - y), pk = peaks[Math.floor(peaks.length / 2)];
  if (Math.abs(pk - freq) > freq * 0.05) problems.push(`The strongest frequency is ${pk.toFixed(0)} Hz, not ${freq} Hz — is the calibrator on the microphone and switched on?`);
  if (mb - mt < -1) problems.push(`The calibrator tone is only ${(mb - mt).toFixed(1)} dB relative to the total level — background noise is too high or the tone is not reaching the microphone.`);
  if (sd > 0.3) problems.push(`The level is not stable (±${sd.toFixed(2)} dB) — hold the calibrator steady and keep it fully seated.`);
  if (mb < -80) problems.push('The level is very low — check that the microphone input is connected and phantom power is on if required.');
  if (samples.some((s) => s.clip)) problems.push('The input clipped — reduce the input gain and measure again.');
  const ok = !problems.length;
  return { ok, offsetDb: ok ? refDb - mb : null, measuredDb: mb, stabilityDb: sd, peakHz: pk, problems };
}

/** Offset from a reference sound level meter reading taken at the same position (same weighting). */
export function referenceMeterOffset(readingDb, measuredDbfs) {
  if (!Number.isFinite(readingDb) || !Number.isFinite(measuredDbfs)) return null;
  return readingDb - measuredDbfs;
}

/**
 * Parse a microphone calibration file (plain text "frequency  dB [phase]" lines; comments starting with * or ").
 * Recognises a "Sens Factor" header (shown to the user only — it is not applied automatically).
 */
export function parseCalFile(text) {
  const lines = String(text).split(/\r?\n/);
  const points = [];
  let sens = null, serial = null;
  for (const raw of lines) {
    const line = raw.trim();
    const sm = line.match(/sens(?:itivity)?\s*factor\s*=\s*(-?\d+(?:\.\d+)?)\s*dB/i); if (sm) sens = Number(sm[1]);
    const se = line.match(/SERNO:\s*([\w-]+)/i); if (se) serial = se[1];
    if (!line || /^[*"#;]/.test(line)) continue;
    const m = line.match(/^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)[\s,;]+(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i);
    if (!m) continue;
    const f = Number(m[1]), d = Number(m[2]);
    if (f > 0 && f < 100000 && Math.abs(d) <= 40) points.push([f, d]);
  }
  points.sort((a, b) => a[0] - b[0]);
  if (points.length < 5) throw new Error('This does not look like a calibration file: fewer than 5 "frequency dB" lines were found.');
  return { points, sens, serial, fMin: points[0][0], fMax: points[points.length - 1][0] };
}

/** Interpolated microphone deviation (dB) at f, log-frequency linear; held constant outside the file's range. */
export function calDeviation(points, f) {
  if (!points?.length) return 0;
  if (f <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (f >= last[0]) return last[1];
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (points[m][0] <= f) lo = m; else hi = m; }
  const [f0, d0] = points[lo], [f1, d1] = points[hi];
  return d0 + ((d1 - d0) * Math.log(f / f0)) / Math.log(f1 / f0);
}

/** Correction function (dB to add) that removes the microphone's deviation, normalised to 0 dB at 1 kHz. */
export function calCorrection(points) {
  const ref = calDeviation(points, 1000);
  return (f) => -(calDeviation(points, f) - ref);
}
