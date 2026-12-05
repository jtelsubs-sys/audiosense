// AudioSense DSP — radix-2 FFT and windowed magnitude spectrum.
// Pure module (no DOM): used by the live engine, the file analyzer worker and the Node test suite.

export class FFT {
  constructor(n) {
    if (!n || (n & (n - 1))) throw new Error('FFT size must be a power of two');
    this.n = n;
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
    }
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
  }

  transform(re, im) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * step], s = this.sin[k * step];
          const a = start + k, b = a + half;
          const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

/** Blackman window — the same window the browser's AnalyserNode uses, so live and file analysis agree. */
export function blackman(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
  return w;
}

/** Magnitude spectrum in dB (20·log10(|X|/N)), matching AnalyserNode.getFloatFrequencyData scaling. */
export function spectrumDb(fft, frame, win, out) {
  const n = fft.n, re = fft.re, im = fft.im;
  for (let i = 0; i < n; i++) { re[i] = frame[i] * win[i]; im[i] = 0; }
  fft.transform(re, im);
  const half = n / 2;
  out = out || new Float32Array(half);
  for (let k = 0; k < half; k++) {
    const m = Math.hypot(re[k], im[k]) / n;
    out[k] = m > 1e-12 ? 20 * Math.log10(m) : -240;
  }
  return out;
}

/** Parabolic interpolation of a spectral peak (dB values). Returns fractional bin offset and peak dB. */
export function parabolicPeak(spec, k) {
  const a = spec[k - 1], b = spec[k], c = spec[k + 1];
  const denom = a - 2 * b + c;
  if (!isFinite(denom) || denom === 0) return { offset: 0, db: b };
  const p = 0.5 * (a - c) / denom;
  return { offset: Math.max(-0.5, Math.min(0.5, p)), db: b - 0.25 * (a - c) * p };
}
