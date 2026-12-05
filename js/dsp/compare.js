// AudioSense — before/after comparison.
// A "capture" is a few seconds of analysis frames (1/3-octave powers, levels) plus the assessments a fresh
// SoundAnalyzer produced from the same audio only. Two captures are compared *level-matched*: a louder
// AFTER is not reported as "better", because louder sound is usually perceived as better.
// Everything here is derived from measurements; verdicts are AudioSense estimates and say so.

import { ISO_THIRDS, BANDS, toDb, median, percentile, mean, hzLabel } from './features.js';

export const MIN_ACTIVE_FRAMES = 40; // ≈ 2 s of active sound at 2048-sample hops (48 kHz)

const ISSUE_NAMES = {
  muddy: 'Muddiness', boomy: 'Low-frequency boom', boxy: 'Boxiness', nasal: 'Nasal tone', honky: 'Honky midrange',
  harsh: 'Harshness', piercing: 'Piercing resonance', sibilant: 'Sibilance', thin: 'Thin sound', dull: 'Dullness',
  muffled: 'Muffled sound', distorted: 'Clipping', overcompressed: 'Over-compression', noisy: 'Background noise',
  reverberant: 'Excess reverberation', unbalanced: 'Tonal imbalance', weakPresence: 'Weak vocal presence', hum: 'Electrical hum',
  plosive: 'Plosives / handling noise', imbalance: 'Stereo imbalance', phase: 'Possible phase cancellation', masking: 'Music masking speech',
};

/** Reduce an assessment to what a comparison needs (small enough to store). */
export function slimAssessment(a) {
  if (!a) return null;
  return {
    t: a.t, active: !!a.active, insufficient: !!a.insufficient || !!a.warming,
    issues: (a.descriptors || []).filter((d) => d.kind === 'issue').map((d) => ({ key: d.key, label: d.label, severity: d.severity, degree: d.degree })),
    indicators: Object.fromEntries((a.indicators || []).map((i) => [i.key, { label: i.label, score: i.score }])),
    content: a.content?.type || null, voice: !!a.voice, characteristic: a.summary?.characteristic || null,
  };
}

/**
 * capture = { label, profile, duration, frames: [{t, rmsDb, peakDb, thirds}], assessments: [slimAssessment], feedback, clip }
 * Returns a compact summary (this is what gets stored).
 */
export function summarizeCapture(cap) {
  const frames = cap.frames || [];
  const loud = frames.length ? percentile(frames.map((f) => f.rmsDb), 0.95) : -200;
  const gate = Math.max(-66, loud - 25);
  const act = frames.filter((f) => f.rmsDb > gate);
  const n = ISO_THIRDS.length, avg = new Array(n).fill(0), cnt = new Array(n).fill(0);
  for (const f of act) for (let i = 0; i < n; i++) if (f.thirds[i] != null) { avg[i] += f.thirds[i]; cnt[i]++; }
  const thirdsDb = avg.map((s, i) => (cnt[i] && s > 0 ? toDb(s / cnt[i]) : null));
  const regions = {};
  for (const b of BANDS) {
    let p = 0, c = 0;
    ISO_THIRDS.forEach((f, i) => { if (f >= b.lo && f < b.hi && cnt[i]) { p += avg[i] / cnt[i]; c++; } });
    regions[b.key] = c && p > 0 ? toDb(p) : null;
  }
  const levelDb = act.length ? toDb(mean(act.map((f) => 10 ** (f.rmsDb / 10)))) : null;
  const peakDb = frames.length ? Math.max(...frames.map((f) => f.peakDb ?? -200)) : null;

  // only assessments made after the fresh analyzer had enough audio
  const as = (cap.assessments || []).filter((a) => a && a.active && !a.insufficient);
  const issues = {};
  for (const a of as) for (const d of a.issues) {
    issues[d.key] ??= { key: d.key, label: ISSUE_NAMES[d.key] || d.label, count: 0 };
    issues[d.key].count++;
  }
  for (const k in issues) issues[k].share = issues[k].count / as.length;
  const indicators = {};
  const keys = new Set(as.flatMap((a) => Object.keys(a.indicators)));
  for (const k of keys) {
    const vals = as.map((a) => a.indicators[k]?.score).filter((v) => v != null);
    const label = as.find((a) => a.indicators[k])?.indicators[k].label || k;
    indicators[k] = { label, score: vals.length >= Math.max(2, as.length * 0.5) ? Math.round(median(vals) / 5) * 5 : null };
  }
  const contents = as.map((a) => a.content).filter(Boolean);
  const content = contents.length ? mode(contents) : null;
  const lastChar = as.length ? as[as.length - 1].characteristic : null;
  return {
    label: cap.label || '', profile: cap.profile || null, duration: cap.duration ?? (frames.length ? frames[frames.length - 1].t - frames[0].t : 0),
    frames: frames.length, activeFrames: act.length, assessments: as.length,
    levelDb, peakDb, thirdsDb, regions, indicators, issues, content, characteristic: lastChar,
    feedback: cap.feedback || 0, clip: !!cap.clip, voice: as.some((a) => a.voice),
  };
}

/** Compare two capture summaries (BEFORE → AFTER). */
export function compareCaptures(A, B) {
  const warnings = [], statements = [];
  const valid = A.activeFrames >= MIN_ACTIVE_FRAMES && B.activeFrames >= MIN_ACTIVE_FRAMES && A.assessments >= 2 && B.assessments >= 2;
  if (!valid) {
    return {
      valid: false, verdict: 'insufficient',
      headline: 'Not enough sound to compare.',
      warnings: [`Each capture needs at least ~2 s of active sound and a few assessments (BEFORE: ${A.activeFrames} active frames, AFTER: ${B.activeFrames}). Capture again while the source is playing.`],
      statements: [], regions: [], thirds: [], indicators: [], issues: { resolved: [], added: [], persisting: [] }, gainDb: null, similarity: null,
    };
  }

  // only compare parts of the spectrum that carry real energy: bands far below the strongest band are
  // dominated by noise and window leakage, so a "change" there is not meaningful
  const maxA = Math.max(...A.thirdsDb.filter((v) => v != null)), maxB = Math.max(...B.thirdsDb.filter((v) => v != null));
  const usable = (a, b, maxDrop) => a != null && b != null && (a > maxA - maxDrop || b > maxB - maxDrop);
  const rMaxA = Math.max(...Object.values(A.regions).filter((v) => v != null)), rMaxB = Math.max(...Object.values(B.regions).filter((v) => v != null));
  const rk = BANDS.map((b) => b.key).filter((k) => A.regions[k] != null && B.regions[k] != null && (A.regions[k] > rMaxA - 35 || B.regions[k] > rMaxB - 35));
  // level matching: robust offset = median region difference (a single EQ change does not move the median)
  const offset = median(rk.map((k) => B.regions[k] - A.regions[k]));
  const gainDb = B.levelDb - A.levelDb;
  const regions = BANDS.filter((b) => rk.includes(b.key)).map((b) => ({ key: b.key, label: b.label, lo: b.lo, hi: b.hi, before: A.regions[b.key], after: B.regions[b.key], change: B.regions[b.key] - A.regions[b.key] - offset }));
  const thirds = ISO_THIRDS.map((f, i) => ({ f, before: A.thirdsDb[i], after: B.thirdsDb[i], change: usable(A.thirdsDb[i], B.thirdsDb[i], 40) ? B.thirdsDb[i] - A.thirdsDb[i] - offset : null }));

  // are these captures of comparable material? spectral-shape correlation 63 Hz – 10 kHz
  const pairs = thirds.filter((x) => x.f >= 63 && x.f <= 10000 && x.change != null);
  const similarity = pairs.length >= 10 ? corr(pairs.map((x) => x.before), pairs.map((x) => x.after)) : null;
  if (A.content && B.content && A.content !== B.content) warnings.push(`BEFORE sounds like ${A.content} and AFTER like ${B.content}. Differences may come from the material rather than your adjustment — compare the same song, speaker or passage.`);
  else if (similarity != null && similarity < 0.6) warnings.push('The two captures have quite different spectra. If the material changed (different song or speaker), the comparison is less reliable.');
  if (A.profile && B.profile && A.profile !== B.profile) warnings.push('The listening profile was changed between captures; issue lists use different expectations.');
  if (Math.abs(gainDb) >= 1) {
    statements.push({ sev: 'info', text: `AFTER is ${Math.abs(gainDb).toFixed(1)} dB ${gainDb > 0 ? 'louder' : 'quieter'} than BEFORE. The tonal comparison below is level-matched — louder sound often seems "better" without being better.` });
  }
  if (B.clip && !A.clip) statements.push({ sev: 'critical', text: 'Clipping occurred during the AFTER capture — reduce gain.' });
  if (B.feedback > A.feedback) statements.push({ sev: 'critical', text: `Feedback was detected during the AFTER capture (${B.feedback} event${B.feedback > 1 ? 's' : ''}).` });
  if (A.feedback > 0 && B.feedback === 0) statements.push({ sev: 'good', text: 'No feedback was detected after the change (it was present before).' });

  // issues
  const keys = new Set([...Object.keys(A.issues), ...Object.keys(B.issues)]);
  const share = (S, k) => S.issues[k]?.share ?? 0;
  const resolved = [], added = [], persisting = [];
  for (const k of keys) {
    const a = share(A, k), b = share(B, k), name = (A.issues[k] || B.issues[k]).label;
    if (a >= 0.5 && b < 0.2) resolved.push({ key: k, label: name, before: a, after: b });
    else if (b >= 0.5 && a < 0.2) added.push({ key: k, label: name, before: a, after: b });
    else if (a >= 0.5 && b >= 0.5) persisting.push({ key: k, label: name, before: a, after: b });
  }
  for (const r of resolved) statements.push({ sev: 'good', text: `${r.label} is no longer detected.` });
  for (const r of added) statements.push({ sev: 'warn', text: `New: ${r.label.toLowerCase()} detected after the change.` });
  for (const r of persisting) statements.push({ sev: 'info', text: `${r.label} is still present.` });

  // tonal changes ≥ 1.5 dB (level-matched)
  for (const r of regions) {
    if (Math.abs(r.change) < 1.5) continue;
    const peak = thirds.filter((x) => x.f >= r.lo && x.f < r.hi && x.change != null).sort((x, y) => Math.abs(y.change) - Math.abs(x.change))[0];
    statements.push({ sev: 'info', text: `${r.label} (${hzLabel(r.lo)}–${hzLabel(r.hi)}) ${r.change < 0 ? 'reduced' : 'increased'} by ${Math.abs(r.change).toFixed(1)} dB${peak ? `, most around ${hzLabel(peak.f)}` : ''} (level-matched).` });
  }

  // indicators (rounded to 5; a change of ≥ 10 points is reported)
  const ik = Object.keys({ ...A.indicators, ...B.indicators });
  const indicators = ik.map((k) => {
    const a = A.indicators[k]?.score ?? null, b = B.indicators[k]?.score ?? null;
    return { key: k, label: (A.indicators[k] || B.indicators[k]).label, before: a, after: b, change: a != null && b != null ? b - a : null };
  });
  for (const x of indicators) {
    if (x.key === 'overall' || x.change == null || Math.abs(x.change) < 10) continue;
    statements.push({ sev: x.change > 0 ? 'good' : 'warn', text: `${x.label} appears to have ${x.change > 0 ? 'improved' : 'got worse'} (${x.before} → ${x.after}, estimate).` });
  }

  // verdict
  const ov = indicators.find((x) => x.key === 'overall')?.change ?? 0;
  const goodN = resolved.length + (A.feedback > 0 && B.feedback === 0 ? 1 : 0);
  const badN = added.length + (B.feedback > A.feedback ? 1 : 0) + (B.clip && !A.clip ? 1 : 0);
  let verdict;
  if (badN && goodN) verdict = 'mixed';
  else if (badN || ov <= -10) verdict = 'worse';
  else if (goodN || ov >= 10) verdict = 'improved';
  else verdict = 'unchanged';
  const headline = {
    improved: 'The change appears to have improved the sound.',
    worse: 'The change appears to have made the sound worse — consider undoing it.',
    mixed: 'Mixed result: something improved, but a new issue appeared.',
    unchanged: 'No significant difference measured.',
  }[verdict];
  if (verdict === 'unchanged' && !statements.some((s) => s.sev !== 'info')) statements.push({ sev: 'info', text: 'Differences are within the normal variation of the measurement (< 1.5 dB per region, < 10 points per indicator).' });
  const lowConf = Math.min(A.activeFrames, B.activeFrames) < 100 || (similarity != null && similarity < 0.8);
  return { valid: true, verdict, headline, lowConfidence: lowConf, warnings, statements, regions, thirds, indicators, issues: { resolved, added, persisting }, gainDb, offsetDb: offset, similarity };
}

function corr(a, b) {
  const ma = mean(a), mb = mean(b);
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}
function mode(arr) { const c = {}; let best = null; for (const v of arr) { c[v] = (c[v] || 0) + 1; if (best == null || c[v] > c[best]) best = v; } return best; }
