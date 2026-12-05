// AudioSense — sound characteristic classification ("Smart Listening").
//
// Every description is derived from measured features of the incoming audio:
//   1/3-octave spectrum (averaged over active frames) compared with a profile-appropriate reference shape,
//   crest factor and level range, clipping counts, noise floor from pauses, decay slopes after offsets,
//   and spectral flatness. Thresholds are rule-based and documented in docs/ANALYSIS.md.
// Scores are estimated AudioSense assessments, rounded to 5 points — not standardized measurements.

import {
  ISO_THIRDS, BANDS, TARGETS, targetAt, thirdOctavePowers, regionLevels, blockStats, spectralFlatness,
  toDb, clamp, percentile, median, mean, std, hzLabel,
} from './features.js';
import { getProfile } from './profiles.js';

const SENS_DB = { low: 2, medium: 0, high: -1.5 };
export const ENV_HOP = 512;
const CORE = ['warmth', 'mud', 'box', 'honk', 'presence', 'harsh'];
const SII = [[250, 0.0617], [500, 0.1671], [1000, 0.2373], [2000, 0.2648], [4000, 0.2142], [8000, 0.0549]];

export class SoundAnalyzer {
  constructor(opts = {}) {
    this.customProfiles = opts.customProfiles || [];
    this.setProfile(opts.profile || 'general');
    this.sensitivity = opts.sensitivity || 'medium';
    this.calibrationDb = opts.calibrationDb ?? null; // dB SPL = dBFS + calibrationDb (only with a calibrated mic)
    this.reset();
  }

  setProfile(id) { this.profile = getProfile(id, this.customProfiles); }

  reset() {
    this.env = [];       // {t, db}  ~10 ms RMS envelope
    this.frames = [];    // spectral frames
    this.clipLog = [];   // {t, clipped, n}
    this.lastT = 0;
    this.carry = null;   // leftover samples < ENV_HOP
    this.recentFb = [];
    this.stereo = [];    // {t, l2, r2, lr} per analysis frame (two live channels only)
  }

  /** Stereo energy sums since the previous frame: Σl², Σr², Σl·r. */
  pushStereo(t, l2, r2, lr) {
    this.stereo.push({ t, l2, r2, lr });
    trim(this.stereo, t - 10);
  }

  /** New, contiguous samples (mono). `t` = time (s) of the last sample. */
  pushSamples(t, x, sampleRate) {
    this.sampleRate = sampleRate;
    let data = x;
    if (this.carry && this.carry.length) {
      data = new Float32Array(this.carry.length + x.length);
      data.set(this.carry); data.set(x, this.carry.length);
    }
    const n = data.length, full = n - (n % ENV_HOP);
    let clipped = 0;
    for (let i = 0; i < full; i += ENV_HOP) {
      const st = blockStats(data, i, i + ENV_HOP);
      clipped += st.clipped;
      this.env.push({ t: t - (n - i - ENV_HOP) / sampleRate, db: st.rmsDb });
    }
    this.carry = data.slice(full);
    this.clipLog.push({ t, clipped, n: full });
    this.lastT = t;
    trim(this.env, t - 30);
    trim(this.clipLog, t - 6);
  }

  /** One analysis frame: dB magnitude spectrum + the time-domain window it came from. */
  pushSpectrum(t, specDb, sampleRate, fftSize, windowSamples) {
    const st = blockStats(windowSamples);
    this.frames.push({
      t, rmsDb: st.rmsDb, peakDb: st.peakDb, crest: st.peakDb - st.rmsDb,
      thirds: thirdOctavePowers(specDb, sampleRate, fftSize),
      flat: spectralFlatness(specDb, sampleRate, fftSize),
    });
    const f = this.frames[this.frames.length - 1];
    let lo = 0, mid = 0;
    ISO_THIRDS.forEach((c, i) => { const v = f.thirds[i] || 0; if (c >= 25 && c <= 160) lo += v; else if (c >= 500 && c <= 4000) mid += v; });
    f.lowDb = toDb(lo || 1e-20); f.midDb = toDb(mid || 1e-20);
    this.sampleRate = sampleRate;
    this.lastT = Math.max(this.lastT, t);
    trim(this.frames, t - 20);
  }

  /** Produce the current assessment. ctx: { hum, feedbackActive, mode } */
  assess(ctx = {}) {
    const t = this.lastT, prof = this.profile, sdb = SENS_DB[this.sensitivity] ?? 0;
    const mode = ctx.mode || 'beginner';
    const envAll = this.env.filter((e) => e.t > t - 20);
    if (envAll.length < 60 || this.frames.length < 5) return { t, active: false, warming: true, profile: prof };
    const env = envAll.map((e) => e.db);
    const recent = envAll.filter((e) => e.t > t - 1.5).map((e) => e.db);
    const p95 = percentile(env, 0.95), rawFloor = percentile(env, 0.05);
    // pauses of pure digital silence (files, muted inputs): report the floor as ≤ −100 dBFS rather than a meaningless SNR
    const digitalSilence = rawFloor < -100, floor = Math.max(rawFloor, -100);
    const recentLevel = toDb(mean(recent.map((d) => 10 ** (d / 10))));
    const active = recentLevel > -66 && (percentile(recent, 0.9) > floor + 6 || recentLevel > -50);
    const hasPauses = p95 - floor >= 20;

    const clip = this.clipLog.reduce((a, c) => ({ c: a.c + c.clipped, n: a.n + c.n }), { c: 0, n: 0 });
    const clipPct = clip.n ? (100 * clip.c) / clip.n : 0;
    const recentFrames = this.frames.filter((f) => f.t > t - 1.5);
    const peakDb = recentFrames.length ? Math.max(...recentFrames.map((f) => f.peakDb)) : -200;

    const gate = Math.max(-66, hasPauses ? floor + 12 : -66);
    const act = this.frames.filter((f) => f.t > t - 6 && f.rmsDb > gate);
    const level = {
      rmsDb: recentLevel, peakDb, noiseFloorDb: hasPauses ? floor : null, snrDb: hasPauses ? p95 - floor : null, digitalSilence,
      clipPct, splDb: this.calibrationDb != null ? recentLevel + this.calibrationDb : null,
    };
    const base = { t, active, profile: prof, level, hasPauses };
    if (!active || act.length < 4) return { ...base, insufficient: true, summary: idleSummary(active) };

    // ---- spectrum vs reference
    const avg = averageThirds(act);
    const regionDb = regionLevels(avg);
    const tgt = TARGETS[prof.target];
    const raw = {};
    for (const b of BANDS) if (regionDb[b.key] != null) raw[b.key] = regionDb[b.key] - targetAt(tgt, Math.sqrt(b.lo * b.hi));
    const ref = median(CORE.filter((k) => raw[k] != null).map((k) => raw[k]));
    const dev = {};
    for (const k in raw) dev[k] = raw[k] - ref;
    const thirdDev = ISO_THIRDS.map((c, i) => (avg[i] ? toDb(avg[i]) - targetAt(tgt, c) - ref : null));
    const hint = (lo, hi) => {
      let best = null, bv = -1e9;
      ISO_THIRDS.forEach((c, i) => { if (c >= lo && c <= hi && thirdDev[i] != null && thirdDev[i] > bv) { bv = thirdDev[i]; best = c; } });
      return best;
    };
    const bandsOut = BANDS.map((b) => ({ ...b, levelDb: regionDb[b.key], dev: dev[b.key] ?? null }));
    const coreDevs = ['bass', ...CORE, 'sib'].filter((k) => dev[k] != null).map((k) => dev[k]);
    const devRms = Math.sqrt(mean(coreDevs.map((d) => d * d)));

    // ---- dynamics
    const crestMed = median(act.map((f) => f.crest));
    const actRms = act.map((f) => f.rmsDb);
    const lra = percentile(actRms, 0.95) - percentile(actRms, 0.1);
    const consistency = std(this.frames.filter((f) => f.t > t - 15 && f.rmsDb > gate).map((f) => f.rmsDb));

    // ---- sibilance bursts (per-frame high band vs mid band, relative to reference)
    const idx = (lo, hi) => ISO_THIRDS.map((c, i) => (c >= lo && c < hi ? i : -1)).filter((i) => i >= 0);
    const sibI = idx(5600, 11200), midI = idx(900, 3550);
    const tgtSibRel = mean(sibI.map((i) => targetAt(tgt, ISO_THIRDS[i]))) - mean(midI.map((i) => targetAt(tgt, ISO_THIRDS[i])));
    const sibRel = act.map((f) => {
      const s = sibI.map((i) => f.thirds[i]).filter((v) => v != null), m = midI.map((i) => f.thirds[i]).filter((v) => v != null);
      return s.length && m.length ? toDb(mean(s)) - toDb(mean(m)) - tgtSibRel : null;
    }).filter((v) => v != null);
    const sibP90 = sibRel.length ? percentile(sibRel, 0.9) : null;

    // ---- noise, decay, content
    const quiet = this.frames.filter((f) => f.t > t - 20 && f.rmsDb < floor + 4);
    const quietFlat = quiet.length >= 3 ? mean(quiet.map((f) => f.flat)) : null;
    const decay = this.decayEstimate(envAll, floor);
    const env10 = envAll.filter((e) => e.t > t - 10);
    const content = contentGuess(env10.map((e) => e.db), dev, env10.length ? env10[env10.length - 1].t - env10[0].t : 0);
    const voice = prof.voice || (prof.id === 'general' && content.type === 'speech' && content.confidence >= 0.6);
    const what = voice ? 'the voice' : 'the sound';

    // ---- descriptors
    const D = [];
    const off = new Set(prof.off);
    const reliability = act.length >= 30 ? 0.1 : act.length >= 12 ? 0.05 : 0;
    // A suspected feedback tone is reported by the feedback detector; don't describe the same tone again
    // as a tonal problem (e.g. "piercing") in the region that contains it.
    // keep masking for 8 s after a tone stops — the 6 s averaging window still contains it
    this.recentFb = (this.recentFb || []).filter((x) => x.until > t);
    for (const f of ctx.feedbackFreqs || []) this.recentFb.push({ f, until: t + 8 });
    const fbF = this.recentFb.map((x) => x.f);
    const REGION = { boomy: [56, 224], muddy: [224, 450], boxy: [450, 900], nasal: [900, 1800], honky: [900, 1800], harsh: [1800, 5600], piercing: [1800, 6300], sibilant: [5600, 11200] };
    const maskedByFeedback = (key) => REGION[key] && fbF.some((f) => f >= REGION[key][0] && f <= REGION[key][1]);
    const issue = (key, value, threshold, info) => {
      threshold += sdb + (prof.tol[key] || 0);
      if (off.has(key) || value == null || !isFinite(value) || value < threshold || maskedByFeedback(key)) return;
      const excess = value - threshold;
      D.push({
        key, kind: 'issue', severity: info.severity || 'warn', excess,
        degree: excess < 1.5 ? 'slight' : excess < 4 ? 'moderate' : 'strong',
        confidence: clamp(0.5 + excess * 0.06 + reliability, 0.35, info.maxConf || 0.9),
        ...info,
      });
    };
    const positive = (key, label, ok, evidence) => { if (ok && !off.has(key)) D.push({ key, label, kind: 'positive', evidence, confidence: 0.6 + reliability }); };
    const d = (k) => (dev[k] == null ? null : dev[k]);
    const fmt = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)} dB`;
    const vsRef = `vs. ${prof.target === 'speech' ? 'typical speech' : prof.target === 'cinema' ? 'typical film mix' : 'typical balanced music'} spectrum`;

    if (clipPct > 0.02) {
      issue('distorted', clipPct, 0.02, {
        label: 'Distorted', rank: 0, severity: 'critical', maxConf: 0.95,
        observation: `Digital clipping detected: ${clipPct < 0.1 ? clipPct.toFixed(2) : clipPct.toFixed(1)}% of samples are at full scale.`,
        consequence: 'with audible distortion likely',
        rec: 'Reduce the input gain (or the level feeding this input) until the clip indicator stays off.',
        recPro: 'Samples are hitting 0 dBFS at the capture input. Reduce preamp/trim or the upstream send; if the clipping is in the source itself, it cannot be repaired by EQ.',
        evidence: `${clipPct.toFixed(3)}% samples ≥ −0.005 dBFS over the last 5 s`, cause: 'Input or upstream gain too high, or clipped source material.',
      });
    }
    if (ctx.hum) {
      const h = ctx.hum;
      D.push({
        key: 'hum', kind: 'issue', label: 'Electrical hum', rank: 2, severity: 'warn', degree: 'moderate', confidence: h.confidence, freq: h.base,
        observation: `Steady tones at ${h.base} Hz multiples (harmonics ${h.harmonics.join(', ')}) suggest mains hum.`,
        consequence: 'with background hum', rec: 'Check audio cables, connections, signal routing and grounding arrangement (e.g. a DI ground-lift switch).',
        recPro: `Hum series at ${h.base} Hz (n = ${h.harmonics.join(', ')}). Check unbalanced runs, shared power, and use DI/isolation transformers. Never defeat protective earth.`,
        evidence: `${h.harmonics.length} harmonics persistent for ${h.duration.toFixed(0)} s`, cause: 'Ground loop, unbalanced cabling near power, or faulty connection. Never defeat protective electrical grounding.',
      });
    }
    const boomV = voice ? Math.max(d('bass') ?? -99, d('warmth') ?? -99) : d('bass');
    const boomF = hint(56, voice ? 224 : 140);
    issue('boomy', boomV, 5, {
      label: 'Boomy', rank: 3, freq: boomF, region: voice ? '60–220 Hz' : '60–140 Hz',
      observation: `Excess low-frequency energy around ${hzLabel(boomF)}.`, consequence: 'with heavy low end',
      rec: voice ? 'Check the high-pass filter on the vocal mic (around 80–120 Hz) and the mic distance (proximity effect).'
        : 'Check bass EQ, subwoofer level and speakers placed close to walls or corners.',
      recPro: voice ? `Low-frequency build-up peaking near ${hzLabel(boomF)}. Raise HPF to ~100 Hz or shelf −2…−3 dB; check proximity effect.`
        : `LF energy ${fmt(boomV)} ${vsRef}, peak near ${hzLabel(boomF)}. Check sub gain/crossover, boundary loading, and room modes before EQ.`,
      evidence: `Bass ${fmt(boomV)} ${vsRef}`, cause: 'Bass EQ or sub level, boundary/room-mode build-up, or microphone proximity effect.',
    });
    const mudF = hint(224, 450);
    issue('muddy', d('mud'), 4, {
      label: 'Muddy', rank: 4, freq: mudF, region: '200–500 Hz',
      observation: 'Excessive low-mid energy may be affecting clarity' + (voice ? ' and speech intelligibility.' : '.'),
      consequence: voice ? 'with reduced vocal clarity' : 'with reduced definition',
      rec: `Check the 250–400 Hz range (peak near ${hzLabel(mudF)}). Consider a small EQ reduction on the affected source.`,
      recPro: `Persistent low-mid energy around ${hzLabel(mudF)} (${fmt(d('mud'))} ${vsRef}). Initial PEQ −2 dB, Q ≈ 2, subject to verification.`,
      evidence: `Low-mids (224–450 Hz) ${fmt(d('mud'))} ${vsRef}`, cause: 'Low-mid build-up from EQ, multiple open mics, room reflections or speaker placement.',
    });
    const boxF = hint(450, 900);
    issue('boxy', d('box'), 4.5, {
      label: 'Boxy', rank: 6, freq: boxF, region: '450–900 Hz',
      observation: `Midrange energy near ${hzLabel(boxF)} gives a closed-in, "cardboard" quality.`, consequence: 'with a closed-in tone',
      rec: `Check around ${hzLabel(boxF)} (500–800 Hz) and consider a small cut.`,
      recPro: `Mid build-up ${fmt(d('box'))} near ${hzLabel(boxF)}. Try PEQ −2 dB, Q ≈ 1.5–2.`,
      evidence: `Mids ${fmt(d('box'))} ${vsRef}`, cause: 'Mid build-up from the source, microphone choice, or small reflective room.',
    });
    const honkF = hint(900, 1800);
    issue(voice ? 'nasal' : 'honky', d('honk'), 4.5, {
      label: voice ? 'Nasal' : 'Honky', rank: 7, freq: honkF, region: '900 Hz–1.8 kHz',
      observation: `Upper-mid emphasis near ${hzLabel(honkF)} makes ${what} sound ${voice ? 'nasal' : 'honky'}.`, consequence: voice ? 'with a nasal quality' : 'with a honky midrange',
      rec: `Check around ${hzLabel(honkF)} (about 1–1.5 kHz) and consider a small cut.`,
      recPro: `Upper-mid peak ${fmt(d('honk'))} near ${hzLabel(honkF)}. PEQ −2 dB, Q ≈ 2.`,
      evidence: `Upper mids ${fmt(d('honk'))} ${vsRef}`, cause: 'Microphone/speaker coloration or EQ emphasis around 1 kHz.',
    });
    const harshV = Math.max(d('harsh') ?? -99, (d('presence') ?? -99) - 1);
    const harshF = hint(1800, 5600);
    issue('harsh', harshV, 4.5, {
      label: 'Harsh', rank: 2, freq: harshF, region: '2–5 kHz',
      observation: `Upper-mid/presence energy near ${hzLabel(harshF)} may sound harsh or fatiguing.`, consequence: 'with listening fatigue likely',
      rec: `Check approximately 2–5 kHz (peak near ${hzLabel(harshF)}) and consider a small cut.`,
      recPro: `Presence region ${fmt(harshV)} ${vsRef}, peak near ${hzLabel(harshF)}. Try PEQ −2…−3 dB, Q ≈ 2–3; check speaker on-axis aiming.`,
      evidence: `Presence/upper presence ${fmt(harshV)} ${vsRef}`, cause: 'Presence boost, bright microphone or speaker, or listeners directly on-axis of horn drivers.',
    });
    // piercing: a narrow resonance in 2–6.3 kHz standing out from its neighbours
    let pierce = null;
    ISO_THIRDS.forEach((c, i) => {
      if (c < 2000 || c > 6300 || thirdDev[i] == null || thirdDev[i - 1] == null || thirdDev[i + 1] == null) return;
      const rise = thirdDev[i] - Math.max(thirdDev[i - 1], thirdDev[i + 1]);
      if (rise > 4 && thirdDev[i] > 5 && (!pierce || rise > pierce.rise)) pierce = { c, rise, v: thirdDev[i] };
    });
    if (pierce) issue('piercing', pierce.v, 6, {
      label: 'Piercing', rank: 1, freq: pierce.c, region: hzLabel(pierce.c),
      observation: `A narrow resonance near ${hzLabel(pierce.c)} stands out ${pierce.rise.toFixed(0)} dB above neighbouring bands.`, consequence: 'with a piercing edge',
      rec: `Check ${hzLabel(pierce.c)}; a narrow cut on the affected source may help.`,
      recPro: `Narrow peak at ${hzLabel(pierce.c)} (${fmt(pierce.v)}, +${pierce.rise.toFixed(0)} dB over adjacent 1/3-octaves). PEQ −3 dB, Q ≈ 4; also confirm it is not early feedback.`,
      evidence: `1/3-octave ${hzLabel(pierce.c)} ${fmt(pierce.v)}`, cause: 'Resonance in a microphone, speaker or room, or the onset of feedback.',
    });
    if (voice && sibP90 != null && (d('sib') ?? -99) > -2) issue('sibilant', sibP90, 6, {
      label: 'Sibilant', rank: 5, freq: hint(5600, 11200), region: '5–10 kHz',
      observation: '"S" and "T" sounds are standing out strongly.', consequence: 'with prominent "s" sounds',
      rec: 'Check approximately 5–10 kHz and consider a de-esser or a small cut.',
      recPro: `Sibilant bursts: 90th-percentile 5.6–11 kHz level ${fmt(sibP90)} relative to the mid band (reference-corrected). De-esser around ${hzLabel(hint(5600, 11200))}.`,
      evidence: `Sibilance bursts ${fmt(sibP90)}`, cause: 'Bright microphone, presence/air boost, or the talker\'s natural sibilance.',
    });
    const lowBody = voice ? mean([d('warmth'), d('mud')].filter((v) => v != null)) : mean([d('bass'), d('warmth')].filter((v) => v != null));
    issue('thin', -lowBody, 6, {
      label: 'Thin', rank: 8, region: voice ? '140–450 Hz' : '56–224 Hz',
      observation: `${cap(what)} lacks low-frequency body.`, consequence: 'lacking body',
      rec: voice ? 'Check that the high-pass filter is not set too high, and the mic distance.' : 'Check bass EQ and that subwoofers/low-frequency drivers are working and connected.',
      recPro: `Low region ${fmt(lowBody)} ${vsRef}. Check HPF frequency, sub routing/polarity and crossover before boosting.`,
      evidence: `Low region ${fmt(lowBody)} ${vsRef}`, cause: 'High-pass filter set too high, small speakers, a missing subwoofer or phase cancellation.',
    });
    const hiBody = voice ? mean([d('presence'), d('harsh')].filter((v) => v != null)) : mean([d('presence'), d('harsh'), d('sib')].filter((v) => v != null));
    const muffled = (d('mud') ?? 0) > 2 || (d('air') ?? 0) < -10;
    issue(muffled ? 'muffled' : 'dull', -hiBody, 6, {
      label: muffled ? 'Muffled' : 'Dull', rank: 5, region: '2–10 kHz',
      observation: `High-frequency detail is reduced${muffled ? ' and the sound is covered' : ''}.`, consequence: voice ? 'with reduced intelligibility' : 'lacking detail',
      rec: 'Check that the microphone faces the source and is not covered, and look at 3–8 kHz EQ before boosting.',
      recPro: `High region ${fmt(hiBody)} ${vsRef}. Verify mic aiming/off-axis pickup, speaker HF drivers and obstructions before any HF shelf (+2 dB max initially).`,
      evidence: `High region ${fmt(hiBody)} ${vsRef}`, cause: 'Off-axis or covered microphone, failed/blocked HF driver, low-pass filtering, or a band-limited source.',
    });
    if (voice && !D.some((x) => x.key === 'dull' || x.key === 'muffled')) issue('weakPresence', -(d('presence') ?? 0), 4, {
      label: 'Weak vocal presence', rank: 6, region: '1.8–3.5 kHz',
      observation: 'The voice lacks presence and may sit behind other sounds.', consequence: 'with the voice set back',
      rec: 'Check mic placement first; a small presence lift (2–4 kHz) can help if needed.',
      recPro: `Presence ${fmt(d('presence'))} ${vsRef}. Check mic placement/angle; consider +1…+2 dB at 3 kHz, Q ≈ 1, at moderate levels only.`,
      evidence: `Presence ${fmt(d('presence'))} ${vsRef}`, cause: 'Mic too far or off-axis, competing sources masking the voice, or presence cut in EQ.',
    });
    if (act.length >= 25 && !prof.preserveDynamics) issue('overcompressed', prof.crestMin - crestMed, 0, {
      label: 'Over-compressed', rank: 9, region: 'dynamics',
      observation: `Very little dynamic variation (median crest factor ${crestMed.toFixed(0)} dB).`, consequence: 'with squashed dynamics',
      rec: 'Check compressor/limiter settings — reduce ratio or raise the threshold.',
      recPro: `Median short-term crest ${crestMed.toFixed(1)} dB, level range ≈ ${lra.toFixed(0)} dB. Reduce compression ratio/makeup or limiter drive.`,
      evidence: `Crest factor ${crestMed.toFixed(1)} dB (< ${prof.crestMin} dB)`, cause: 'Heavy compression or limiting in the chain or in the source material.',
    });
    // noise: measured from pauses; with no pauses only flag clearly broadband noise in the quietest moments
    let snrForNoise = hasPauses ? p95 - floor : null;
    if (!hasPauses && quietFlat != null && quietFlat > 0.35 && (content.type === 'speech' || voice)) snrForNoise = p95 - floor;
    if (snrForNoise != null) issue('noisy', prof.snrMin - snrForNoise, 0, {
      label: 'Noisy', rank: 7, region: 'noise floor',
      observation: `Background noise is only about ${snrForNoise.toFixed(0)} dB below the programme level.`, consequence: 'with audible background noise',
      rec: 'Find the noise source (fans, air-con, hum, unused open mics) and mute unused channels.',
      recPro: `Estimated SNR ${snrForNoise.toFixed(0)} dB (signal p95 ${p95.toFixed(0)} dBFS, floor p5 ${floor.toFixed(0)} dBFS). Gate/mute unused inputs; check gain structure.`,
      evidence: `SNR ≈ ${snrForNoise.toFixed(0)} dB`, cause: 'Environmental noise, open unused microphones, poor gain structure or electrical interference.',
    });
    if (decay.count >= 4) issue('reverberant', decay.t60 - prof.reverbMax, 0, {
      label: 'Reverberant', rank: 8, region: 'room', maxConf: 0.7,
      observation: `Sound decays slowly (estimated ≈ ${decay.t60.toFixed(1)} s) — the room may be blurring ${voice ? 'speech' : 'detail'}.`, consequence: 'with room reverberation',
      rec: voice ? 'Aim speakers at the audience (away from walls/ceiling) and keep mic levels modest.' : 'Aim speakers at the audience and avoid excessive level in a live room.',
      recPro: `Decay-slope estimate ≈ ${decay.t60.toFixed(2)} s from ${decay.count} offsets (not an ISO 3382 RT60). Improve direct-to-reverberant ratio: aim, distance, delays; avoid boosting.`,
      evidence: `Estimated decay ≈ ${decay.t60.toFixed(1)} s (from ${decay.count} signal offsets)`, cause: 'Reflective room surfaces, speakers aimed at walls/ceiling, or long listening distances.',
    });
    // ---- plosives / handling noise: short low-frequency bursts far above the usual low-band level
    let bursts = null;
    if (voice) {
      const win = this.frames.filter((f) => f.t > t - 20 && f.rmsDb > gate - 6);
      if (win.length >= 40) {
        // reference = 75th percentile: real pops are rare, so this represents ordinary voiced frames
        const lowRef = percentile(win.map((f) => f.lowDb), 0.75), relRef = percentile(win.map((f) => f.lowDb - f.midDb), 0.75);
        let n = 0, maxJump = 0, run = null;
        const close = () => { if (run && run.t1 - run.t0 <= 0.25) { n++; maxJump = Math.max(maxJump, run.jump); } run = null; };
        for (const f of win) {
          const jump = f.lowDb - lowRef;
          if (jump >= 12 && f.lowDb - f.midDb - relRef >= 10) {
            if (run && f.t - run.t1 <= 0.1) { run.t1 = f.t; run.jump = Math.max(run.jump, jump); } else { close(); run = { t0: f.t, t1: f.t, jump }; }
          } else if (run && f.t - run.t1 > 0.1) close();
        }
        close();
        bursts = { count: n, maxJump };
      }
    }
    if (bursts && bursts.count >= 3) issue('plosive', bursts.count, 3, {
      label: 'Plosives / handling noise', word: 'popping', rank: 6, region: '20–160 Hz bursts',
      observation: `${bursts.count} short low-frequency bursts in the last 20 s (up to ${bursts.maxJump.toFixed(0)} dB above the typical low-end level) — typical of "p"/"b" pops, breath or the microphone being handled.`,
      consequence: 'with low-frequency pops',
      rec: 'Use a pop filter or foam windscreen, angle the microphone slightly off the mouth, and check the high-pass filter is on.',
      recPro: `Short (≤ 0.25 s) low-band (≤ 160 Hz) bursts ≥ 12 dB over the 20 s 75th percentile, ${bursts.count} events. Pop filter/windscreen, mic slightly off-axis, HPF 80–120 Hz; check stand/cable handling.`,
      evidence: `${bursts.count} low-band bursts / 20 s (max +${bursts.maxJump.toFixed(0)} dB)`, cause: 'Plosive consonants or breath hitting the capsule, wind, or mechanical noise from handling the mic or stand.',
      maxConf: 0.75,
    });

    // ---- stereo: balance and correlation (energy-weighted over the last 6 s of active signal)
    let stereo = null;
    const sf = this.stereo.filter((x) => x.t > t - 6);
    if (sf.length >= 40) {
      const S = sf.reduce((a, x) => ({ l2: a.l2 + x.l2, r2: a.r2 + x.r2, lr: a.lr + x.lr }), { l2: 0, r2: 0, lr: 0 });
      if (S.l2 > 1e-9 && S.r2 > 1e-9) stereo = { balanceDb: 10 * Math.log10(S.r2 / S.l2), correlation: S.lr / Math.sqrt(S.l2 * S.r2), frames: sf.length };
    }
    if (stereo) {
      const side = stereo.balanceDb > 0 ? 'right' : 'left';
      issue('imbalance', Math.abs(stereo.balanceDb), 3, {
        label: 'Stereo imbalance', word: 'off-centre', rank: 9, region: 'L/R balance', maxConf: 0.8,
        observation: `The ${side} channel is ${Math.abs(stereo.balanceDb).toFixed(1)} dB louder than the other, consistently over the last 6 s.`,
        consequence: `leaning to the ${side}`,
        rec: 'Check the pan controls, the left/right output levels, and that both speakers are working and equally loud.',
        recPro: `L/R energy balance ${stereo.balanceDb >= 0 ? '+' : '−'}${Math.abs(stereo.balanceDb).toFixed(1)} dB (R re L). Check pan/balance, L/R master or amp gains, a failing driver, or a mono source on one side.`,
        evidence: `Balance ${Math.abs(stereo.balanceDb).toFixed(1)} dB to the ${side}`, cause: 'Panning, unequal L/R output or amplifier gain, a faulty speaker or cable, or a one-sided source.',
      });
      issue('phase', -stereo.correlation, 0.15, {
        label: 'Possible phase cancellation', word: 'possibly out of phase', noDegree: true, rank: 4, region: 'L/R correlation', maxConf: 0.7,
        observation: `The left and right channels are out of step (correlation ${stereo.correlation.toFixed(2)}). Summed to mono, parts of the sound may cancel.`,
        consequence: 'with possible phase cancellation',
        rec: 'Check for a reversed-polarity cable or a polarity (Ø) switch that is on, and listen in mono if your desk allows.',
        recPro: `Energy-weighted L/R correlation ${stereo.correlation.toFixed(2)} over 6 s. Check polarity of one leg (pin 2/3 swap, Ø button), mic pairs and stereo effects; verify mono compatibility.`,
        evidence: `L/R correlation ${stereo.correlation.toFixed(2)}`, cause: 'Reversed polarity on one channel or cable, spaced/multiple mics picking up the same source, or wide stereo effects.',
      });
    }

    // ---- music under speech: the "pauses" are filled with tonal (pitched) sound close to the speech level
    const tonalBed = quiet.length >= 3 && quietFlat != null && quietFlat < 0.2;
    const speechSnr = p95 - floor;
    if (voice && (prof.voice || content.type === 'speech') && tonalBed && floor > -70 && !ctx.hum && !(ctx.feedbackFreqs || []).length) issue('masking', 15 - speechSnr, 0, {
      label: 'Music may mask speech', word: 'speech partly masked by music', noDegree: true, rank: 3, region: 'speech vs. background', maxConf: 0.65,
      observation: `Pitched background sound (music) sits only about ${speechSnr.toFixed(0)} dB below the voice, which can make words harder to follow.`,
      consequence: 'with speech competing against music',
      rec: 'Lower the music or instrument level while people speak, or bring the voice up a little if there is headroom.',
      recPro: `Tonal bed in speech gaps (flatness ${quietFlat.toFixed(2)}) at ≈ ${speechSnr.toFixed(0)} dB below speech p95. Aim for ≥ 15–20 dB; duck the music bus or cut 1–4 kHz in the music to clear space.`,
      evidence: `Speech-to-music ≈ ${speechSnr.toFixed(0)} dB (tonal background)`, cause: 'Background music, a keyboard pad or band playing under speech at too high a level.',
    });

    const tonalIssues = D.filter((x) => x.kind === 'issue' && ['boomy', 'muddy', 'boxy', 'nasal', 'honky', 'harsh', 'thin', 'dull', 'muffled'].includes(x.key));
    if (tonalIssues.length >= 2) issue('unbalanced', devRms, 5.5, {
      label: 'Unbalanced', rank: 10, region: 'overall',
      observation: 'Several frequency regions deviate noticeably from a balanced tonal shape.', consequence: 'with uneven tonal balance',
      rec: 'Address the largest problem first, then re-listen before making further changes.',
      recPro: `RMS deviation ${devRms.toFixed(1)} dB across regions ${vsRef}.`,
      evidence: `RMS deviation ${devRms.toFixed(1)} dB`, cause: 'Combination of EQ, speaker/room response and source characteristics.',
    });
    if (peakDb < -30 && recentLevel > -66) D.push({
      key: 'lowLevel', kind: 'note', label: 'Low input level', rank: 20, severity: 'info', confidence: 0.9,
      observation: `Input peaks only reach ${peakDb.toFixed(0)} dBFS.`,
      rec: 'If the source should be louder, check the input gain at the mixer or interface in small steps.',
      recPro: `Peaks ${peakDb.toFixed(0)} dBFS; measurements are still valid but noise floor estimates are less reliable. Increase trim gradually if appropriate.`,
      evidence: `Peak ${peakDb.toFixed(0)} dBFS`,
    });

    const has = (...keys) => D.some((x) => x.kind === 'issue' && keys.includes(x.key));
    const coreAbs = CORE.filter((k) => dev[k] != null).map((k) => Math.abs(dev[k]));
    const warmV = voice ? mean([d('warmth'), d('mud')].filter((v) => v != null)) : mean([d('bass'), d('warmth')].filter((v) => v != null));
    const crispV = mean([d('presence'), d('harsh')].filter((v) => v != null));
    const snrOk = snrForNoise == null || snrForNoise >= prof.snrMin + 5;
    positive('clear', 'Clear', !has('muddy', 'boxy', 'dull', 'muffled', 'noisy', 'reverberant', 'weakPresence', 'boomy', 'distorted', 'masking', 'phase') && (d('presence') ?? 0) >= -3, 'Presence and low-mids within normal range');
    positive('natural', 'Natural', coreAbs.length >= 4 && Math.max(...coreAbs) <= 4 && !has('distorted', 'overcompressed', 'harsh', 'piercing'), 'All core regions within ±4 dB of reference');
    positive('warm', 'Warm', warmV >= 1.5 && !has('muddy', 'boomy'), `Low region ${fmt(warmV)}`);
    positive('balanced', 'Balanced', devRms <= 3, `RMS deviation ${devRms.toFixed(1)} dB`);
    positive('crisp', 'Crisp', crispV >= 1.5 && !has('harsh', 'piercing', 'sibilant'), `Presence ${fmt(crispV)}`);
    positive('punchy', 'Punchy', !voice && crestMed >= 12 && (d('bass') ?? -99) >= -2 && !has('boomy', 'muddy'), `Crest ${crestMed.toFixed(0)} dB`);
    positive('smooth', 'Smooth', (d('harsh') ?? 0) <= 1 && (sibP90 == null || sibP90 < 4) && !has('distorted', 'piercing', 'harsh'), 'No upper-mid or sibilance excess');
    positive('detailed', 'Detailed', (voice ? (d('harsh') ?? -99) >= -2 : (d('air') ?? -99) >= -3 && (d('sib') ?? -99) >= -2) && !has('muddy', 'muffled', 'dull') && snrOk, 'High-frequency detail present');
    positive('spacious', 'Spacious', !voice && decay.count >= 4 && decay.t60 >= 0.6 && decay.t60 <= prof.reverbMax, `Decay ≈ ${decay.t60?.toFixed?.(1)} s`);

    const indicators = this.indicators({ dev, d, voice, devRms, crestMed, lra, consistency, snr: snrForNoise, hasPauses, decay, act, quiet, prof, D, ctx });
    const summary = summarize(D, mode, voice);
    return {
      ...base, voice, content, bands: bandsOut, thirds: ISO_THIRDS.map((f, i) => ({ f, dev: thirdDev[i] })),
      descriptors: D.sort((a, b) => (a.kind === b.kind ? (a.rank ?? 50) - (b.rank ?? 50) : a.kind === 'issue' ? -1 : 1)),
      dynamics: { crestDb: crestMed, lraDb: lra, consistencyDb: consistency }, decay, indicators, summary, sibP90, stereo, bursts,
      frames: act.length,
    };
  }

  indicators({ d, voice, devRms, crestMed, lra, consistency, snr, decay, act, quiet, prof, D, ctx }) {
    const r5 = (x) => clamp(Math.round(x / 5) * 5, 0, 100);
    const pos = (v) => Math.max(0, v ?? 0);
    const I = [];
    const add = (key, label, score, text, basis) => I.push({ key, label, score: score == null ? null : r5(score), text, basis });
    add('tonalBalance', 'Tonal balance', 100 - pos(devRms - 1.5) * 9, `±${devRms.toFixed(0)} dB average deviation`, 'Deviation of 10 regions from the profile reference spectrum');
    const decayPen = decay.count >= 4 ? pos(decay.t60 - prof.reverbMax) * 25 : 0;
    const noisePen = snr != null ? pos(25 - snr) * 2 : 0;
    add('vocalClarity', voice ? 'Vocal clarity' : 'Clarity', 100 - pos((d('mud') ?? 0) - 1) * 7 - pos(-(d('presence') ?? 0) - 1) * 6 - pos((d('box') ?? 0) - 2) * 4 - noisePen - decayPen,
      voice ? 'Low-mid masking, presence, noise and decay' : 'Low-mid masking and presence', 'Estimate from low-mid excess, presence deficit, SNR and decay');
    add('bassControl', 'Bass control', 100 - pos((d('bass') ?? 0) - 2) * 8 - pos((d('mud') ?? 0) - 2) * 6 - (voice ? 0 : pos(-(d('bass') ?? 0) - 4) * 5), `Bass ${sign(d('bass'))}, low-mids ${sign(d('mud'))}`, 'Bass and low-mid deviation');
    add('midClarity', 'Midrange clarity', 100 - pos((d('box') ?? 0) - 2) * 8 - pos((d('honk') ?? 0) - 2) * 8 - pos((d('mud') ?? 0) - 2) * 5, `Mids ${sign(d('box'))}, upper mids ${sign(d('honk'))}`, 'Mid and upper-mid deviation');
    const hi = mean([d('presence'), d('harsh')].filter((v) => v != null));
    add('hfDetail', 'High-frequency detail', 100 - pos(-hi - 2) * 7 - pos((d('harsh') ?? 0) - 3) * 6 - (voice ? 0 : pos(-(d('air') ?? 0) - 6) * 3), `Presence ${sign(hi)}`, 'Presence/upper-presence level and excess');
    const dynScore = prof.preserveDynamics ? clamp((crestMed - 8) * 8 + 40, 10, 100) : 100 - pos(prof.crestMin + 3 - crestMed) * 12;
    add('dynamics', 'Dynamic range', dynScore, `Crest ${crestMed.toFixed(0)} dB · range ≈ ${lra.toFixed(0)} dB`, 'Median short-term crest factor and level range (not EBU LRA)');
    add('noise', 'Noise level', snr == null ? null : clamp((snr - 8) * 3, 0, 100), snr == null ? 'Not measurable (no pauses)' : `SNR ≈ ${snr.toFixed(0)} dB`, 'Programme level (p95) vs. quietest 5% of the last 20 s');
    add('consistency', 'Signal consistency', 100 - pos(consistency - 3) * 7, `Level std ${consistency.toFixed(1)} dB`, 'Variation of active-signal level over 15 s');
    // simplified SII-style index: octave-band SNR weighted by band importance
    let sii = null;
    if (voice && quiet.length >= 3 && snr != null) {
      let s = 0, w = 0;
      for (const [f, wt] of SII) {
        const i = ISO_THIRDS.indexOf(f);
        const sig = mean(act.map((fr) => fr.thirds[i]).filter((v) => v != null));
        const noi = mean(quiet.map((fr) => fr.thirds[i]).filter((v) => v != null));
        if (!(sig > 0)) continue;
        s += clamp((toDb(sig) - toDb(Math.max(noi || 0, 1e-12)) + 15) / 30, 0, 1) * wt; w += wt;
      }
      if (w > 0.6) sii = (s / w) * 100 * (decay.count >= 4 ? clamp(1 - pos(decay.t60 - 0.7) * 0.35, 0.4, 1) : 1);
    }
    add('intelligibility', 'Speech intelligibility', sii, sii == null ? (voice ? 'Needs pauses to estimate' : 'Not applicable to this material') : 'Band-weighted SNR estimate', 'Simplified SII-style index (octave SNR × band importance), reverberation-adjusted');
    // overall
    const avail = I.filter((x) => x.score != null);
    let tot = 0, wsum = 0;
    for (const x of avail) { const w = prof.focus.includes(x.key) ? 2 : 1; tot += x.score * w; wsum += w; }
    let overall = wsum ? tot / wsum : null;
    if (overall != null) {
      for (const x of D) if (x.kind === 'issue') overall -= x.severity === 'critical' ? 25 : x.degree === 'strong' ? 8 : x.degree === 'moderate' ? 4 : 1.5;
      if (ctx.feedbackActive) overall -= 25;
    }
    add('overall', 'Overall sound quality', overall, overall == null ? '—' : scoreLabel(r5(overall)), 'Weighted estimate for this listening profile');
    return I;
  }

  /** Estimate decay time from offsets in the envelope: time to fall from −5 to −20 dB below a peak, scaled to 60 dB. */
  decayEstimate(env, floor) {
    const est = [];
    const n = env.length;
    for (let i = 3; i < n - 3; i++) {
      const p = env[i].db;
      if (p < floor + 28) continue;
      let isMax = true;
      for (let j = Math.max(0, i - 12); j <= Math.min(n - 1, i + 3); j++) if (env[j].db > p) { isMax = false; break; }
      if (!isMax) continue;
      let t5 = null, t20 = null, runMin = p;
      for (let j = i + 1; j < n && env[j].t - env[i].t < 1.6; j++) {
        const v = env[j].db;
        if (v > runMin + 3) break; // signal came back — not a free decay
        runMin = Math.min(runMin, v);
        if (t5 == null && v <= p - 5) t5 = env[j].t;
        if (v <= p - 20) { t20 = env[j].t; break; }
      }
      if (t5 != null && t20 != null && t20 > t5) { est.push((60 * (t20 - t5)) / 15); i += 10; }
    }
    return est.length ? { t60: median(est), count: est.length } : { t60: null, count: 0 };
  }
}

function averageThirds(frames) {
  const n = ISO_THIRDS.length, out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (const f of frames) if (f.thirds[i] != null) { s += f.thirds[i]; c++; }
    out[i] = c ? s / c : null;
  }
  return out;
}

/** Speech vs. music from envelope behaviour: speech has frequent syllabic dips and pauses. */
export function contentGuess(envDb, dev, secs) {
  if (envDb.length < 200) return { type: 'unknown', confidence: 0 };
  const p95 = percentile(envDb, 0.95);
  const pauseFrac = envDb.filter((v) => v < p95 - 25).length / envDb.length;
  let dips = 0, runMax = -300, inDip = false, dipMin = 0;
  for (const v of envDb) {
    if (!inDip) { runMax = Math.max(runMax, v); if (v < runMax - 10) { inDip = true; dipMin = v; dips++; } }
    else { dipMin = Math.min(dipMin, v); if (v > dipMin + 8) { inDip = false; runMax = v; } }
  }
  const rate = dips / Math.max(1, secs);
  let speech = 0;
  if (pauseFrac > 0.06 && pauseFrac < 0.7) speech += 0.35;
  if (rate >= 1.5 && rate <= 8) speech += 0.35;
  if ((dev.sub ?? -20) < -6) speech += 0.15;
  if ((dev.air ?? -20) < -6) speech += 0.1;
  if (pauseFrac < 0.03 && rate < 1.5) return { type: 'music', confidence: 0.6, pauseFrac, rate };
  if (speech >= 0.7) return { type: 'speech', confidence: clamp(speech, 0, 0.9), pauseFrac, rate };
  return { type: speech >= 0.45 ? 'mixed' : 'music', confidence: 0.4, pauseFrac, rate };
}

function summarize(D, mode, voice) {
  const issues = D.filter((x) => x.kind === 'issue').sort((a, b) => (a.severity === 'critical' ? -1 : 0) - (b.severity === 'critical' ? -1 : 0) || (a.rank ?? 50) - (b.rank ?? 50));
  const positives = D.filter((x) => x.kind === 'positive');
  const note = D.find((x) => x.kind === 'note');
  const order = ['clear', 'natural', 'warm', 'balanced', 'crisp', 'punchy', 'smooth', 'detailed', 'spacious'];
  const pos = positives.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).slice(0, issues.length ? (issues.some((x) => x.degree === 'strong' || x.severity === 'critical') ? 0 : 1) : 3).map((x) => x.label.toLowerCase());
  const iss = issues.slice(0, 2).map((x) => (x.noDegree ? '' : x.degree === 'slight' ? 'slightly ' : x.degree === 'strong' ? 'very ' : '') + (x.word || x.label.toLowerCase()));
  let characteristic;
  if (!issues.length) characteristic = pos.length ? cap(joinList(pos)) + '.' : 'No significant issues detected.';
  else characteristic = cap([...pos, ...iss].join(', ')) + (issues[0].consequence ? `, ${issues[0].consequence}.` : '.');
  const top = issues[0];
  return {
    characteristic,
    observation: top ? top.observation : note ? note.observation : `${voice ? 'Vocal clarity is satisfactory' : 'Sound is clear and balanced'}. No significant problems detected.`,
    recommendation: top ? (mode === 'pro' ? top.recPro : top.rec) : note ? (mode === 'pro' ? note.recPro : note.rec) : 'No immediate adjustment recommended.',
    explanation: top ? `${top.evidence}. Possible causes: ${top.cause}` : 'All measured regions are within the expected range for this listening profile.',
    topIssue: top || null, good: !issues.length,
  };
}

function idleSummary(active) {
  return active
    ? { characteristic: 'Listening…', observation: 'Collecting enough audio to describe the sound.', recommendation: '', explanation: '', good: null }
    : { characteristic: 'No signal', observation: 'No audio above the noise floor.', recommendation: 'Check the selected input, cable and gain.', explanation: '', good: null };
}

export function scoreLabel(s) {
  if (s == null) return '—';
  return s >= 85 ? 'Excellent' : s >= 70 ? 'Good' : s >= 55 ? 'Fair' : s >= 40 ? 'Needs attention' : 'Poor';
}
const sign = (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)} dB`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const joinList = (a) => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
function trim(arr, tMin) { let i = 0; while (i < arr.length && arr[i].t < tMin) i++; if (i) arr.splice(0, i); }
