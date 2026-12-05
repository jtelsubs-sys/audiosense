// AudioSense — loudness (ITU-R BS.1770-style) and true-peak estimation.
// K-weighting: the two-stage BS.1770 filter (high shelf + RLB high-pass) computed for any sample rate.

// Coefficients derived from the BS.1770 analog prototypes (same method as libebur128), valid at any sample rate.
export function biquadHighShelf(fs) {
  const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  return { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
}
export function biquadHighPass(fs) {
  const f0 = 38.13547087602444, Q = 0.5003270373238773, K = Math.tan((Math.PI * f0) / fs);
  const d = 1 + K / Q + K * K;
  return { b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / d, (1 - K / Q + K * K) / d] };
}

export function filter(x, { b, a }, out = new Float32Array(x.length)) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i];
    const y0 = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0; out[i] = y0;
  }
  return out;
}

export function kWeight(x, fs) { return filter(filter(x, biquadHighShelf(fs)), biquadHighPass(fs)); }

/** Integrated loudness (LUFS) with absolute (−70) and relative (−10 LU) gating, plus momentary/short-term maxima.
 *  channels: array of Float32Array (L, R — surround weighting not applied). */
export function integratedLoudness(channels, fs) {
  const kw = channels.map((c) => kWeight(c, fs));
  const n = kw[0].length, block = Math.round(0.4 * fs), step = Math.round(0.1 * fs);
  const z = [];
  for (let s = 0; s + block <= n; s += step) {
    let sum = 0;
    for (const c of kw) { let e = 0; for (let i = s; i < s + block; i++) e += c[i] * c[i]; sum += e / block; }
    z.push(sum);
  }
  const L = (p) => -0.691 + 10 * Math.log10(p || 1e-20);
  if (!z.length) return { integrated: null, momentaryMax: null, shortTermMax: null };
  const abs = z.filter((p) => L(p) > -70);
  if (!abs.length) return { integrated: null, momentaryMax: L(Math.max(...z)), shortTermMax: null };
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((p) => L(p) > rel);
  // short-term (3 s) max from momentary blocks
  let st = null;
  const per = Math.round(3 / 0.1) - 3;
  for (let i = 0; i + per <= z.length; i++) { let s = 0; for (let j = i; j < i + per; j++) s += z[j]; const v = L(s / per); if (st == null || v > st) st = v; }
  return { integrated: L(gated.reduce((a, b) => a + b, 0) / gated.length), momentaryMax: L(Math.max(...z)), shortTermMax: st };
}

/** Sample peak and 4× oversampled true-peak estimate (dBFS / dBTP). */
export function peaks(channels) {
  const taps = 12, os = 4;
  // windowed-sinc polyphase interpolator
  const h = [];
  for (let p = 1; p < os; p++) {
    const ph = [];
    for (let k = -taps; k < taps; k++) {
      const x = k + p / os, w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (taps + 1));
      ph.push((x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w);
    }
    h.push(ph);
  }
  let sp = 0, tp = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > sp) sp = a; }
    for (let i = taps; i < c.length - taps; i++) {
      const a0 = Math.abs(c[i]);
      if (a0 > tp) tp = a0;
      if (a0 < sp * 0.5) continue; // inter-sample overs only matter near the peaks
      for (const ph of h) {
        let s = 0;
        for (let k = 0; k < ph.length; k++) s += c[i - taps + k + 1] * ph[k];
        const a = Math.abs(s); if (a > tp) tp = a;
      }
    }
  }
  const db = (v) => (v > 0 ? 20 * Math.log10(v) : -200);
  return { samplePeakDb: db(sp), truePeakDb: db(Math.max(tp, sp)) };
}

/** Stereo balance (dB, + = right louder) and correlation (−1…+1). */
export function stereoStats(L, R, from = 0, to = L.length) {
  let l2 = 0, r2 = 0, lr = 0;
  for (let i = from; i < to; i++) { l2 += L[i] * L[i]; r2 += R[i] * R[i]; lr += L[i] * R[i]; }
  return { balanceDb: 10 * Math.log10((r2 + 1e-20) / (l2 + 1e-20)), correlation: lr / Math.sqrt((l2 * r2) || 1e-40), silent: l2 + r2 < 1e-12 };
}
