// AudioSense — central live audio engine.
// Capture (Web Audio on WASAPI) → AudioWorklet forwards every sample → 8192-pt FFT every 2048 samples
// (≈ 43 ms, 75 % overlap) → DSP modules. Gap-free even when the window is minimised.
// All modules (dashboard, Smart Listening, RTA, feedback, live mode) read from this one engine,
// so analysis keeps running while the operator moves between screens. Nothing here is simulated:
// when there is no input, every display shows "no signal".

import { SoundAnalyzer } from '../dsp/analyzer.js';
import { FeedbackDetector } from '../dsp/feedback.js';
import { Commentator } from '../dsp/commentator.js';
import { biquadHighShelf, biquadHighPass } from '../dsp/loudness.js';
import { getProfile } from '../dsp/profiles.js';
import { FFT as FFTCalc, blackman, spectrumDb } from '../dsp/fft.js';
import { slimAssessment } from '../dsp/compare.js';
import { settings, onSetting, api } from './store.js';
import { calibrationFor } from './calibration.js';

const FFT = 8192;
const HOP = 2048;

class StreamLoudness {
  constructor(sr) {
    this.f = [biquadHighShelf(sr), biquadHighPass(sr)];
    this.s = [[0, 0, 0, 0], [0, 0, 0, 0]];
    this.segLen = Math.round(sr * 0.1); this.acc = 0; this.n = 0; this.seg = [];
  }
  push(x) {
    const [f1, f2] = this.f, [s1, s2] = this.s;
    for (let i = 0; i < x.length; i++) {
      let y = f1.b[0] * x[i] + f1.b[1] * s1[0] + f1.b[2] * s1[1] - f1.a[1] * s1[2] - f1.a[2] * s1[3];
      s1[1] = s1[0]; s1[0] = x[i]; s1[3] = s1[2]; s1[2] = y;
      const z = f2.b[0] * y + f2.b[1] * s2[0] + f2.b[2] * s2[1] - f2.a[1] * s2[2] - f2.a[2] * s2[3];
      s2[1] = s2[0]; s2[0] = y; s2[3] = s2[2]; s2[2] = z;
      this.acc += z * z;
      if (++this.n >= this.segLen) { this.seg.push(this.acc / this.n); this.acc = 0; this.n = 0; if (this.seg.length > 30) this.seg.shift(); }
    }
  }
  ms(count) { const s = this.seg.slice(-count); return s.length >= Math.min(count, 4) ? s.reduce((a, b) => a + b, 0) / s.length : null; }
}
const a_clip = (lv) => !!lv && lv.clip;
const lufs = (ms) => (ms == null ? null : -0.691 + 10 * Math.log10(ms || 1e-20));

class AudioEngine extends EventTarget {
  constructor() {
    super();
    this.status = 'idle';   // idle | starting | running | reconnecting | error
    this.error = null;
    this.source = null;     // { kind, label, deviceId }
    this.comments = [];
    this.latest = { assessment: null, fb: null, level: null };
    this.feedbackHistory = [];
    this.stats = { tickMs: 0, tickMax: 0, lagMs: 0, ticks: 0 };
    this.analyzer = new SoundAnalyzer({ profile: settings.profile, sensitivity: settings.sensitivity, calibrationDb: null });
    this.detector = new FeedbackDetector({ sensitivity: settings.fbSensitivity });
    this.commentator = new Commentator(this.commentOpts());
    this.pausedComments = false;
    this.customProfiles = [];
    this.taps = new Set();   // raw-sample listeners (SPL meter, soundcheck): f(m, l, r, sampleRate)
    this.calibration = null;
    onSetting((k, v) => {
      if (k === 'profile') this.analyzer.setProfile(v);
      if (k === 'sensitivity') { this.analyzer.sensitivity = v; this.commentator.configure(this.commentOpts()); }
      if (k === 'fbSensitivity') this.detector.setSensitivity(v);
      if (k === 'cooldownS' || k === 'positiveIntervalS' || k === 'mode') this.commentator.configure(this.commentOpts());
      if (k === 'calibration' || k === 'calibrationDb' || k === 'channel') this.applyCalibration();
      if (k === 'rta') this.configureDisplay();
    });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { this.emit('devices'); if (this.status === 'reconnecting') this.tryReconnect(); });
  }

  applyCalibration() {
    this.calibration = this.source ? calibrationFor(this.source, settings.channel) : null;
    this.analyzer.calibrationDb = this.calibration?.offsetDb ?? null;
    this.emit('calibration', this.calibration);
  }

  commentOpts() { return { sensitivity: settings.sensitivity, cooldownS: settings.cooldownS, positiveIntervalS: settings.positiveIntervalS, mode: settings.mode }; }
  setCustomProfiles(list) { this.customProfiles = list; this.analyzer.customProfiles = list; this.analyzer.setProfile(settings.profile); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  get running() { return this.status === 'running'; }
  get sampleRate() { return this.ctx?.sampleRate; }

  async listDevices() {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput');
  }

  /** Ask for microphone permission so device names become visible. */
  async unlockDeviceNames() {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  }

  async start(opts = {}) {
    await this.stop(false);
    const kind = opts.kind || settings.sourceKind;
    this.setStatus('starting');
    try {
      const sr = Number(settings.sampleRate) || undefined;
      this.ctx = new AudioContext({ sampleRate: sr, latencyHint: 'interactive' });
      let node, label;
      if (kind === 'media') {
        node = this.ctx.createMediaElementSource(opts.element);
        node.connect(this.ctx.destination); // the operator hears the file; it is analysed at the same time
        label = opts.label.startsWith('Tutorial example') ? opts.label : `File: ${opts.label}`;
        opts.element.addEventListener('ended', this.onMediaEnded = () => this.emit('media-ended'));
      } else {
        this.stream = kind === 'system' ? await this.systemStream() : await this.deviceStream(settings.deviceId);
        const track = this.stream.getAudioTracks()[0];
        if (!track) throw new Error('The selected source did not provide any audio. For system audio, tick "Share system audio" when choosing the screen.');
        track.addEventListener('ended', () => this.onTrackEnded());
        node = this.ctx.createMediaStreamSource(this.stream);
        const st = track.getSettings();
        this.trackInfo = st;
        label = kind === 'system' ? 'Windows system audio' : track.label || settings.deviceLabel || 'Microphone';
      }
      this.source = { kind, label, deviceId: settings.deviceId };
      this.applyCalibration();
      this.resetAnalysis();
      await this.buildGraph(node, opts);
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      this.setStatus('running');
      await this.openSession();
    } catch (e) {
      await this.stop(false);
      this.error = friendlyError(e);
      this.setStatus('error');
      throw e;
    }
  }

  async deviceStream(deviceId) {
    const ch = settings.channel === 'mix' ? undefined : { ideal: 2 };
    return navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: ch, sampleRate: Number(settings.sampleRate) || undefined,
      },
    });
  }

  async systemStream() {
    // Chromium on Windows captures system audio (WASAPI loopback) through screen sharing with "Share system audio".
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include', selfBrowserSurface: 'exclude',
    });
    s.getVideoTracks().forEach((t) => t.stop()); // video is not used
    return s;
  }

  async buildGraph(node, opts) {
    const ctx = this.ctx;
    this.channels = this.trackInfo?.channelCount || (opts.kind === 'media' ? 2 : node.channelCount || 1);
    const ch = opts.kind === 'media' || this.channels < 2 ? 'mix' : settings.channel;
    // display path (RTA): mix or the selected channel
    this.mono = ctx.createGain();
    this.mono.channelCount = 1; this.mono.channelCountMode = 'explicit'; this.mono.channelInterpretation = 'speakers';
    if (ch !== 'mix') { this.splitter = ctx.createChannelSplitter(2); node.connect(this.splitter); this.splitter.connect(this.mono, Number(ch)); }
    else node.connect(this.mono);
    this.display = ctx.createAnalyser();
    this.mono.connect(this.display);
    this.configureDisplay();
    // analysis path: every sample through the capture worklet
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    this.cap = new AudioWorkletNode(ctx, 'audiosense-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { channel: ch },
    });
    node.connect(this.cap);
    this.sink = ctx.createGain(); this.sink.gain.value = 0; // keeps the worklet running; outputs silence
    this.cap.connect(this.sink).connect(ctx.destination);
    this.fft = new FFTCalc(FFT); this.win = blackman(FFT);
    this.ring = new Float32Array(FFT);
    this.spec = new Float32Array(FFT / 2);
    this.loud = [new StreamLoudness(ctx.sampleRate), new StreamLoudness(ctx.sampleRate)];
    this.peakHold = { db: -200, t: 0 };
    this.samples = 0; this.sinceHop = 0;
    this.acc = { peak: 0, sum: 0, n: 0, clip: false };
    this.st = { l2: 0, r2: 0, lr: 0 };
    this.cap.port.onmessage = (e) => this.onBlock(e.data);
  }

  configureDisplay() {
    if (!this.display) return;
    this.display.fftSize = settings.rta.fftSize;
    this.display.smoothingTimeConstant = settings.rta.smoothing;
    this.display.minDecibels = -140; this.display.maxDecibels = 0;
  }

  /** Record `seconds` of analysis into a fresh analyzer (so nothing from earlier audio leaks in). Resolves with the capture. */
  startCapture(seconds, label) {
    if (this.status !== 'running') return Promise.reject(new Error('Start listening first.'));
    this.cancelCapture();
    return new Promise((resolve, reject) => {
      const an = new SoundAnalyzer({ profile: settings.profile, sensitivity: settings.sensitivity, customProfiles: this.customProfiles || [] });
      this.capture = { an, label, seconds, t0: this.samples / this.ctx.sampleRate, lastAssess: -1e9, frames: [], assessments: [], feedback: 0, clip: false, profile: settings.profile, source: this.source?.label || '', resolve, reject };
    });
  }

  finishCapture() {
    const c = this.capture; if (!c) return;
    this.capture = null;
    c.resolve({ label: c.label, profile: c.profile, source: c.source, duration: c.seconds, frames: c.frames, assessments: c.assessments, feedback: c.feedback, clip: c.clip, time: Date.now() });
  }

  cancelCapture() {
    const c = this.capture; if (!c) return;
    this.capture = null;
    c.reject(new Error('Capture cancelled.'));
  }

  resetAnalysis() {
    this.analyzer.reset();
    this.detector.reset();
    this.commentator.reset();
    this.comments = [];
    this.latest = { assessment: null, fb: null, level: null };
    this.lastAssessT = -1;
    this.stats = { tickMs: 0, tickMax: 0, lagMs: 0, ticks: 0 };
  }

  /** One block of contiguous samples from the capture worklet. */
  onBlock({ m, l, r, frame }) {
    if (!this.ctx || this.status !== 'running') return;
    const p0 = performance.now(), sr = this.ctx.sampleRate, n = m.length;
    this.samples += n;
    const t = this.samples / sr;
    this.ring.copyWithin(0, n); this.ring.set(m, FFT - n);
    this.analyzer.pushSamples(t, m, sr);
    for (const f of this.taps) { try { f(m, l, r, sr); } catch (e) { console.error(e); } }
    if (this.capture) this.capture.an.pushSamples(t, m, sr);
    this.loud[0].push(l);
    if (this.channels > 1) this.loud[1].push(r);
    const a = this.acc, st = this.st;
    for (let i = 0; i < n; i++) {
      const v = m[i], av = v < 0 ? -v : v;
      if (av > a.peak) a.peak = av;
      a.sum += v * v;
      if (av >= 0.9995 || Math.abs(l[i]) >= 0.9995 || Math.abs(r[i]) >= 0.9995) a.clip = true;
      st.l2 += l[i] * l[i]; st.r2 += r[i] * r[i]; st.lr += l[i] * r[i];
    }
    a.n += n;
    this.stats.lagMs = this.stats.lagMs * 0.9 + Math.max(0, (this.ctx.currentTime - frame / sr) * 1000) * 0.1;
    this.sinceHop += n;
    if (this.sinceHop >= HOP) { this.sinceHop -= HOP; this.analysisFrame(t); }
    const ms = performance.now() - p0;
    this.stats.ticks++;
    this.stats.tickMs = this.stats.tickMs * 0.95 + ms * 0.05;
    this.stats.tickMax = Math.max(this.stats.tickMax * 0.999, ms);
  }

  analysisFrame(t) {
    const sr = this.ctx.sampleRate;
    spectrumDb(this.fft, this.ring, this.win, this.spec);
    this.analyzer.pushSpectrum(t, this.spec, sr, FFT, this.ring);
    const cap = this.capture;
    if (cap) {
      cap.an.pushSpectrum(t, this.spec, sr, FFT, this.ring);
      const f = cap.an.frames[cap.an.frames.length - 1];
      cap.frames.push({ t: t - cap.t0, rmsDb: f.rmsDb, peakDb: f.peakDb, thirds: f.thirds });
    }
    const fb = this.detector.process(this.spec, sr, FFT, t);

    // levels since the previous frame
    const a = this.acc;
    const peakDb = a.peak > 0 ? 20 * Math.log10(a.peak) : -200;
    const rmsDb = a.sum > 0 ? 10 * Math.log10(a.sum / a.n) : -200;
    if (a.clip) this.lastClip = t;
    this.acc = { peak: 0, sum: 0, n: 0, clip: false };
    if (peakDb >= this.peakHold.db || t - this.peakHold.t > 2) this.peakHold = { db: peakDb, t };

    // stereo (only with two live channels; a silent channel means a mono signal)
    const st = this.st;
    this.st = { l2: 0, r2: 0, lr: 0 };
    let stereo = null;
    this.monoish = false;
    if (this.channels > 1) {
      const oneSilent = Math.min(st.l2, st.r2) < 1e-7 * Math.max(st.l2, st.r2);
      this.monoish = oneSilent && st.l2 + st.r2 > 1e-10;
      if (st.l2 + st.r2 > 1e-10 && !oneSilent) {
        this.analyzer.pushStereo(t, st.l2, st.r2, st.lr);
        if (cap) cap.an.pushStereo(t, st.l2, st.r2, st.lr);
        const bal = 10 * Math.log10(st.r2 / st.l2), corr = st.lr / Math.sqrt(st.l2 * st.r2);
        const prev = this.latest.level?.stereo;
        stereo = { balanceDb: prev ? prev.balanceDb * 0.85 + bal * 0.15 : bal, correlation: prev ? prev.correlation * 0.85 + corr * 0.15 : corr };
      }
    }
    const msum = (k) => { const x = this.loud[0].ms(k); if (x == null) return null; return this.channels > 1 ? x + (this.loud[1].ms(k) ?? 0) : x; };
    this.latest.level = {
      t, peakDb, rmsDb, hold: this.peakHold.db, clip: this.lastClip != null && t - this.lastClip < 1.5,
      lufsM: lufs(msum(4)), lufsS: lufs(msum(30)), stereo, channels: this.channels, oneChannelSilent: this.monoish,
    };
    this.latest.fb = fb;
    for (const ev of fb.events) if (ev.type === 'start') { this.feedbackHistory.unshift({ time: Date.now(), ...ev.track }); if (cap) cap.feedback++; }
    if (cap) {
      if (a_clip(this.latest.level)) cap.clip = true;
      if (t - cap.lastAssess >= 0.5) {
        cap.assessments.push(slimAssessment(cap.an.assess({ hum: fb.hum, feedbackActive: fb.active.length > 0, feedbackFreqs: fb.active.map((x) => x.freq), mode: settings.mode })));
        cap.lastAssess = t;
      }
      const el = t - cap.t0;
      this.emit('capture', { progress: Math.min(1, el / cap.seconds), elapsed: el });
      if (el >= cap.seconds) this.finishCapture();
    }

    let as = null;
    if (t - this.lastAssessT >= 0.5) {
      as = this.analyzer.assess({ hum: fb.hum, feedbackActive: fb.active.length > 0, feedbackFreqs: fb.active.map((x) => x.freq), mode: settings.mode });
      this.latest.assessment = as;
      this.lastAssessT = t;
      this.emit('assessment', as);
    }
    const fresh = this.commentator.update(as, t, fb);
    if (fresh.length) {
      for (const c of fresh) {
        c.time = Date.now();
        if (c.resolves) { const o = this.comments.find((x) => x.id === c.resolves); if (o) o.status = 'resolved'; }
        this.comments.unshift(c);
        this.pendingComments.push(c);
      }
      if (this.comments.length > 800) this.comments.length = 800;
      this.emit('comments', fresh);
    }
    this.emit('frame', this.latest);
  }

  /** Copy of the display analyser spectrum (dB per bin) for the RTA. */
  displaySpectrum(buf) {
    if (!this.display) return null;
    if (!buf || buf.length !== this.display.frequencyBinCount) buf = new Float32Array(this.display.frequencyBinCount);
    this.display.getFloatFrequencyData(buf);
    return buf;
  }
  waveform(buf) {
    if (!this.ring) return null;
    buf.set(this.ring.subarray(this.ring.length - buf.length));
    return buf;
  }

  onTrackEnded() {
    if (this.status !== 'running') return;
    this.error = 'The audio input was disconnected. AudioSense will reconnect automatically when it is available again.';
    this.setStatus('reconnecting');
    this.reconnectTimer = setInterval(() => this.tryReconnect(), 2500);
  }

  async tryReconnect() {
    if (this.status !== 'reconnecting' || this.reconnecting) return;
    this.reconnecting = true;
    try {
      const devs = await this.listDevices();
      if (this.source?.kind === 'device' && settings.deviceId && !devs.some((d) => d.deviceId === settings.deviceId)) return;
      const keep = this.sessionId;
      clearInterval(this.reconnectTimer);
      await this.start({ kind: this.source?.kind, resumeSession: keep });
    } catch { /* still unavailable */ } finally { this.reconnecting = false; }
  }

  async stop(final = true) {
    if (final) clearInterval(this.reconnectTimer);
    if (this.cap) { this.cap.port.onmessage = null; this.cap.disconnect(); this.cap = null; }
    if (this.capture) { const c = this.capture; this.capture = null; c.reject(new Error('Listening stopped during the capture.')); }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx) { try { await this.ctx.close(); } catch { /* already closed */ } }
    this.ctx = null; this.display = null;
    if (final) {
      await this.closeSession();
      this.setStatus('idle');
    }
  }

  setStatus(s) { this.status = s; if (s === 'running') this.error = null; this.emit('status', s); }

  // ---------------------------------------------------------------- sessions
  async openSession() {
    this.pendingComments = [];
    if (this.sessionId) return; // reconnect keeps the session
    const prof = getProfile(settings.profile, this.customProfiles);
    try {
      const s = await api('POST', '/api/sessions', {
        name: settings.eventName || `Session ${new Date().toLocaleString()}`, venue: settings.venue || '',
        started: Date.now(), source: this.source.label, sourceKind: this.source.kind, profile: prof.id, profileName: prof.name,
        sampleRate: this.ctx?.sampleRate, mode: settings.mode,
      });
      this.sessionId = s.id;
      this.flushTimer = setInterval(() => this.flush(), 5000);
    } catch { this.sessionId = null; }
    this.emit('session', this.sessionId);
  }

  async flush() {
    if (!this.sessionId || !this.pendingComments?.length) return;
    const batch = this.pendingComments.splice(0);
    try { await api('POST', `/api/sessions/${this.sessionId}/comments`, batch); } catch { this.pendingComments.unshift(...batch); }
  }

  async closeSession() {
    clearInterval(this.flushTimer);
    if (!this.sessionId) return;
    await this.flush();
    const id = this.sessionId;
    this.sessionId = null;
    const counts = {};
    for (const c of this.comments) counts[c.category] = (counts[c.category] || 0) + 1;
    try {
      await api('PUT', `/api/sessions/${id}`, {
        ended: Date.now(), summary: { counts, feedback: this.detector.historyList().map((h) => ({ freq: h.freq, band: h.band, count: h.count })), lastCharacteristic: this.latest.assessment?.summary?.characteristic || null },
      });
    } catch { /* server unavailable */ }
    this.emit('session', null);
  }

  async setBookmark(c, on) {
    c.bookmarked = on;
    this.emit('comments', []);
    try { await api('PUT', `/api/comments/${c.id}`, { bookmarked: on ? 1 : 0 }); } catch { /* the comment may not be flushed yet */ c._bookmarkPending = true; }
  }
}

function friendlyError(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError') return 'Permission to use the audio input was denied. Allow microphone access for AudioSense (the padlock icon in the window address area) and try again.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'The selected audio input is not available. It may be unplugged, or it does not support the chosen sample rate/channels.';
  if (n === 'NotReadableError') return 'Windows could not open the audio input — another application may be using it exclusively.';
  if (n === 'AbortError') return 'Starting the audio input was cancelled.';
  return e?.message || String(e);
}

export const engine = new AudioEngine();
