// Microphone calibration record. A calibration belongs to ONE input device + channel (and the gain it was made
// with — AudioSense cannot see interface gain knobs, so the operator is reminded). Levels are shown as dB SPL
// only when the active input matches the calibrated one.
import { settings, setSetting } from './store.js';
import { calCorrection } from '../dsp/spl.js';

/** The calibration that applies to `source` (engine.source-like {kind, deviceId}) and channel, or null.
 *  A record may hold only a frequency-response file (offsetDb null): then levels stay dBFS. */
export function calibrationFor(source, channel = settings.channel) {
  const c = settings.calibration;
  if (c && (c.offsetDb != null || c.file)) {
    if (source?.kind && source.kind !== 'device') return null;
    if ((c.deviceId || '') !== (source?.deviceId || '')) return null;
    if ((c.channel ?? 'mix') !== (channel ?? 'mix')) return null;
    return c;
  }
  // value entered in Settings before Phase 4 (not tied to a device)
  if (!c && settings.calibrationDb != null) return { offsetDb: settings.calibrationDb, method: 'manual', legacy: true };
  return null;
}

export function saveCalibration(c) {
  setSetting('calibration', c);
  setSetting('calibrationDb', c?.offsetDb ?? null);
}

export function correctionFor(c) { return c?.file?.points?.length ? calCorrection(c.file.points) : null; }

export const METHOD = { calibrator: 'acoustic calibrator', reference: 'reference sound level meter', manual: 'manually entered offset' };
