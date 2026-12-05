// AudioSense — Audio Engineering Assistant (rule-based, local, pure).
// Answers come from fixed engineering rules plus the CURRENT measured context (live assessment, feedback,
// calibration, venue history, last soundcheck, read-only mixer state). Measured facts are labelled as such;
// when AudioSense is not listening the answer says it is general advice. No language model, nothing leaves
// this computer. Unknown questions get an honest "no rule for that yet".

import { delayMs, wavelength, speedOfSound, inverseSquare } from './acoustics.js';
import { hzLabel } from './features.js';
import { instructions } from './mixers.js';

const num = '(\\d+(?:[.,]\\d+)?)';
const toNum = (s) => Number(String(s).replace(',', '.'));
const FT = 0.3048;

function distances(q) {
  const out = [];
  const re = new RegExp(`${num}\\s*(m|metres?|meters?|ft|feet|foot|')\\b`, 'gi');
  let m;
  while ((m = re.exec(q))) out.push(toNum(m[1]) * (/^(ft|feet|foot|')$/i.test(m[2]) ? FT : 1));
  return out;
}
function freqs(q) {
  const out = [];
  const re = new RegExp(`${num}\\s*(k?hz|k)\\b`, 'gi');
  let m;
  while ((m = re.exec(q))) out.push(toNum(m[1]) * (/^k/i.test(m[2]) ? 1000 : 1));
  return out;
}
const issueOf = (ctx, ...keys) => ctx.assessment?.descriptors?.find((d) => d.kind === 'issue' && keys.includes(d.key));
const notListening = (ctx) => (ctx.listening ? null : 'AudioSense is not listening right now, so this is general advice, not based on a measurement.');
const mix = (ctx, task) => { const i = instructions(task, ctx.mixerProfile); return { ...i, text: `${i.source === 'yours' ? 'Your notes' : 'General steps'}: ${i.steps.join(' ')}` }; };

const TONE = {
  muddy: { keys: ['muddy', 'boxy'], re: /mudd|muffl|woolly|wooly|cloudy|low.?mid/, name: 'muddiness', range: '200–500 Hz', fix: 'a gentle cut (−2 to −4 dB, wide Q) around 250–400 Hz on the affected source, and a high-pass filter on voices', why: 'Too much low-mid energy masks the consonants that make speech intelligible. Common causes: microphone too close (proximity effect), many open mics, room build-up.' },
  boomy: { keys: ['boomy'], re: /boom|too much bass|bassy|rumbl/, name: 'boom', range: '60–150 Hz', fix: 'a high-pass filter on voices (80–120 Hz) and a small cut around 80–150 Hz; check subwoofer level', why: 'Excess low frequencies make sound boomy and use up amplifier headroom. Room modes and speakers near walls or corners add bass.' },
  harsh: { keys: ['harsh', 'piercing'], re: /harsh|shrill|piercing|painful|edgy|tinny/, name: 'harshness', range: '2–5 kHz', fix: 'a small cut (−2 to −3 dB) around 2.5–4 kHz, or check that a speaker is not aimed straight at listeners close by', why: 'The ear is most sensitive at 2–5 kHz; a little too much there quickly becomes tiring.' },
  sibilant: { keys: ['sibilant'], re: /sibil|\besses\b|harsh s\b|\bs.sounds|\bs'?s are/, name: 'sibilance', range: '5–9 kHz', fix: 'a de-esser or a narrow cut around 5–8 kHz on the vocal channel; a slightly off-axis microphone angle also helps', why: 'Sibilance is exaggerated "s" and "sh" sounds, often from bright condenser mics or a presence boost.' },
  thin: { keys: ['thin'], re: /\bthin\b|weak|no body|lacks? (warmth|body)/, name: 'thinness', range: '100–300 Hz', fix: 'less high-pass filtering, the talker a little closer to the mic, or a small lift around 150–250 Hz', why: 'A thin sound lacks low-mid body — often from an aggressive low cut or a talker far from the microphone.' },
  dull: { keys: ['dull', 'muffled', 'weakPresence'], re: /\bdull|dark|no clarity|unclear|can.?t understand|intelligib/, name: 'lack of clarity', range: '2–8 kHz', fix: 'check microphone position and speaker aim first; then a small presence lift (2–4 kHz) and less low-mid', why: 'Clarity comes from 2–4 kHz consonants; reverberant rooms and off-axis listening reduce it.' },
};

const RULES = [
  { id: 'help', re: /^\s*(hi|hello|hey|help)\b|what can you (do|answer)|how do(es)? (you|this) work/, fn: help },
  { id: 'mixerChannels', re: /(which|what) channels?|channels? (are )?(open|on|up|live)|mixer (status|state)|what.?s (on|up) (on )?the (mixer|desk)/, fn: mixerChannels },
  { id: 'feedback', re: /feedback|howl|squeal|ringing|\bring(s|ing)?\b|whistl/, fn: feedbackAns },
  { id: 'delay', re: /\bdelay\b|time.?align|alignment/, fn: delayAns },
  { id: 'wavelength', re: /wave.?length/, fn: wavelengthAns },
  { id: 'distanceLevel', re: /(quieter|louder|drop|lose|loss).*(distance|\d+\s*(m|ft|feet))|inverse square/, fn: distanceAns },
  { id: 'hum', re: /\bhum(s|ming)?\b|\bbuzz|\bground(ing|ed)?\b|\bearth(ing|ed)?\b|ground loop/, fn: humAns },
  { id: 'noise', re: /\bnois(e|y)|\bhiss(ing|y)?\b/, fn: noiseAns },
  { id: 'gain', re: /\bgain\b|\bclip|distort|overload|red light|headroom/, fn: gainAns },
  { id: 'loud', re: /how loud|too loud|\bspl\b|db\(?a|volume|level|hearing/, fn: loudAns },
  { id: 'reverb', re: /reverb|echo|rt ?60|boomy room|room (sounds|acoustic)/, fn: reverbAns },
  { id: 'polarity', re: /polarity|phase|cancell?/, fn: polarityAns },
  { id: 'monitor', re: /monitor|wedge|in.?ear|foldback/, fn: monitorAns },
  { id: 'mic', re: /mic(rophone)? (position|placement|technique|distance)|proximity|how close/, fn: micAns },
  { id: 'comp', re: /compress|limiter|dynamics/, fn: compAns },
  { id: 'hpf', re: /high.?pass|low.?cut|\bhpf\b/, fn: hpfAns },
  { id: 'calibration', re: /calibrat/, fn: calAns },
  { id: 'soundcheck', re: /sound.?check/, fn: soundcheckAns },
  { id: 'venue', re: /last time|previous(ly)?|history|this venue|before here/, fn: venueAns },
  { id: 'coverage', re: /speaker (placement|position)|where (should|do) .*speakers?|coverage|place .*speakers?/, fn: coverageAns },
  { id: 'tone', re: new RegExp(Object.values(TONE).map((t) => t.re.source).join('|')), fn: toneAns },
  { id: 'eq', re: /\beq\b|equali[sz]/, fn: eqAns },
  { id: 'status', re: /how (does|do|is) (it|this|the (sound|mix|voice|vocal))|sound(s)? (ok|good|right)|what.?s wrong|any (problems|issues)|status|how am i doing/, fn: statusAns },
];

/** Answer a question. ctx: see modules/assistant.js gatherContext(). Returns { intent, quick, detail[], facts[], links[] }. */
export function answer(question, ctx = {}) {
  const q = ` ${String(question || '').toLowerCase().replace(/[’']/g, "'").trim()} `;
  if (!q.trim()) return { intent: 'empty', quick: 'Type or say a question, for example "Is there feedback?" or "How much delay for a speaker 18 m away?"', detail: [], facts: [], links: [] };
  for (const r of RULES) if (r.re.test(q)) { const a = r.fn(q, ctx); return { intent: r.id, facts: [], detail: [], links: [], ...a }; }
  return {
    intent: 'unknown',
    quick: 'I don’t have a rule for that question yet, and I won’t guess.',
    detail: ['Try asking about: feedback, how it sounds right now, muddy/harsh/boomy sound, gain, hum, delay times, levels, reverb, monitors, microphones, compression, polarity, calibration, the last soundcheck or this venue’s history.', 'AudioSense’s assistant is rule-based and works offline; it does not use a language model.'],
    facts: [], links: [],
  };
}

// ------------------------------------------------------------------------------------------- rules
function help() {
  return {
    quick: 'Ask me about what AudioSense hears right now, or a quick sound question — I answer from measurements and fixed engineering rules, offline.',
    detail: ['Examples: "How does it sound?", "Is there feedback?", "Why is the vocal muddy?", "Delay for a speaker 20 m away", "How loud is it?", "Which channels are open?" (with read-only mixer monitoring), "What happened here last time?".',
      'Choose Quick for 1–3 sentences or Detailed for the explanation. Measured values are marked as measured; everything else is general guidance.'],
  };
}

function statusAns(q, ctx) {
  const a = ctx.assessment;
  if (!ctx.listening) return { quick: 'AudioSense is not listening, so I can’t tell how it sounds. Press Start listening first.', detail: [] };
  if (!a || a.warming || a.insufficient) return { quick: 'Not enough sound has been analysed yet — keep the programme running for a few seconds and ask again.', detail: [] };
  const s = a.summary || {};
  const facts = [];
  if (a.level?.rmsDb != null) facts.push(`Level ${a.level.splDb != null ? `${a.level.splDb.toFixed(0)} dB SPL (calibrated)` : `${a.level.rmsDb.toFixed(0)} dBFS`} (measured)`);
  for (const i of (a.indicators || []).filter((x) => x.score != null).slice(0, 4)) facts.push(`${i.label}: ${i.score}/100 (AudioSense estimate)`);
  const fb = ctx.fbActive?.length ? [`Suspected feedback right now near ${ctx.fbActive.map((f) => hzLabel(f.freq)).join(', ')} — deal with that first.`] : [];
  return {
    quick: [fb[0], `${s.characteristic || ''} ${s.recommendation || ''}`.trim()].filter(Boolean).slice(0, 2).join(' '),
    detail: [s.observation, s.explanation].filter(Boolean),
    facts,
  };
}

function feedbackAns(q, ctx) {
  const act = ctx.fbActive || [], hist = ctx.fbHistory || [];
  const steps = mix(ctx, 'peq');
  const chans = openChannels(ctx);
  const base = ['Immediate: lower the microphone channel or monitor send that rings — a few dB is usually enough.', 'Prevention: keep microphones behind the main speakers and out of the monitors’ main axis; talk closer to the microphone instead of adding gain.', 'Then a narrow cut (about −3 dB, Q ≈ 10) at the ringing frequency on the affected channel or monitor mix. ' + steps.text];
  if (chans) base.push(chans);
  base.push('AudioSense cannot tell which microphone is ringing from one room microphone, and it never changes mixer settings itself.');
  if (act.length) {
    const f = act[0];
    return { quick: `Yes — suspected feedback near ${hzLabel(f.freq)} (nearest GEQ band ${hzLabel(f.band)}). Pull down the mic or monitor that rings, then consider a narrow −3 dB cut there.`, detail: base, facts: act.map((x) => `Active: ${hzLabel(x.freq)}, ${Math.round((x.confidence || 0) * 100)} % confidence (measured)`), links: [['Feedback Detector', '#feedback']] };
  }
  const nl = notListening(ctx);
  if (nl) return { quick: `${nl} Feedback is a ringing tone that builds up: lower the ringing mic or monitor first, then cut narrowly at its frequency.`, detail: base };
  return {
    quick: `No feedback detected right now.${hist.length ? ` Earlier in this session: ${hist.slice(0, 3).map((h) => hzLabel(h.freq)).join(', ')} — watch those if you raise gain.` : ''}`,
    detail: base, facts: hist.slice(0, 5).map((h) => `Earlier: ${hzLabel(h.freq)} × ${h.count || 1} (measured this session)`), links: [['Feedback Detector', '#feedback']],
  };
}

function delayAns(q, ctx) {
  const d = distances(q), t = ctx.tempC ?? 20, c = speedOfSound(t);
  const steps = mix(ctx, 'delay');
  if (d.length >= 2) {
    const diff = Math.abs(d[0] - d[1]), ms = delayMs(diff, t);
    return { quick: `The path difference is ${diff.toFixed(1)} m → ${ms.toFixed(1)} ms at ${t} °C. For a delay speaker, start around ${(ms + 10).toFixed(0)} ms (the extra ≈ 10 ms keeps the sound seeming to come from the stage), then verify by measuring.`, detail: [`Speed of sound ${c.toFixed(1)} m/s; delay = distance ÷ speed.`, steps.text], links: [['Audio Calculators', '#calculators'], ['Source vs. Speaker', '#dual']] };
  }
  if (d.length === 1) {
    const ms = delayMs(d[0], t);
    return { quick: `${d[0].toFixed(1)} m of sound travel takes ${ms.toFixed(1)} ms at ${t} °C. If that is the distance between the main and a delay speaker (measured along the listener’s path), start around ${(ms + 10).toFixed(0)} ms and verify by measuring.`, detail: [`Speed of sound ${c.toFixed(1)} m/s; about 2.9 ms per metre (0.9 ms per foot).`, 'Measure the difference in distance from a listener to the main speaker and to the delay speaker — not the speakers’ distance from each other unless they line up with the listener.', steps.text], links: [['Audio Calculators', '#calculators'], ['Source vs. Speaker', '#dual']] };
  }
  return { quick: 'Delay speakers are delayed by the extra distance the main speakers’ sound travels (≈ 2.9 ms per metre) plus about 10 ms. Tell me the distance, e.g. "delay for 18 m".', detail: ['Subwoofers and mains are aligned the same way at the crossover — measure with Source vs. Speaker, or compare polarity/delay settings by measuring the sum (Soundcheck step 9).', steps.text], links: [['Source vs. Speaker', '#dual']] };
}

function wavelengthAns(q, ctx) {
  const f = freqs(q)[0];
  if (!f) return { quick: 'Wavelength = speed of sound ÷ frequency: about 3.4 m at 100 Hz, 34 cm at 1 kHz, 3.4 cm at 10 kHz. Tell me a frequency for an exact value.', detail: [] };
  const w = wavelength(f, ctx.tempC ?? 20);
  return { quick: `At ${hzLabel(f)} the wavelength is ${w >= 1 ? `${w.toFixed(2)} m` : `${(w * 100).toFixed(1)} cm`} (${ctx.tempC ?? 20} °C).`, detail: ['Long wavelengths (bass) bend around obstacles and are hard to absorb; short ones (treble) are easily blocked and beamed.'] };
}

function distanceAns(q) {
  const d = distances(q);
  if (d.length >= 2) {
    const db = inverseSquare(d[0], d[1]);
    return { quick: `From ${d[0]} m to ${d[1]} m the direct sound changes by ${db.toFixed(1)} dB (inverse-square law, free field).`, detail: ['Indoors, reflections (the reverberant field) make the real drop smaller beyond the critical distance.', 'Every doubling of distance = −6 dB for the direct sound.'] };
  }
  return { quick: 'Direct sound drops 6 dB every time the distance doubles (inverse-square law). Give me two distances, e.g. "how much quieter at 20 m than 5 m".', detail: [] };
}

function humAns(q, ctx) {
  const h = issueOf(ctx, 'hum');
  const hum = ctx.hum || (h ? { base: h.freq, harmonics: (h.observation?.match(/harmonics ([\d, ]+)/)?.[1] || '').split(',').map((x) => x.trim()).filter(Boolean) } : null);
  return {
    quick: hum ? `Yes — mains hum is detected at ${hum.base} Hz with harmonics. Find the source by muting channels one at a time; fix with balanced cables or a DI/isolation transformer — never by removing the protective earth.` : 'Hum is usually a ground loop or an unbalanced connection. Mute sources one by one to find it, then use balanced cables or a DI box / audio isolation transformer. Never remove or defeat the protective earth (ground).',
    detail: ['Keep audio cables away from power cables and dimmers; cross them at right angles.', 'Power all audio equipment from the same circuit where possible.', 'A DI box’s "ground lift" disconnects only the AUDIO shield (pin 1) and is the safe way to break a ground loop — the mains earth must stay connected.'],
    facts: hum ? [`Hum ${hum.base} Hz, harmonics ${hum.harmonics?.join(', ')} (measured)`] : [],
  };
}

function gainAns(q, ctx) {
  const st = mix(ctx, 'gain');
  const clip = ctx.assessment?.level?.clipPct > 0.01 || issueOf(ctx, 'distorted');
  return {
    quick: clip ? 'AudioSense measured clipping/distortion. Lower the input gain of the loudest source (not the fader), and check the mixer’s channel and master meters for red.' : 'Set gain with the input trim while the person performs at full level: healthy peaks with headroom on the channel meter, faders near unity. Too little gain adds noise; too much distorts and invites feedback.',
    detail: [st.text, 'AudioSense hears the room or the mixer output — it cannot see individual channel meters.'],
    facts: clip ? ['Clipping/distortion detected (measured)'] : [],
  };
}

function loudAns(q, ctx) {
  const lv = ctx.assessment?.level;
  const facts = [];
  let quick;
  if (!ctx.listening || !lv) quick = 'AudioSense is not measuring right now. With a calibrated measurement microphone, the SPL Meter shows dB(A)/dB(C) in the room; without calibration levels are only relative (dBFS).';
  else if (lv.splDb != null) { quick = `About ${lv.splDb.toFixed(0)} dB SPL right now (calibrated measurement, unweighted short-term level). Use the SPL Meter for A-weighted Leq.`; facts.push(`${lv.splDb.toFixed(1)} dB SPL (measured, calibrated)`); }
  else { quick = `The input level is ${lv.rmsDb.toFixed(0)} dBFS — that is digital level, not room loudness, because this input isn’t calibrated.`; facts.push(`${lv.rmsDb.toFixed(1)} dBFS RMS (measured)`); }
  return { quick, detail: ['Long exposure to high levels damages hearing; many occupational guidelines use 85 dB(A) over 8 hours as a reference, with much shorter safe times at higher levels.', 'Speech is usually comfortable well below that; louder is not clearer — clarity comes from EQ, mic technique and speaker aim.'], facts, links: [['SPL Meter & Calibration', '#spl']] };
}

function reverbAns(q, ctx) {
  const rt = ctx.venueRt;
  const rv = issueOf(ctx, 'reverberant');
  return {
    facts: rv ? [`${rv.label}${rv.evidence ? ` — ${rv.evidence}` : ''} (measured now)`] : [],
    quick: rt ? `The last measured reverberation time here was about ${rt} — ${parseFloat(rt) > 1.4 ? 'long for speech: aim speakers at the audience, keep listeners close to a speaker (fills/delays) and avoid excess level.' : 'fine for most uses.'}` : 'Reverberant rooms blur speech. Aim speakers at the audience (not walls/ceiling), keep the mic close to the talker, avoid excess level, and use fills/delays so listeners stay close to a speaker. Measure the room with Source vs. Speaker → Room measurement.',
    detail: ['EQ can reduce the low-mid build-up a reverberant room adds, but it cannot remove reverberation.', 'Directional speakers and correct aim reduce the energy sent to reflective surfaces.'],
    links: [['Room measurement', '#dual']],
  };
}

function noiseAns(q, ctx) {
  const n = issueOf(ctx, 'noisy'), lv = ctx.assessment?.level;
  const facts = [];
  if (lv?.noiseFloorDb != null) facts.push(`Noise floor ${lv.noiseFloorDb.toFixed(0)} dBFS, signal-to-noise ≈ ${lv.snrDb.toFixed(0)} dB (measured in pauses)`);
  return {
    quick: n ? `AudioSense measures too much background noise for this programme (${n.evidence || 'low signal-to-noise'}). Raise the input gain at the source rather than the fader, and mute channels that are not in use.` : `${ctx.listening ? 'No excessive noise is measured right now.' : notListening(ctx)} Hiss usually comes from gain set too low early in the chain and made up later; unused open channels add noise too.`,
    detail: ['Set gain correctly at the first stage (mic preamp), keep faders near unity, mute or gate unused channels.', 'Hum and buzz (steady tones at 50/60 Hz multiples) are a different problem — ask me about hum.', mix(ctx, 'gain').text],
    facts,
  };
}

function polarityAns(q, ctx) {
  return {
    quick: issueOf(ctx, 'phase') ? 'AudioSense measured a possible phase/polarity problem between the two channels. Check cable wiring and any polarity switches, then compare by listening.' : 'Polarity problems make sources cancel — thin sound or missing bass where two speakers or mics overlap. Flip one polarity switch and keep the setting that sounds fuller (or measures louder in the overlap region).',
    detail: [mix(ctx, 'polarity').text, 'For subwoofer vs. mains use Soundcheck step 9 (mains / sub / both) — less level with both means cancellation.'],
  };
}

function monitorAns(q, ctx) {
  return {
    quick: 'Give each performer only what they need in their monitor, aim the wedge at their ears from behind the mic’s dead side (back of a cardioid), and raise levels slowly — monitors are the most common feedback source.',
    detail: [mix(ctx, 'monitor').text, 'Ring out monitors at the end of the soundcheck: raise slowly until a ring starts, cut narrowly at that frequency on the monitor’s EQ, back off a few dB.'],
    links: [['Soundcheck — Feedback & monitors', '#soundcheck']],
  };
}

function micAns() {
  return {
    quick: 'Keep speech mics about a hand-width (5–15 cm) from the mouth, aimed at the mouth, and behind the main speakers. Closer gives more level before feedback but more bass (proximity effect) and plosives.',
    detail: ['Cardioid mics reject sound from behind — place monitors there. Supercardioids reject best at about 125° off-axis.', 'Lapel/headset mics: same feedback rules; keep away from speakers.', 'Use a pop filter/windscreen outdoors or for plosive talkers.'],
  };
}

function compAns(q, ctx) {
  return { quick: 'For speech start gentle: about 3:1, threshold so 3–6 dB of gain reduction shows on loud words, medium attack/release. Over-compression sounds flat and raises feedback risk in quiet passages.', detail: [mix(ctx, 'comp').text], facts: issueOf(ctx, 'overcompressed') ? ['Over-compression detected (measured)'] : [] };
}

function hpfAns(q, ctx) {
  return { quick: 'Use a high-pass filter on every vocal and most instrument mics: start around 80–120 Hz for speech. It removes rumble, handling noise and muddiness without changing the voice much.', detail: [mix(ctx, 'hpf').text] };
}

function calAns(q, ctx) {
  return { quick: ctx.calibrated ? 'This input is calibrated — levels are shown in dB SPL. Recalibrate if you change the interface gain, microphone or cable.' : 'This input is not calibrated, so levels are dBFS. Calibrate a measurement microphone with an acoustic calibrator or a reference sound level meter on the SPL Meter & Calibration page.', detail: [], links: [['SPL Meter & Calibration', '#spl']] };
}

function soundcheckAns(q, ctx) {
  const s = ctx.soundcheck;
  return {
    quick: s ? `Last saved soundcheck "${s.name}" (${s.date}): ${s.verdict}` : 'No soundcheck has been saved yet. The Intelligent Soundcheck walks you through 13 steps, from safety to coverage, and saves a report.',
    detail: s ? ['Results are historical — conditions may have changed; re-check the key steps before the event.'] : [], links: [['Intelligent Soundcheck', '#soundcheck']],
  };
}

function venueAns(q, ctx) {
  const v = ctx.venue;
  if (!v) return { quick: 'No venue is selected. Type the venue name on the Dashboard (matching a venue in Venue Memory) to see what happened there before.', detail: [], links: [['Venue Memory', '#memory']] };
  if (!v.findings?.length) return { quick: `Nothing has been recorded for ${v.name} yet.`, detail: [], links: [['Venue Memory', '#memory']] };
  return { quick: `${v.findings[0]}${v.findings.length > 1 ? ` (+${v.findings.length - 1} more)` : ''}`, detail: [...v.findings.slice(1, 6), 'These are historical observations — verify them during this soundcheck.'], links: [['Venue Memory', '#memory']] };
}

function coverageAns() {
  return { quick: 'Speaker placement depends on the room: use the Venue Setup Planner — describe the room and it recommends positions, heights and aim, with a coverage map you can adjust.', detail: ['General rules: speakers in front of (downstage of) the microphones, aimed at the audience rather than walls, high enough to clear heads, and fills/delays for seats far away or outside the coverage.'], links: [['Venue Setup Planner', '#venue']] };
}

function toneAns(q, ctx) {
  const [key, t] = Object.entries(TONE).find(([, v]) => v.re.test(q));
  const d = issueOf(ctx, ...t.keys);
  const st = mix(ctx, 'peq');
  const measured = d ? `AudioSense currently measures ${d.label.toLowerCase()}${d.evidence ? ` (${d.evidence})` : ''}.` : ctx.listening ? `AudioSense does not currently measure ${t.name} in this programme.` : notListening(ctx);
  return {
    quick: `${measured} For ${t.name} (${t.range}) try ${t.fix}.`,
    detail: [t.why, 'Change one thing at a time and compare — Before / After does this level-matched.', st.text],
    facts: d ? [`${d.label} (measured${d.confidence ? `, ${Math.round(d.confidence * 100)} % confidence` : ''})`] : [],
    links: [['Before / After', '#compare']],
  };
}

function eqAns(q, ctx) {
  return { quick: 'Cut before you boost, use wide (low Q) cuts for tone and narrow (high Q) cuts only for feedback or resonances, and change one thing at a time. Ask me about a specific problem (muddy, harsh, boomy…) for a starting point.', detail: [mix(ctx, 'peq').text, mix(ctx, 'geq').text] };
}

function mixerChannels(q, ctx) {
  const m = ctx.mixer;
  if (!m?.connected) return { quick: 'No mixer is connected for read-only monitoring. Connect a supported mixer on the Mixer page (AudioSense only reads its state and never changes it).', detail: [], links: [['Mixer', '#mixer']] };
  if (m.stale) return { quick: 'The mixer has not answered for a few seconds — its state may be out of date. Check the network connection.', detail: [] };
  const open = (m.channels || []).filter((c) => c.on && c.faderDb != null && c.faderDb > -60);
  return {
    quick: open.length ? `${open.length} channel${open.length > 1 ? 's are' : ' is'} open: ${open.slice(0, 6).map((c) => `${c.n} ${c.name || ''}`.trim()).join(', ')}${open.length > 6 ? '…' : ''}.` : 'No input channels are open (unmuted with the fader up) on the mixer.',
    detail: open.map((c) => `Ch ${c.n}${c.name ? ` "${c.name}"` : ''}: fader ${c.faderDb > -90 ? `${c.faderDb.toFixed(1)} dB` : '−∞'} (read from the mixer)`), links: [['Mixer', '#mixer']],
  };
}

function openChannels(ctx) {
  const m = ctx.mixer;
  if (!m?.connected || m.stale) return null;
  const open = (m.channels || []).filter((c) => c.on && c.faderDb != null && c.faderDb > -40).sort((a, b) => b.faderDb - a.faderDb);
  if (!open.length) return null;
  return `Open channels on the mixer right now (read-only): ${open.slice(0, 5).map((c) => `${c.n}${c.name ? ` ${c.name}` : ''} (${c.faderDb.toFixed(0)} dB)`).join(', ')} — the ringing mic is likely one of these, but AudioSense cannot tell which.`;
}
