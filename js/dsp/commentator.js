// AudioSense — Live Sound Engineer's Comments.
// Turns a stream of assessments and feedback events into a calm, timestamped comment feed:
// persistence (an issue must last before it is mentioned), per-topic cooldowns, duplicate suppression,
// contradiction guards (no "muddy" right after "thin"), resolution notices, and occasional positive confirmation.

import { hzLabel, hzExact } from './features.js';
import { feedbackAdvice, bandText } from './feedback.js';

const PERSIST = { low: 7, medium: 4, high: 2 };
const OPPOSITES = {
  muddy: ['thin'], boomy: ['thin'], thin: ['muddy', 'boomy'],
  harsh: ['dull', 'muffled'], piercing: ['dull', 'muffled'], dull: ['harsh', 'piercing'], muffled: ['harsh', 'piercing'],
};
const FRIENDLY = {
  muddy: 'Muddiness', boomy: 'Low-frequency boom', boxy: 'Boxiness', nasal: 'Nasal tone', honky: 'Honky midrange',
  harsh: 'Harshness', piercing: 'Piercing resonance', sibilant: 'Sibilance', thin: 'Thin sound', dull: 'Dullness',
  muffled: 'Muffled sound', distorted: 'Clipping', overcompressed: 'Over-compression', noisy: 'Background noise',
  reverberant: 'Excess reverberation', unbalanced: 'Tonal imbalance', weakPresence: 'Weak vocal presence', hum: 'Electrical hum',
  plosive: 'Plosives / handling noise', imbalance: 'Stereo imbalance', phase: 'Possible phase cancellation', masking: 'Music masking speech',
};
const IMPROVED = {
  muddy: 'clarity appears to have improved', boomy: 'low end appears better controlled', harsh: 'upper mids sound smoother',
  dull: 'high-frequency detail has returned', muffled: 'high-frequency detail has returned', sibilant: 'sibilance appears under control',
  weakPresence: 'vocal presence appears improved', distorted: 'no further clipping detected', noisy: 'noise appears reduced',
  plosive: 'low-frequency pops have stopped', imbalance: 'left and right are balanced again', phase: 'left/right correlation is back to normal', masking: 'speech now stands clear of the music',
};

let seq = 0;

export class Commentator {
  constructor(opts = {}) { this.configure(opts); this.reset(); }

  configure({ sensitivity = 'medium', cooldownS = 45, positiveIntervalS = 120, mode = 'beginner' } = {}) {
    this.persist = PERSIST[sensitivity] ?? 4;
    this.cooldown = cooldownS;
    this.positiveInterval = positiveIntervalS;
    this.mode = mode;
  }

  reset() {
    this.since = {};      // key -> t first seen (current run)
    this.absent = {};     // key -> t first absent
    this.open = {};       // key -> comment id currently announced
    this.lastSaid = {};   // key -> t
    this.lastNonUrgent = -1e9;
    this.lastPositive = -1e9;
    this.cleanSince = null;
    this.signal = 'unknown';
    this.silentSince = null;
    this.contentSaid = -1e9;
    this.fbOpen = new Map(); // track id -> comment id
  }

  /** a: assessment from SoundAnalyzer, t: seconds, fb: FeedbackDetector result (optional). Returns new comments. */
  update(a, t, fb = null) {
    const out = [];
    const mk = (c) => { const x = { id: `c${Date.now().toString(36)}${(seq++).toString(36)}`, t, status: null, ...c }; out.push(x); return x; };

    // ---- feedback: urgent, immediate, never rate-limited
    if (fb) for (const ev of fb.events) {
      const tr = ev.track;
      if (ev.type === 'start') {
        const adv = feedbackAdvice(tr, this.mode);
        const c = mk({
          key: 'feedback', category: 'critical', urgent: true, severity: tr.severity,
          title: `Suspected feedback at ${hzExact(tr.freq)}`,
          text: `Nearest graphic EQ band ${bandText(tr.band)}.${tr.recurring ? ` Recurring — seen ${tr.previous}× this session.` : ''}`,
          recommendation: `${adv.immediate} ${adv.text}`, freq: tr.freq, confidence: tr.confidence, status: 'open', trackId: tr.id,
        });
        this.fbOpen.set(tr.id, c.id);
      } else if (ev.type === 'end' && this.fbOpen.has(tr.id)) {
        mk({ key: 'feedback-end', category: 'good', urgent: false, severity: 'low', title: `Feedback at ${hzLabel(tr.freq)} no longer detected`,
          text: `Lasted about ${tr.duration.toFixed(1)} s.`, freq: tr.freq, confidence: tr.confidence, status: 'resolved', resolves: this.fbOpen.get(tr.id) });
        this.fbOpen.delete(tr.id);
      }
    }
    if (!a || a.warming) return out;

    // ---- signal presence
    if (!a.active) {
      this.silentSince ??= t;
      if (this.signal === 'on' && t - this.silentSince >= 6) {
        this.signal = 'off';
        mk({ key: 'signal', category: 'info', severity: 'low', title: 'No signal detected', text: 'Audio has dropped below the noise floor.', recommendation: 'Check the input, mute state and cabling if audio is expected.' });
      }
      this.cleanSince = null;
      return out;
    }
    this.silentSince = null;
    if (this.signal === 'off') mk({ key: 'signal', category: 'info', severity: 'low', title: 'Signal detected', text: 'Audio input has resumed.' });
    this.signal = 'on';
    if (a.insufficient) return out;

    const issues = (a.descriptors || []).filter((d) => d.kind === 'issue');
    const present = new Set(issues.map((d) => d.key));

    // ---- resolutions
    for (const key of Object.keys(this.since)) {
      if (present.has(key)) {
        // a gap longer than 1 s restarts the persistence timer (only continuous conditions are mentioned)
        if (this.absent[key] != null && !this.open[key] && t - this.absent[key] > 1) this.since[key] = t;
        delete this.absent[key];
        continue;
      }
      this.absent[key] ??= t;
      if (t - this.absent[key] >= 5) {
        delete this.since[key]; delete this.absent[key];
        if (this.open[key]) {
          const better = IMPROVED[key];
          mk({ key: `${key}-resolved`, category: 'good', severity: 'low', title: `${FRIENDLY[key] || key} no longer detected`,
            text: better ? `${cap(better)}.` : 'The condition is no longer measured.', status: 'resolved', resolves: this.open[key] });
          delete this.open[key];
          this.lastNonUrgent = t;
        }
      }
    }

    // ---- new issues (at most one per update, critical first)
    for (const d of issues) this.since[d.key] ??= t;
    const ready = issues.filter((d) => !this.open[d.key]
      && t - this.since[d.key] >= (d.severity === 'critical' ? 1 : this.persist)
      && t - (this.lastSaid[d.key] ?? -1e9) >= this.cooldown
      && !(OPPOSITES[d.key] || []).some((o) => this.open[o] || t - (this.lastSaid[o] ?? -1e9) < 30));
    const next = ready[0];
    if (next && (next.severity === 'critical' || t - this.lastNonUrgent >= 3)) {
      const c = mk({
        key: next.key, category: next.severity === 'critical' ? 'critical' : 'warn', urgent: next.severity === 'critical', severity: next.severity === 'critical' ? 'critical' : next.degree === 'strong' ? 'high' : next.degree === 'moderate' ? 'medium' : 'low',
        title: titleFor(next), text: next.observation, recommendation: this.mode === 'pro' ? next.recPro : next.rec,
        freq: next.freq ?? null, value: next.evidence, confidence: next.confidence, status: 'open',
      });
      this.open[next.key] = c.id;
      this.lastSaid[next.key] = t;
      if (!c.urgent) this.lastNonUrgent = t;
    }

    // ---- positive confirmation when nothing needs attention
    if (!issues.length && !(fb && fb.active.length)) {
      this.cleanSince ??= t;
      if (t - this.cleanSince >= 15 && t - this.lastPositive >= this.positiveInterval && t - this.lastNonUrgent >= 10) {
        mk({ key: 'positive', category: 'good', severity: 'low', title: a.summary.characteristic.replace(/\.$/, ''),
          text: a.voice ? 'Vocal clarity is satisfactory. No significant feedback detected.' : 'Tonal balance is appropriate for this profile. No significant feedback detected.',
          recommendation: 'No immediate adjustment recommended.' });
        this.lastPositive = t; this.lastNonUrgent = t;
      }
    } else this.cleanSince = null;

    // ---- profile suggestion when the material does not match the selected profile
    const c = a.content;
    if (c && c.confidence >= 0.6 && t - this.contentSaid > 180) {
      const p = a.profile;
      if (c.type === 'speech' && p.target !== 'speech' && !p.voice) {
        mk({ key: 'content', category: 'info', severity: 'low', title: 'Speech detected', text: `The "${p.name}" profile is selected.`, recommendation: 'Consider the Sermon, Public speaking or Conference profile for speech-focused advice.' });
        this.contentSaid = t;
      } else if (c.type === 'music' && p.target === 'speech' && p.id !== 'church') {
        mk({ key: 'content', category: 'info', severity: 'low', title: 'Music detected', text: `The "${p.name}" profile is selected.`, recommendation: 'Consider a music profile (Live band, Recorded music, Choir…) for music-focused advice.' });
        this.contentSaid = t;
      }
    }
    return out;
  }
}

function titleFor(d) {
  const deg = d.degree === 'slight' ? 'Slightly ' : d.degree === 'strong' ? 'Very ' : '';
  const f = d.freq ? ` — check ≈ ${hzLabel(d.freq)}` : '';
  if (d.key === 'distorted') return 'Clipping detected';
  if (d.key === 'hum') return `Electrical hum suspected (${d.freq} Hz series)`;
  if (['noisy', 'reverberant', 'unbalanced', 'overcompressed', 'weakPresence', 'plosive', 'phase'].includes(d.key)) return `${FRIENDLY[d.key]} detected`;
  if (d.key === 'imbalance') return `Stereo imbalance — ${d.consequence.replace('leaning to', 'leaning')}`;
  if (d.key === 'masking') return 'Music may be masking speech';
  return `${deg}${d.label.toLowerCase()}${f}`.replace(/^./, (m) => m.toUpperCase());
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
