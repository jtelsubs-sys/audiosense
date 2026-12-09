// AudioSense phone version — runs entirely on the phone: its microphone, the same analysis engine as the PC,
// and the phone's own storage. No PC, no account, no server. Works offline once installed.
import './localdb.js'; // must come first: answers the /api/... calls on the phone
import { wipe } from './localdb.js';
import { h, clear, toast, FreqPlot, cssVar, dbfs, icon, LOGO, download } from './js/core/ui.js';
import { settings, setSetting, api, applyTheme } from './js/core/store.js';
import { engine } from './js/core/engine.js';
import { PROFILES } from './js/dsp/profiles.js';
import { hzExact } from './js/dsp/features.js';
import { bandText } from './js/dsp/feedback.js';
import { answer } from './js/dsp/assistant.js';
import { commentEl, verdictEl, indicatorsEl } from './js/modules/components.js';
import venuePlanner from './js/modules/venue.js';

const $ = (s) => document.querySelector(s);
const TABS = [['listen', 'Listen', 'ear'], ['analyzer', 'Analyzer', 'wave'], ['ask', 'Ask', 'chat'], ['sessions', 'Sessions', 'history'], ['plan', 'Plan', 'venue'], ['settings', 'Settings', 'settings']];
let current = null, wakeLock = null;

// ------------------------------------------------------------------------------------- shell
function shell() {
  $('#mark').innerHTML = LOGO;
  const nav = $('#tabs');
  for (const [id, label, ic] of TABS) nav.append(h('a', { href: `#${id}`, 'data-tab': id, html: `${icon(ic)}<span>${label}</span>` }));
  $('#listen-btn').onclick = toggle;
  engine.addEventListener('status', paintStatus);
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && engine.running) keepAwake(); });
  paintStatus();
  route();
}

function route() {
  const id = (location.hash || '#listen').slice(1);
  const tab = TABS.find((t) => t[0] === id) ? id : 'listen';
  current?.unmount?.();
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  const main = clear($('#main'));
  main.scrollTop = 0;
  current = PAGES[tab](main) || null;
}

async function toggle() {
  if (engine.running || engine.status === 'reconnecting') { await engine.stop(); releaseAwake(); return; }
  try { await engine.start({ kind: 'device' }); keepAwake(); } catch { toast(engine.error || 'Could not start the microphone.', 6000); }
}
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ } }
function releaseAwake() { try { wakeLock?.release(); } catch { /* ignore */ } wakeLock = null; }

function paintStatus() {
  const run = engine.running;
  $('#listen-btn').textContent = run ? 'Stop' : engine.status === 'starting' ? '…' : 'Start listening';
  $('#listen-btn').classList.toggle('stop', run);
  $('#dot').className = `dot ${run ? 'on' : engine.status === 'error' ? 'err' : ''}`;
}

// ------------------------------------------------------------------------------------- pages
const PAGES = {
  plan(root) { return venuePlanner.mount(root); },
  listen(root) {
    const prof = h('select', { onchange: (e) => setSetting('profile', e.target.value) }, ...PROFILES.map((p) => h('option', { value: p.id }, p.name)));
    prof.value = settings.profile;
    const fbBox = h('div.card'), verdict = h('div'), lvl = h('div.card'), inds = h('div'), feed = h('div.feed');
    const bar = h('i'), lvTxt = h('div.stat'), clip = h('span.chip.sev-critical.hidden', 'CLIP');
    lvl.append(h('h2', 'Input level', clip), lvTxt, h('div.mini-meter', { style: { width: '100%', height: '14px', marginTop: '8px' } }, bar));
    root.append(
      h('label.field', h('span', 'What are you listening to?'), prof),
      fbBox, verdict, lvl,
      h('div.card', h('h2', 'Comments'), feed),
      h('div.card', h('h2', 'Sound quality indicators', h('span.small.muted', ' — estimates')), inds),
      h('p.small.muted.pad', 'Uses this phone’s microphone. Phone microphones hear less deep bass than people do, so descriptions are relative to this phone. Keep the screen on while listening — most phones stop the microphone when the screen locks.'));
    let lastKey = '', raf = 0, lastSlow = 0;
    const slow = () => {
      const a = engine.running ? engine.latest.assessment : null, act = engine.running ? engine.latest.fb?.active || [] : [];
      const key = act.map((x) => x.id).join(',') + engine.status;
      if (key !== lastKey) {
        lastKey = key;
        clear(fbBox).append(h('h2', 'Feedback'));
        if (!act.length) fbBox.append(h('div.fb-big', { style: { color: engine.running ? 'var(--good)' : 'var(--muted)' } }, engine.running ? 'No feedback' : '—'));
        for (const x of act) fbBox.append(h('div.fb-big', { style: { color: 'var(--crit)' } }, hzExact(x.freq)), h('div.fb-rec', `GEQ ${bandText(x.band)} — lower the microphone or monitor that rings, then a narrow cut there.`));
        const last = engine.feedbackHistory[0];
        if (!act.length && last) fbBox.append(h('div.small.muted', `Last: ${hzExact(last.freq)}`));
      }
      clear(verdict).append(verdictEl(a));
      clear(inds).append(a?.indicators ? indicatorsEl(a.indicators) : h('span.small.muted', engine.running ? 'Appear once enough sound has been analysed.' : 'Start listening to see indicators.'));
      clear(feed).append(...(engine.comments.length ? engine.comments.slice(0, 20).map((c) => commentEl(c, { star: false })) : [h('div.small.muted', engine.running ? 'Comments appear as AudioSense hears things worth mentioning.' : 'No comments yet.')]));
    };
    const draw = (t) => {
      raf = requestAnimationFrame(draw);
      if (t - lastSlow > 600) { lastSlow = t; slow(); }
      const lv = engine.latest.level;
      if (engine.running && lv) {
        bar.style.width = `${Math.max(0, Math.min(100, ((lv.peakDb + 60) / 60) * 100))}%`;
        lvTxt.innerHTML = `${dbfs(lv.peakDb)}<small> dBFS peak · RMS ${dbfs(lv.rmsDb)}</small>`;
        clip.classList.toggle('hidden', !lv.clip);
      } else { bar.style.width = '0'; lvTxt.innerHTML = '—<small> dBFS</small>'; }
    };
    raf = requestAnimationFrame(draw); slow();
    return { unmount() { cancelAnimationFrame(raf); } };
  },

  analyzer(root) {
    const c = h('canvas');
    const peak = h('div.small.muted.pad');
    let hold = false;
    const holdBtn = h('button.btn.sm', { onclick: () => { hold = !hold; holdBtn.textContent = hold ? 'Resume' : 'Freeze'; } }, 'Freeze');
    root.append(h('div.card.flush', h('div.canvas-wrap', { style: { height: '46vh' } }, c)), h('div.row.pad', holdBtn, peak),
      h('p.small.muted.pad', 'Live spectrum of the phone microphone: low frequencies on the left, high on the right. Red markers are suspected feedback.'));
    const plot = new FreqPlot(c, { fMin: 30, fMax: 18000, dbMin: -110, dbMax: 0 });
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (hold) return;
      plot.begin(); plot.grid();
      if (engine.running && engine.spec) {
        plot.line(engine.spec, engine.sampleRate / (engine.spec.length * 2), cssVar('--trace'), 1.4, cssVar('--accent-soft'));
        for (const x of engine.latest.fb?.active || []) plot.marker(x.freq, cssVar('--crit'), hzExact(x.freq));
        let bk = 1; for (let k = 2; k < engine.spec.length; k++) if (engine.spec[k] > engine.spec[bk]) bk = k;
        peak.textContent = `Strongest: ${hzExact(bk * engine.sampleRate / (engine.spec.length * 2))}`;
      } else peak.textContent = 'Not listening.';
    };
    raf = requestAnimationFrame(draw);
    return { unmount() { cancelAnimationFrame(raf); } };
  },

  ask(root) {
    let log = [];
    try { log = JSON.parse(localStorage.getItem('audiosense.phone.ask') || '[]'); } catch { log = []; }
    const thread = h('div.chat');
    const input = h('input', { type: 'text', placeholder: 'Ask a sound question…', enterkeyhint: 'send', onkeydown: (e) => { if (e.key === 'Enter') ask(); } });
    const det = h('input', { type: 'checkbox', checked: settings.assistantDetail === 'detailed', onchange: (e) => { setSetting('assistantDetail', e.target.checked ? 'detailed' : 'quick'); paint(); } });
    const SUG = ['How does it sound?', 'Is there feedback?', 'Why is it muddy?', 'Delay for 18 m', 'How loud is it?', 'There is a hum'];
    root.append(thread, h('div.chat-input', input, h('button.btn.primary', { onclick: () => ask() }, 'Ask')),
      h('label.check.pad', det, ' Detailed answers'),
      h('div.chips', ...SUG.map((s) => h('button.ask-chip', { onclick: () => ask(s) }, s))),
      h('p.small.muted.pad', 'Rule-based and offline. Answers use what the phone hears right now when it is listening.'));
    function paint() {
      clear(thread);
      if (!log.length) thread.append(h('div.msg.bot', h('p', 'Ask me something, or tap a suggestion.')));
      for (const m of log) {
        if (m.role === 'user') { thread.append(h('div.msg.user', m.text)); continue; }
        const a = m.a, d = settings.assistantDetail === 'detailed';
        thread.append(h('div.msg.bot', h('p', a.quick), a.facts?.length ? h('ul.facts', ...a.facts.map((f) => h('li', f))) : null, d && a.detail?.length ? h('div.detail', ...a.detail.map((x) => h('p.small', x))) : null));
      }
      thread.scrollTop = thread.scrollHeight;
    }
    async function ask(text) {
      const q = (text ?? input.value).trim(); if (!q) return; input.value = '';
      const ctx = { mode: settings.mode, listening: engine.running, calibrated: false, assessment: engine.running ? engine.latest.assessment : null,
        fbActive: engine.running ? engine.latest.fb?.active || [] : [], hum: engine.running ? engine.latest.fb?.hum || null : null, tempC: 20, mixerProfile: settings.mixerProfile,
        fbHistory: (engine.feedbackHistory || []).map((f) => ({ freq: f.freq, count: 1 })) };
      if (settings.venue) {
        try {
          const v = (await api('GET', '/api/venues')).find((x) => (x.name || '').trim().toLowerCase() === settings.venue.trim().toLowerCase());
          if (v) ctx.venue = { name: v.name, findings: [...(v.knownFreqs || []).map((f) => `Known problem frequency here: ${f.freq ?? f} Hz`), ...(v.soundchecks || []).map((s) => s.text)].filter(Boolean) };
        } catch { /* none */ }
      }
      log.push({ role: 'user', text: q }, { role: 'bot', a: answer(q, ctx) });
      log = log.slice(-40); localStorage.setItem('audiosense.phone.ask', JSON.stringify(log)); paint();
    }
    paint();
  },

  sessions(root) {
    const list = h('div');
    const fileIn = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onchange: (e) => { importFile(e.target.files[0]); e.target.value = ''; } });
    root.append(
      h('div.card', h('h2', 'Move data'), h('p.small', 'Export saves everything on this phone to one file you can keep or send to the PC (Settings › Other devices › Import data). Import reads a file exported on the PC or another phone — only new records are added.'),
        h('div.row', h('button.btn', { onclick: exportFile }, 'Export'), h('button.btn', { onclick: () => fileIn.click() }, 'Import'), fileIn)),
      list);
    async function paint() {
      const ss = await api('GET', '/api/sessions');
      clear(list).append(h('h2.pad', `Listening sessions (${ss.length})`));
      if (!ss.length) list.append(h('p.small.muted.pad', 'Every time you start listening a session is saved here with its comments.'));
      for (const s of ss) {
        const body = h('div.hidden');
        const item = h('div.card.session',
          h('div.row', { onclick: () => open(s, body) }, h('div', h('b', s.name || `Session ${s.id}`), h('div.small.muted', `${new Date(s.started || s.created * 1000).toLocaleString()} · ${s.commentCount || 0} comments${s.venue ? ` · ${s.venue}` : ''}`)), h('span.right.small.muted', '▸')),
          body);
        list.append(item);
      }
    }
    async function open(s, body) {
      if (!body.classList.toggle('hidden')) {
        const cs = await api('GET', `/api/sessions/${s.id}/comments`);
        const fb = s.summary?.feedback || [];
        clear(body).append(
          h('p.small', fb.length ? `Feedback: ${fb.map((f) => `${hzExact(f.freq)} ×${f.count}`).join(', ')}` : 'No feedback recorded.'),
          ...cs.map((c) => commentEl({ ...c, time: c.ts, id: c.client_id }, { star: false })),
          h('button.btn.sm', { style: { marginTop: '8px' }, onclick: async () => { if (engine.sessionId === s.id) { toast('Stop listening first.'); return; } if (!confirm('Delete this session and its comments from the phone?')) return; await api('DELETE', `/api/sessions/${s.id}`); paint(); } }, 'Delete session'));
      }
    }
    async function exportFile() {
      const data = JSON.stringify(await api('GET', '/api/export'));
      const name = `AudioSense-phone-export-${new Date().toISOString().slice(0, 10)}.json`;
      const file = new File([data], name, { type: 'application/json' });
      if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'AudioSense export' }); return; } catch (e) { if (e.name === 'AbortError') return; } }
      download(name, data, 'application/json'); toast('Export saved to Downloads.');
    }
    async function importFile(f) {
      if (!f) return;
      let payload; try { payload = JSON.parse(await f.text()); } catch { toast('That is not an AudioSense export file.', 5000); return; }
      try {
        const s = await api('POST', '/api/import/preview', { payload });
        const n = Object.values(s.counts).reduce((a, b) => a + b, 0);
        if (!confirm(`Import ${n} records${s.comments ? ` and ${s.comments} comments` : ''} from this file? Records already on the phone are skipped.`)) return;
        const r = await api('POST', '/api/import', { payload, includeSettings: false });
        toast(`Imported ${Object.values(r.added).reduce((a, b) => a + b, 0)} new records (${Object.values(r.skipped).reduce((a, b) => a + b, 0)} already here).`, 6000);
        paint();
      } catch (e) { toast(e.message, 6000); }
    }
    paint();
  },

  settings(root) {
    const seg = (key, opts) => h('div.seg', ...opts.map(([v, l]) => h(`button${settings[key] === v ? '.on' : ''}`, { onclick: (e) => { setSetting(key, v); [...e.target.parentNode.children].forEach((b) => b.classList.toggle('on', b === e.target)); } }, l)));
    const text = (key, ph) => h('input', { type: 'text', value: settings[key] || '', placeholder: ph, onchange: (e) => setSetting(key, e.target.value.trim()) });
    root.append(
      h('div.card', h('h2', 'Event'), h('label.field', h('span', 'Event / session name'), text('eventName', 'e.g. Sunday service')), h('label.field', h('span', 'Venue'), text('venue', 'e.g. Main hall'))),
      h('div.card', h('h2', 'Display'),
        h('div.field', h('span', 'Theme'), seg('theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']])),
        h('div.field', h('span', 'Wording'), seg('mode', [['beginner', 'Beginner'], ['pro', 'Pro']]))),
      h('div.card', h('h2', 'Sensitivity'),
        h('div.field', h('span', 'Comments'), seg('sensitivity', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']])),
        h('div.field', h('span', 'Feedback detector'), seg('fbSensitivity', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]))),
      h('div.card', h('h2', 'About this phone version'),
        h('ul.small',
          h('li', 'Everything runs on this phone: the microphone, the analysis and your saved sessions. No PC, account or internet needed after installing.'),
          h('li', 'Not in the phone version: mixer monitoring, test signals and measurements, SPL calibration, the Venue Planner and file analysis — use the PC for those.'),
          h('li', 'To move data between the phone and the PC use Sessions › Export / Import.'),
          h('li', 'Levels are dBFS (digital level of the phone microphone), not room loudness.'))),
      h('div.card', h('h2', 'Data'),
        h('p.small', 'All AudioSense data on this phone is stored in this browser app only.'),
        h('button.btn', { onclick: async () => { if (!confirm('Delete ALL AudioSense sessions, venues and settings stored on this phone? This cannot be undone.')) return; if (engine.running) await engine.stop(); await wipe(); localStorage.clear(); location.reload(); } }, 'Delete all data on this phone')));
  },
};

onThemeChange();
function onThemeChange() { applyTheme(); }
shell();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => { /* offline install unavailable */ });
