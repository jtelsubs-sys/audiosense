// AudioSense settings + local API client (SQLite via server.py). Settings are cached in localStorage
// so the interface paints instantly; the database is the source of truth.

export const DEFAULTS = {
  theme: 'dark',            // dark | light | system
  mode: 'beginner',         // beginner | pro
  profile: 'general',
  sensitivity: 'medium',    // comment + classification sensitivity
  fbSensitivity: 'medium',  // feedback detector sensitivity
  cooldownS: 45,
  positiveIntervalS: 120,
  sourceKind: 'device',     // device | system
  deviceId: '',
  deviceLabel: '',
  sampleRate: '',
  channel: 'mix',
  calibrationDb: null,      // dB SPL = dBFS + calibrationDb (only for a calibrated measurement mic)
  calibration: null,        // { offsetDb, method, deviceId, deviceLabel, channel, date, file } — see core/calibration.js
  eventName: '',
  venue: '',
  assistantDetail: 'quick', // quick | detailed
  mixerProfile: null,       // { brand, model, kind: 'digital'|'analog', notes: { task: text } } — see dsp/mixers.js
  mixerConn: null,          // { type, host } last read-only monitoring target (never used to send changes)
  rta: { fftSize: 8192, smoothing: 0.6, view: 'fft', avg: 4, peakHold: true, fps: 30, dbMin: -110, dbMax: 0 },
  livePanels: { feedback: true, spectrum: true, sound: true, comments: true, level: true },
  liveOrder: null,          // { left: [panel keys], right: [...] } — Live Production Mode layout (null = default)
};

const listeners = new Set();
export const settings = load();

function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('audiosense.settings') || '{}'); } catch { /* ignore */ }
  return deepMerge(structuredClone(DEFAULTS), s);
}

function deepMerge(a, b) {
  for (const [k, v] of Object.entries(b || {})) a[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? deepMerge(a[k], v) : v;
  return a;
}

let saveTimer = null;
export function setSetting(key, value) {
  settings[key] = value;
  localStorage.setItem('audiosense.settings', JSON.stringify(settings));
  if (key === 'theme') { localStorage.setItem('audiosense.theme', value); applyTheme(); }
  for (const f of listeners) f(key, value);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api('PUT', '/api/settings', settings).catch(() => {}), 400);
}
export function onSetting(f) { listeners.add(f); return () => listeners.delete(f); }

export async function syncSettings() {
  try {
    const remote = await api('GET', '/api/settings');
    if (remote && Object.keys(remote).length) {
      deepMerge(settings, remote);
      localStorage.setItem('audiosense.settings', JSON.stringify(settings));
      localStorage.setItem('audiosense.theme', settings.theme);
    }
  } catch { /* offline: keep local cache */ }
  applyTheme();
}

export function applyTheme() {
  let t = settings.theme;
  if (t === 'system') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

export async function api(method, url, body) {
  // Phone version: the same calls are answered by the phone's own database (web/phone/localdb.js).
  if (globalThis.__audiosenseLocalApi) return globalThis.__audiosenseLocalApi(method, url, body ? JSON.parse(JSON.stringify(body)) : body);
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { let msg = null; try { msg = (await r.json()).error; } catch { /* not JSON */ } throw new Error(msg || `${method} ${url} → ${r.status}`); }
  return r.json();
}
