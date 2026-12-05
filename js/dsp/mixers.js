// AudioSense — mixer instructions.
// AudioSense ships NO model-specific menu paths: they differ between models and firmware versions, and an
// unverified path is worse than none. Two sources only:
//   1. the operator's own notes for their mixer (entered and verified by them), shown as "your notes";
//   2. generic steps for digital or analogue mixers, clearly labelled as general guidance.

export const TASKS = [
  ['peq', 'Narrow EQ cut (feedback / resonance)'],
  ['geq', 'Graphic EQ cut'],
  ['hpf', 'High-pass filter (low cut)'],
  ['gain', 'Set input gain'],
  ['mute', 'Mute / unmute a channel'],
  ['monitor', 'Change a monitor (aux) send'],
  ['polarity', 'Invert polarity ("phase")'],
  ['delay', 'Set output delay (delay speakers / subs)'],
  ['comp', 'Compressor on a channel'],
];

const GENERIC = {
  digital: {
    peq: ['Select the channel (or the output) where the problem is.', 'Open its parametric EQ (PEQ) page and choose a free band.', 'Set the band’s frequency to the frequency AudioSense reported, a narrow width (Q about 8–10), and gain −3 dB.', 'Listen; deepen in small steps only if it is still ringing.'],
    geq: ['Open the graphic EQ inserted on the affected output (main or monitor mix).', 'Pull the fader of the band AudioSense named down by about 3 dB.', 'Check the result at normal level before cutting further.'],
    hpf: ['Select the channel.', 'Switch on its high-pass / low-cut filter (often on the EQ or input page).', 'For speech start around 80–120 Hz; raise it until the voice starts to sound thin, then back off a little.'],
    gain: ['Select the channel and watch its input meter.', 'Have the person speak/sing at full performance level.', 'Adjust the input gain/trim (not the fader) for healthy peaks with headroom left; keep the channel fader near its unity mark.'],
    mute: ['Press the channel’s Mute (or On) button. A lit Mute usually means muted, a lit On usually means unmuted — check your mixer’s convention.'],
    monitor: ['Select the monitor mix (aux/bus) on the mixer, or use “sends on faders”.', 'Lower the send of the channel that rings or is too loud by a few dB.'],
    polarity: ['Select the channel or output.', 'Find the polarity / phase-invert (Ø) switch, usually on the input or config page, and switch it.', 'Compare by listening or by measuring before/after — keep the setting that sounds fuller.'],
    delay: ['Select the output that feeds the speaker (e.g. the delay-speaker bus or matrix).', 'Open its output delay setting and enter the time in milliseconds.', 'Verify by measuring arrivals (Source vs. Speaker) or by listening between the two speakers.'],
    comp: ['Select the channel and open its dynamics/compressor page.', 'Start gentle: ratio 2:1–3:1, threshold so that 3–6 dB of gain reduction shows on loud passages, medium attack and release.', 'Add make-up gain only to match the level heard with the compressor bypassed.'],
  },
  analog: {
    peq: ['Use the channel’s sweepable mid EQ: set its frequency knob to the reported frequency and turn the mid gain down a little.', 'A channel EQ is broad — for narrow feedback cuts an outboard parametric or graphic EQ inserted on the output works better.'],
    geq: ['Use the graphic EQ inserted on the main or monitor output (outboard or built-in).', 'Pull the band AudioSense named down by about 3 dB.'],
    hpf: ['Press the channel’s low-cut / high-pass button (often 75–100 Hz, fixed).'],
    gain: ['Turn the channel fader to its unity (0) mark and the gain/trim knob down.', 'While the person speaks/sings at full level, raise the gain until the peak/clip LED flashes only rarely, then back off slightly (or use PFL/solo with the main meters).'],
    mute: ['Press the channel’s Mute button (or switch it off with its On button, depending on the mixer).'],
    monitor: ['Turn down the channel’s aux knob that feeds the monitor (check whether that aux is pre- or post-fader).'],
    polarity: ['Few analogue channels have a polarity switch. If yours has none, use a polarity-reversing adapter on the cable or the speaker processor’s polarity setting.'],
    delay: ['Analogue mixers have no output delay — set it on the speaker processor / DSP or in the powered speaker’s settings if available.'],
    comp: ['Use the channel compressor (one-knob or full) or an outboard compressor on the channel insert. Start gentle and compare with it bypassed.'],
  },
};

/** Instructions for a task. profile = { brand, model, kind: 'digital'|'analog', notes: { task: text } } */
export function instructions(task, profile) {
  const name = TASKS.find((t) => t[0] === task)?.[1] || task;
  const own = profile?.notes?.[task]?.trim();
  const kind = profile?.kind === 'analog' ? 'analog' : 'digital';
  const mixer = [profile?.brand, profile?.model].filter(Boolean).join(' ');
  if (own) return { task, name, source: 'yours', mixer, steps: own.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), note: `Your own notes for ${mixer || 'your mixer'}.` };
  return { task, name, source: 'generic', mixer, steps: GENERIC[kind][task] || [], note: `General steps for ${kind === 'analog' ? 'analogue' : 'digital'} mixers — button and menu names differ per model${mixer ? ` (AudioSense has no verified menu path for ${mixer}; add your own in Mixer)` : ''}.` };
}
