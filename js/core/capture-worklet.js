// AudioSense capture processor (runs on the real-time audio thread).
// Forwards every input sample to the main thread in 1024-frame blocks — analysis no longer depends on
// window timers, so nothing is skipped when the window is in the background or minimised.
// m = analysis signal (mix or the selected channel), l / r = the two input channels.

const BLOCK = 1024;

class AudioSenseCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channel = (options.processorOptions && options.processorOptions.channel) || 'mix';
    this.port.onmessage = (e) => { if (e.data && e.data.channel != null) this.channel = e.data.channel; };
    this.alloc();
  }

  alloc() {
    this.m = new Float32Array(BLOCK); this.l = new Float32Array(BLOCK); this.r = new Float32Array(BLOCK);
    this.i = 0;
  }

  process(inputs) {
    const inp = inputs[0] || [];
    const L = inp[0], R = inp[1] || inp[0];
    const len = L ? L.length : 128;
    const ch = this.channel;
    for (let k = 0; k < len; k++) {
      const l = L ? L[k] : 0, r = R ? R[k] : 0;
      this.l[this.i] = l; this.r[this.i] = r;
      this.m[this.i] = ch === '0' ? l : ch === '1' ? r : 0.5 * (l + r);
      if (++this.i >= BLOCK) {
        this.port.postMessage({ m: this.m, l: this.l, r: this.r, frame: currentFrame + k + 1 }, [this.m.buffer, this.l.buffer, this.r.buffer]);
        this.alloc();
      }
    }
    return true;
  }
}

registerProcessor('audiosense-capture', AudioSenseCapture);
