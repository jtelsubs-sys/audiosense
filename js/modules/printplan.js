// Printable setup plan for the crew: floor plan with measurements, speaker positions and aiming, stage plot,
// input list, monitor mixes, cable runs and an equipment checklist. Printed with the browser (or saved as PDF).
import { h, clear } from '../core/ui.js';
import * as A from '../dsp/acoustics.js';
import * as SP from '../dsp/stageplot.js';

const TYPES = { main: 'Main', sub: 'Sub', mic: 'Mic', monitor: 'Monitor', fill: 'Front fill', delay: 'Delay', foh: 'Mixer (FOH)' };
const f = (v, d = 1) => (v == null || !isFinite(v) ? '—' : (+v.toFixed(d)).toLocaleString());

/** Light colours for paper (the screen theme may be dark). */
export const PAPER = { ink: '#111', ink2: '#444', muted: '#666', panel: '#fff', panel2: '#fbfbfb', raised: '#e4e4e4', line2: '#999', accent: '#0a8f96', warn: '#b7791f', crit: '#c53030', good: '#2f855a', bg: '#fff' };

/**
 * d: { venue, unit, R, cfg, rec, met, plot, images: { top, side, stage } }
 */
export function printPlan(d) {
  const { venue: v, unit: u, R, cfg, rec, met, plot } = d;
  const L = (m) => (m == null ? '—' : `${f(A.fromMetres(m, u), 2)} ${u}`);
  const layout = cfg.layout;
  const ins = SP.inputList(plot), mixes = SP.monitorMixes(plot);
  const { runs, stageBox } = SP.cableRuns(R, layout, plot);
  const list = SP.checklist(R, layout, plot, runs);
  const table = (head, rows) => h('table', h('thead', h('tr', ...head.map((x) => h('th', x)))), h('tbody', ...rows.map((r) => h('tr', ...r.map((c) => h('td', c == null ? '' : String(c)))))));
  const sec = (title, ...kids) => h('section', h('h2', title), ...kids);
  const wallsAt = (o) => {
    // distance to the side walls at that depth (drawn rooms: the actual walls there)
    const xs = []; const poly = R.poly;
    for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; if ((a.y <= o.y && b.y > o.y) || (b.y <= o.y && a.y > o.y)) xs.push(a.x + ((o.y - a.y) * (b.x - a.x)) / (b.y - a.y)); }
    const left = xs.filter((x) => x <= o.x), right = xs.filter((x) => x >= o.x);
    return [left.length ? o.x - Math.max(...left) : o.x, right.length ? Math.min(...right) - o.x : v.W - o.x];
  };

  const spk = layout.filter((o) => o.type !== 'mic').map((o) => {
    const [wl, wr] = wallsAt(o);
    return [o.label, TYPES[o.type] || o.type, L(wl), L(wr), L(o.y), L(o.z), o.aim != null && o.type !== 'foh' ? `${f(o.aim, 0)}°` : '', o.tilt != null && ['main', 'fill', 'delay', 'monitor'].includes(o.type) ? `${f(o.tilt, 1)}°` : '',
      o.hDisp ? `${o.hDisp}° × ${o.vDisp}°` : '', o.delayMs ? `${o.delayMs} ms` : ''];
  });

  const doc = h('div.pp',
    h('header', h('div', h('h1', `Setup plan — ${v.name || v.type || 'Venue'}`), h('div.pp-sub', `${cfg.name} · printed ${new Date().toLocaleString()} · AudioSense`)),
      h('div.pp-note', 'Geometric planning estimate, not an acoustic simulation. Measure the real cable routes, check every stand and rigging rating, and confirm the sound by listening and measuring on site.')),
    sec('Room',
      h('dl.pp-kv',
        h('dt', 'Size (bounding box)'), h('dd', `${L(v.W)} wide × ${L(v.L)} long${R.H ? ` × ${L(R.H)} high` : ''}`),
        h('dt', 'Floor area'), h('dd', `${f(A.fromMetres(1, u) ** 2 * R.area, 0)} ${u}²${R.drawn ? ' (drawn shape)' : ''}`),
        h('dt', 'Setting'), h('dd', `${v.indoor ? 'Indoor' : 'Outdoor'}${v.type ? `, ${v.type}` : ''}`),
        h('dt', 'Audience'), h('dd', `${v.audience || '—'} ${v.standing ? 'standing' : 'seated'} · ${v.event === 'speech' ? 'mostly speech' : v.event === 'music' ? 'mostly music' : 'speech and music'}`),
        h('dt', 'Stage'), h('dd', `${L(R.stage.w)} × ${L(R.stage.d)}, ${L(R.stage.h)} high, centre ${L(R.stage.x)} from the left wall`),
        rec?.rt ? [h('dt', 'Reverberation (estimate)'), h('dd', `${f(rec.rt.mid, 2)} s mid · critical distance ${L(rec.rt.Dc)}`)] : null,
        R.pillars.length ? [h('dt', 'Pillars'), h('dd', R.pillars.map((p) => `${p.label || 'Pillar'} at ${L(p.x)} / ${L(p.y)}`).join(' · '))] : null,
        R.balconies.length ? [h('dt', 'Balconies'), h('dd', R.balconies.map((b) => `${b.label || 'Balcony'} ${L(b.w)} × ${L(b.d)} at ${L(b.z)} high`).join(' · '))] : null,
        R.doors.length ? [h('dt', 'Doors / exits'), h('dd', R.doors.map((x) => `${x.label || 'Door'}${x.exit ? ' (exit — keep clear)' : ''}`).join(' · '))] : null)),
    sec('Floor plan', h('img.pp-img', { src: d.images.top, alt: 'Floor plan' }),
      h('p.pp-small', 'Stage at the top. Coloured areas: estimated direct level (teal = even, amber −3…−6 dB, red < −6 dB vs median); hatched = outside every speaker\'s nominal coverage; dark dots = no clear line to any speaker.')),
    d.images.side ? sec('Side view (centre line)', h('img.pp-img.pp-side', { src: d.images.side, alt: 'Side elevation' })) : null,
    sec('Speaker and equipment positions',
      h('p.pp-small', `Measured from the walls at that depth and from the stage wall. Height = acoustic centre (≈ 0.3 m above the cabinet bottom). Aim: 0° = straight at the back wall, + = towards the right wall. Units: ${u}.`),
      table(['Item', 'Type', 'From left wall', 'From right wall', 'From stage wall', 'Height', 'Aim', 'Down-tilt', 'Coverage', 'Delay'], spk)),
    met ? sec('Estimated results',
      h('dl.pp-kv', h('dt', 'Audience in nominal coverage'), h('dd', `${f(met.coverage * 100, 0)} %`), h('dt', 'Direct-level spread (5–95 %)'), h('dd', `${f(met.spread, 1)} dB`), h('dt', 'Front-to-back'), h('dd', `${f(met.frontToBack, 1)} dB`)),
      met.risks.length ? h('ul', ...met.risks.map((r) => h('li', r.text))) : h('p', 'No risks flagged in this configuration.')) : null,
    plot.items.length ? h('section.pp-break', h('h2', 'Stage plot'), d.images.stage ? h('img.pp-img', { src: d.images.stage, alt: 'Stage plot' }) : null) : null,
    ins.length ? sec('Input list',
      table(['Ch', 'Name', 'Mic / DI', 'Stand', '+48 V', 'Stage box'], ins.map((r) => [r.ch, r.name, r.mic, r.stand, r.p48 ? 'yes' : '', r.box]))) : null,
    mixes.length ? sec('Monitor mixes', table(['Mix', 'Performers'], mixes.map((m) => [m.mix, m.who.join(', ')]))) : null,
    sec('Cable runs (estimates)',
      h('p.pp-small', `Stage box at ${L(stageBox.x)} from the left wall, ${L(stageBox.y)} from the stage wall. Lengths follow the floor (across, then along) with 10 % slack, rounded up to a standard length. Measure the real route before the event.`),
      table(['From', 'To', 'Cable', 'Run', 'Take'], runs.map((r) => [r.from, r.to, r.kind, `${f(A.fromMetres(r.metres, u), 1)} ${u}`, r.size ? `${r.size} m` : '100 m + (plan another route)']))),
    sec('Equipment checklist', table(['', 'Item', 'Qty', 'Note'], list.map((r) => ['☐', `${r.group}: ${r.item}`, r.qty, r.note]))),
    rec ? sec('Recommendations', h('ul', ...rec.notes.map((n) => h('li', n)))) : null,
    rec ? sec('Measure here after setting up', h('ul', ...rec.measure.map((m) => h('li', m.label)))) : null,
    rec ? sec('Safety', h('ul', ...rec.warnings.map((w) => h('li', w)))) : null,
    sec('Assumptions', h('ul.pp-small', ...R.assumptions.map((a) => h('li', a)), v.obstacles ? h('li', `Obstacles noted: ${v.obstacles}.`) : null)));

  let root = document.getElementById('print-root');
  if (!root) { root = h('div', { id: 'print-root' }); document.body.append(root); }
  clear(root).append(doc);
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  const imgs = [...root.querySelectorAll('img')];
  Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))).then(() => window.print());
}
