// AudioSense — live acoustic feedback detector.
//
// A spectral peak is only *suspected* feedback when several measurable properties agree:
//   • narrowband: −6 dB width of a few FFT bins (a pure, sinusoid-like tone)
//   • prominent: far above the median of neighbouring frequencies (not just "the loudest frequency")
//   • persistent: the same frequency is present frame after frame
//   • stable: almost no frequency drift (singing vibrato and instrument pitch bends drift)
//   • not harmonic: musical notes and hum come with harmonic partials; feedback is usually a lone tone
//   • growing: feedback typically rises in level as the loop gain exceeds unity (bonus, not required)
// Mains hum (50/60 Hz and harmonics) is tracked separately and reported as hum, not feedback.
// From one ambient input it is impossible to know which microphone channel is ringing — callers must not claim that.

import { parabolicPeak } from './fft.js';
import { clamp, nearestBand, mean, std } from './features.js';

const SENS = {
  low: { minProm: 20, persist: 0.9, report: 0.65 },
  medium: { minProm: 16, persist: 0.55, report: 0.55 },
  high: { minProm: 13, persist: 0.35, report: 0.45 },
};

export class FeedbackDetector {
  constructor(opts = {}) {
    this.setSensitivity(opts.sensitivity || 'medium');
    this.minFreq = opts.minFreq || 60;
    this.maxFreq = opts.maxFreq || 16000;
    this.reset();
  }

  setSensitivity(s) { this.sens = SENS[s] || SENS.medium; this.sensitivity = s; }

  reset() {
    this.tracks = [];
    this.nextId = 1;
    this.history = new Map(); // nearest GEQ band -> {band, count, freqs[], lastT, firstT}
    this.humTracks = new Map(); // 50 | 60 -> {since, lastT, harmonics:Set}
    this.lastT = 0;
  }

  /** Analyse one spectrum frame. Returns { active, events, hum, peaks }. */
  process(specDb, sampleRate, fftSize, t) {
    this.lastT = t;
    const binHz = sampleRate / fftSize;
    const k0 = Math.max(3, Math.floor(this.minFreq / binHz));
    const k1 = Math.min(specDb.length - 4, Math.floor(Math.min(this.maxFreq, sampleRate * 0.45) / binHz));

    let frameMax = -300;
    const maxima = [];
    for (let k = k0; k <= k1; k++) {
      const v = specDb[k];
      if (v > frameMax) frameMax = v;
      if (v > specDb[k - 1] && v >= specDb[k + 1] && v > -110) maxima.push(k);
    }
    maxima.sort((a, b) => specDb[b] - specDb[a]);
    const top = maxima.slice(0, 24);

    // Characterise each candidate peak.
    const peaks = [];
    for (const k of top) {
      const v = specDb[k];
      if (v < frameMax - 35) continue;
      const prom = v - this.localMedian(specDb, k, binHz);
      if (prom < this.sens.minProm - 4) continue;
      const width = this.width6dB(specDb, k);
      const { offset, db } = parabolicPeak(specDb, k);
      const freq = (k + offset) * binHz;
      peaks.push({ k, freq, db, prom, width });
    }
    // Harmonic relationships between prominent peaks (and against the raw spectrum).
    for (const p of peaks) {
      p.harmonic = this.hasHarmonics(specDb, p.freq, binHz, peaks);
      p.humLike = humBase(p.freq, binHz);
    }

    // Update tracks.
    const tolBins = 2.2;
    const seen = new Set();
    for (const p of peaks) {
      if (p.prom < this.sens.minProm || p.width > 5.5) continue;
      let tr = this.tracks.find((x) => !seen.has(x) && Math.abs(x.freq - p.freq) <= Math.max(tolBins * binHz, x.freq * 0.006));
      if (!tr) {
        tr = { id: this.nextId++, first: t, freqs: [], dbs: [], ts: [], harm: 0, frames: 0, reported: false, status: 'candidate', maxConf: 0 };
        this.tracks.push(tr);
      }
      seen.add(tr);
      tr.last = t;
      tr.freq = p.freq;
      tr.db = p.db;
      tr.prom = p.prom;
      tr.relDb = p.db - frameMax;
      tr.frames++;
      if (p.harmonic) tr.harm++;
      tr.humLike = p.humLike;
      tr.freqs.push(p.freq); tr.dbs.push(p.db); tr.ts.push(t);
      if (tr.freqs.length > 60) { tr.freqs.shift(); tr.dbs.shift(); tr.ts.shift(); }
    }

    const events = [];
    const keep = [];
    for (const tr of this.tracks) {
      const gone = t - tr.last;
      if (tr.reported) {
        if (gone >= 0.8) {
          events.push({ type: 'end', track: this.view(tr, t) });
          continue;
        }
      } else if (gone > 0.25) continue; // unreported candidate lost — forget it
      if (gone < 0.15) this.score(tr, t);
      if (!tr.reported && tr.confidence >= this.sens.report && t - tr.first >= this.sens.persist && !this.isHum(tr)) {
        tr.reported = true;
        tr.status = 'suspected';
        this.remember(tr, t);
        events.push({ type: 'start', track: this.view(tr, t) });
      } else if (tr.reported && tr.status === 'suspected' && tr.confidence >= 0.8) {
        tr.status = 'likely';
        events.push({ type: 'upgrade', track: this.view(tr, t) });
      }
      keep.push(tr);
    }
    this.tracks = keep;

    const hum = this.updateHum(peaks, t);
    return {
      active: this.tracks.filter((x) => x.reported).map((x) => this.view(x, t)),
      candidates: this.tracks.filter((x) => !x.reported && x.frames > 2).map((x) => this.view(x, t)),
      events, hum, peaks,
    };
  }

  score(tr, t) {
    const sens = this.sens;
    const dur = t - tr.first;
    const promScore = clamp((tr.prom - sens.minProm) / 14 + 0.45, 0, 1);
    const durScore = clamp(dur / (sens.persist * 1.6), 0, 1);
    const f = tr.freqs.slice(-20);
    const drift = f.length > 3 ? std(f) / mean(f) : 0;
    const stability = drift < 0.002 ? 1 : drift < 0.005 ? 0.75 : drift < 0.01 ? 0.45 : 0.2;
    const harmFrac = tr.harm / tr.frames;
    const harmonicPenalty = harmFrac > 0.5 ? 0.35 : harmFrac > 0.25 ? 0.7 : 1;
    // level growth over the last second (dB/s)
    let growth = 0;
    const n = tr.ts.length;
    if (n >= 4) {
      const ts = [], ds = [];
      for (let i = 0; i < n; i++) if (t - tr.ts[i] <= 1) { ts.push(tr.ts[i]); ds.push(tr.dbs[i]); }
      if (ts.length >= 4) {
        const mt = mean(ts), md = mean(ds);
        let num = 0, den = 0;
        for (let i = 0; i < ts.length; i++) { num += (ts[i] - mt) * (ds[i] - md); den += (ts[i] - mt) ** 2; }
        growth = den > 0 ? num / den : 0;
      }
    }
    const growthBonus = growth > 6 ? 0.15 : growth > 2 ? 0.07 : 0;
    const longStable = dur > 2 && stability === 1 && harmFrac < 0.2 ? 0.1 : 0;
    const dominance = tr.relDb > -6 ? 0.08 : 0;
    tr.growth = growth;
    tr.drift = drift;
    tr.harmFrac = harmFrac;
    tr.confidence = clamp((0.3 + 0.42 * promScore + growthBonus + longStable + dominance) * durScore * stability * harmonicPenalty, 0, 0.97);
    tr.maxConf = Math.max(tr.maxConf, tr.confidence);
  }

  view(tr, t) {
    const dur = (tr.last ?? t) - tr.first;
    const severity = tr.growth > 6 || tr.relDb > -3 || dur > 3 ? 'critical' : 'high';
    return {
      id: tr.id, freq: tr.freq, band: nearestBand(tr.freq), db: tr.db, relDb: tr.relDb, prominence: tr.prom,
      confidence: tr.confidence ?? 0, duration: dur, growth: tr.growth ?? 0, drift: tr.drift ?? 0, harmonicFraction: tr.harmFrac ?? 0,
      status: tr.status, severity, recurring: (this.history.get(nearestBand(tr.freq))?.count || 0) > 1,
      previous: this.history.get(nearestBand(tr.freq))?.count || 0,
    };
  }

  remember(tr, t) {
    const band = nearestBand(tr.freq);
    const h = this.history.get(band) || { band, count: 0, freqs: [], firstT: t };
    h.count++; h.freqs.push(tr.freq); h.lastT = t;
    this.history.set(band, h);
  }

  historyList() {
    return [...this.history.values()].map((h) => ({ ...h, freq: mean(h.freqs) })).sort((a, b) => b.count - a.count || b.lastT - a.lastT);
  }

  localMedian(spec, k, binHz) {
    const f = k * binHz;
    const span = Math.max(8, Math.round((f * 0.26) / binHz)); // ≈ ±1/6 octave
    const guard = Math.max(4, Math.round((f * 0.02) / binHz));
    const vals = [];
    const step = Math.max(1, Math.floor((2 * span) / 90));
    for (let j = k - span; j <= k + span; j += step) {
      if (j < 1 || j >= spec.length || Math.abs(j - k) <= guard) continue;
      vals.push(spec[j]);
    }
    vals.sort((a, b) => a - b);
    return vals.length ? vals[vals.length >> 1] : spec[k];
  }

  width6dB(spec, k) {
    const lim = spec[k] - 6;
    let l = k, r = k;
    while (l > k - 12 && spec[l - 1] > lim) l--;
    while (r < k + 12 && spec[r + 1] > lim) r++;
    return r - l + 1;
  }

  hasHarmonics(spec, f, binHz, peaks) {
    // Does a prominent partial exist at 2f or 3f, or is f itself an overtone of a prominent lower peak?
    const prominentAt = (hz) => {
      const k = Math.round(hz / binHz);
      if (k < 3 || k >= spec.length - 3) return false;
      let best = -300, bk = k;
      const w = Math.max(2, Math.round((hz * 0.012) / binHz));
      for (let j = k - w; j <= k + w; j++) if (spec[j] > best) { best = spec[j]; bk = j; }
      return best - this.localMedian(spec, bk, binHz) > 10;
    };
    if (prominentAt(2 * f) || prominentAt(3 * f)) return true;
    for (const p of peaks) {
      if (p.freq >= f * 0.9 || p.prom < 10) continue;
      const r = f / p.freq, n = Math.round(r);
      if (n >= 2 && n <= 8 && Math.abs(r - n) < 0.015 * n) return true;
    }
    return false;
  }

  isHum(tr) {
    // A tone on a 50/60 Hz multiple only counts as hum when other harmonics of that mains frequency are present too.
    if (!tr.humLike) return false;
    const h = this.humTracks.get(tr.humLike.base);
    return !!h && h.harmonics.size >= 2;
  }

  updateHum(peaks, t) {
    // Hum = steady tones on 50/60 Hz multiples present in most frames (random noise peaks only land there occasionally).
    this.humFrames = (this.humFrames || []).filter((x) => t - x < 2.5);
    this.humFrames.push(t);
    for (const p of peaks) {
      if (!p.humLike || p.prom < 8) continue;
      const h = this.humTracks.get(p.humLike.base) || { since: t, hits: new Map() };
      const arr = h.hits.get(p.humLike.n) || [];
      if (arr[arr.length - 1] !== t) arr.push(t);
      h.hits.set(p.humLike.n, arr);
      h.lastT = t;
      this.humTracks.set(p.humLike.base, h);
    }
    const frames = this.humFrames.length;
    let best = null;
    for (const [base, h] of this.humTracks) {
      if (t - h.lastT > 2) { this.humTracks.delete(base); continue; }
      h.harmonics = new Set();
      for (const [n, arr] of h.hits) {
        while (arr.length && t - arr[0] > 2.5) arr.shift();
        if (!arr.length) { h.hits.delete(n); continue; }
        if (frames >= 10 && arr.length / frames >= 0.7) h.harmonics.add(n);
      }
      const nh = h.harmonics.size, low = [...h.harmonics].some((n) => n <= 3), dur = t - h.since;
      if (nh >= 2 && low && dur >= 2) {
        const conf = clamp(0.4 + 0.12 * nh + 0.05 * Math.min(dur, 6), 0, 0.92);
        if (!best || conf > best.confidence) best = { base, harmonics: [...h.harmonics].sort((a, b) => a - b), confidence: conf, duration: dur };
      }
    }
    return best;
  }
}

function humBase(f, binHz) {
  for (const base of [50, 60]) {
    const n = Math.round(f / base);
    if (n >= 1 && n <= 10 && Math.abs(f - n * base) <= Math.max(1.2 * binHz, 1.5)) return { base, n };
  }
  return null;
}

/** Conservative corrective suggestion for a suspected feedback frequency. */
export function feedbackAdvice(track, mode = 'beginner') {
  const f = Math.round(track.freq);
  const immediate = 'Lower the affected microphone channel or monitor send.';
  const placement = 'Check that microphones are not pointed at speakers or monitors, and keep them behind the main speakers.';
  const eq = { freq: f, gain: -3, q: 10 };
  const pro = `Starting point: PEQ ${f.toLocaleString('en-US')} Hz, −3 dB, Q ≈ 10 (or the ${bandText(track.band)} GEQ fader −3 dB). Recheck at normal operating level; deepen only if it returns.`;
  return {
    immediate, placement, eq,
    text: mode === 'pro' ? pro : `If it keeps ringing, a small, narrow EQ cut near ${bandText(track.band)} can help. Then recheck at normal level.`,
    caveat: 'These are conservative starting suggestions, not guaranteed corrective settings. AudioSense cannot tell which microphone channel is ringing from one ambient input.',
  };
}

export function bandText(b) {
  return b >= 1000 ? `${+(b / 1000).toFixed(2)} kHz` : `${b} Hz`;
}
