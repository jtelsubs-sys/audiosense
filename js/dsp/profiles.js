// AudioSense listening profiles: what "good" means depends on the material.
// target       – reference spectral shape (features.TARGETS)
// voice        – material is primarily a voice (enables sibilance/nasal/vocal-clarity wording)
// tol          – extra dB tolerance per descriptor before it is reported (positive = more tolerant)
// off          – descriptors that are not reported for this profile
// reverbMax    – estimated decay time (s) above which "reverberant" is reported
// crestMin     – crest factor (dB) below which "over-compressed" is considered
// snrMin       – signal-to-noise ratio (dB) below which "noisy" is considered
// focus        – indicators weighted most for the overall estimate

export const PROFILES = [
  { id: 'general', name: 'General audio', target: 'music', voice: false, tol: {}, off: [], reverbMax: 1.6, crestMin: 8, snrMin: 25,
    focus: ['tonalBalance', 'midClarity', 'hfDetail', 'noise'] },
  { id: 'sermon', name: 'Sermon', target: 'speech', voice: true, tol: { boomy: 1 }, off: ['punchy', 'spacious'], reverbMax: 1.1, crestMin: 10, snrMin: 22,
    focus: ['vocalClarity', 'intelligibility', 'tonalBalance', 'noise'] },
  { id: 'speech', name: 'Public speaking', target: 'speech', voice: true, tol: {}, off: ['punchy', 'spacious'], reverbMax: 1.0, crestMin: 10, snrMin: 22,
    focus: ['vocalClarity', 'intelligibility', 'tonalBalance', 'noise'] },
  { id: 'church', name: 'Church service', target: 'speech', voice: true, tol: { boomy: 2, reverberant: 0 }, off: [], reverbMax: 1.5, crestMin: 9, snrMin: 22,
    focus: ['vocalClarity', 'intelligibility', 'tonalBalance', 'bassControl'] },
  { id: 'choir', name: 'Choir', target: 'music', voice: true, tol: { boomy: 1, harsh: 1 }, off: ['punchy'], reverbMax: 2.4, crestMin: 9, snrMin: 25,
    focus: ['tonalBalance', 'midClarity', 'hfDetail', 'dynamics'] },
  { id: 'solo', name: 'Solo singing', target: 'speech', voice: true, tol: { thin: 1, sibilant: 0 }, off: [], reverbMax: 1.8, crestMin: 9, snrMin: 25,
    focus: ['vocalClarity', 'tonalBalance', 'hfDetail', 'dynamics'] },
  { id: 'band', name: 'Live band', target: 'music', voice: false, tol: { boomy: 2 }, off: [], reverbMax: 1.6, crestMin: 8, snrMin: 20,
    focus: ['tonalBalance', 'bassControl', 'midClarity', 'hfDetail'] },
  { id: 'acoustic', name: 'Acoustic music', target: 'music', voice: false, tol: {}, off: [], reverbMax: 1.8, crestMin: 10, snrMin: 30,
    focus: ['tonalBalance', 'midClarity', 'hfDetail', 'dynamics'] },
  { id: 'bgm', name: 'Background music', target: 'music', voice: false, tol: { boomy: 1 }, off: ['overcompressed'], reverbMax: 2.0, crestMin: 6, snrMin: 18,
    focus: ['tonalBalance', 'bassControl', 'hfDetail'] },
  { id: 'concert', name: 'Concert', target: 'music', voice: false, tol: { boomy: 3, thin: -1 }, off: [], reverbMax: 1.8, crestMin: 8, snrMin: 20,
    focus: ['tonalBalance', 'bassControl', 'midClarity', 'dynamics'] },
  { id: 'podcast', name: 'Podcast', target: 'speech', voice: true, tol: { noisy: -2 }, off: ['punchy', 'spacious'], reverbMax: 0.6, crestMin: 9, snrMin: 35,
    focus: ['vocalClarity', 'noise', 'tonalBalance', 'consistency'] },
  { id: 'voiceover', name: 'Voice-over', target: 'speech', voice: true, tol: { noisy: -3 }, off: ['punchy', 'spacious'], reverbMax: 0.5, crestMin: 8, snrMin: 40,
    focus: ['vocalClarity', 'noise', 'tonalBalance', 'consistency'] },
  { id: 'commercial', name: 'Commercial', target: 'music', voice: false, tol: {}, off: ['overcompressed'], reverbMax: 1.2, crestMin: 5, snrMin: 30,
    focus: ['tonalBalance', 'vocalClarity', 'hfDetail'] },
  { id: 'cinema', name: 'Cinematic audio', target: 'cinema', voice: false, tol: { boomy: 4, dull: 1 }, off: ['punchy'], reverbMax: 2.5, crestMin: 7, snrMin: 25,
    focus: ['tonalBalance', 'dynamics', 'hfDetail', 'bassControl'], preserveDynamics: true },
  { id: 'recorded', name: 'Recorded music', target: 'music', voice: false, tol: { boomy: 1 }, off: [], reverbMax: 2.0, crestMin: 7, snrMin: 30,
    focus: ['tonalBalance', 'bassControl', 'midClarity', 'hfDetail'] },
  { id: 'conference', name: 'Conference', target: 'speech', voice: true, tol: {}, off: ['punchy', 'spacious'], reverbMax: 0.9, crestMin: 10, snrMin: 22,
    focus: ['vocalClarity', 'intelligibility', 'noise', 'consistency'] },
  { id: 'outdoor', name: 'Outdoor event', target: 'music', voice: false, tol: { noisy: 4, thin: 1 }, off: ['reverberant', 'spacious'], reverbMax: 9, crestMin: 8, snrMin: 15,
    focus: ['tonalBalance', 'vocalClarity', 'bassControl'] },
];

export function getProfile(id, custom = []) {
  return [...PROFILES, ...custom].find((p) => p.id === id) || PROFILES[0];
}

export const SPEECH_PROFILES = ['sermon', 'speech', 'church', 'conference', 'podcast', 'voiceover'];
export const MUSIC_PROFILES = ['band', 'acoustic', 'concert', 'recorded', 'bgm', 'choir'];
