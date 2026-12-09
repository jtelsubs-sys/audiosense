// AudioSense — stage plot, input list, monitor mixes, cable runs and equipment checklist (pure, testable).
// Suggestions are common starting points, not rules: every row can be changed by the user.

// mic: what to put on it · stand: tall boom / short boom / none · p48: phantom power · di: DI box type
const IN = (name, mic, stand, p48 = false, di = null) => ({ name, mic, stand, p48, di });
export const PERFORMERS = {
  vocal: { label: 'Vocalist', group: 5, inputs: [IN('Vocal', 'Dynamic vocal mic (cardioid)', 'Tall boom')] },
  wireless: { label: 'Wireless vocal', group: 5, inputs: [IN('Wireless vocal', 'Wireless handheld', 'None')] },
  speaker: { label: 'Speaker / pastor', group: 6, inputs: [IN('Headset', 'Wireless headset or lapel', 'None')] },
  lectern: { label: 'Lectern / pulpit', group: 6, inputs: [IN('Lectern', 'Gooseneck condenser', 'Lectern mount', true)] },
  choir: { label: 'Choir', group: 5, size: [4, 1.6], inputs: [IN('Choir L', 'Small-diaphragm condenser', 'Tall boom', true), IN('Choir C', 'Small-diaphragm condenser', 'Tall boom', true), IN('Choir R', 'Small-diaphragm condenser', 'Tall boom', true)] },
  drums: { label: 'Drum kit', group: 1, size: [2.2, 2], inputs: [IN('Kick', 'Kick drum mic', 'Short boom'), IN('Snare', 'Dynamic instrument mic', 'Short boom'), IN('Hi-hat', 'Small-diaphragm condenser', 'Short boom', true), IN('Tom 1', 'Dynamic instrument mic (or clip)', 'Clip / short boom'), IN('Tom 2', 'Dynamic instrument mic (or clip)', 'Clip / short boom'), IN('Overhead L', 'Small-diaphragm condenser', 'Tall boom', true), IN('Overhead R', 'Small-diaphragm condenser', 'Tall boom', true)] },
  cajon: { label: 'Cajón / percussion', group: 1, inputs: [IN('Cajón', 'Dynamic instrument mic', 'Short boom'), IN('Percussion', 'Small-diaphragm condenser', 'Tall boom', true)] },
  bass: { label: 'Bass guitar', group: 2, inputs: [IN('Bass', 'DI box', 'None', false, 'passive')] },
  eguitar: { label: 'Electric guitar', group: 3, inputs: [IN('Guitar amp', 'Dynamic instrument mic', 'Short boom')] },
  aguitar: { label: 'Acoustic guitar', group: 3, inputs: [IN('Acoustic gtr', 'DI box', 'None', true, 'active')] },
  keys: { label: 'Keyboard', group: 4, inputs: [IN('Keys L', 'DI box', 'None', false, 'passive'), IN('Keys R', 'DI box', 'None', false, 'passive')] },
  piano: { label: 'Acoustic piano', group: 4, size: [1.6, 2], inputs: [IN('Piano low', 'Condenser', 'Tall boom', true), IN('Piano high', 'Condenser', 'Tall boom', true)] },
  strings: { label: 'Violin / strings', group: 4, inputs: [IN('Strings', 'Clip-on condenser', 'None', true)] },
  horn: { label: 'Horn / sax', group: 4, inputs: [IN('Horn', 'Dynamic instrument mic or clip-on', 'Tall boom')] },
  playback: { label: 'Laptop / playback', group: 7, inputs: [IN('Playback L', 'DI box (stereo)', 'None', false, 'passive'), IN('Playback R', 'DI box (stereo)', 'None', false, 'passive')] },
};
export const KIND_LIST = Object.entries(PERFORMERS).map(([k, p]) => [k, p.label]);

export function defaultPlot() { return { items: [], overrides: {}, stageBox: null }; }

let n = 0;
/** New performer on the stage at x, y (metres, room coordinates). */
export function newItem(kind, x, y, existing = []) {
  const p = PERFORMERS[kind] || PERFORMERS.vocal;
  const same = existing.filter((i) => i.kind === kind).length;
  return { id: `p-${Date.now().toString(36)}-${++n}`, kind, label: same ? `${p.label} ${same + 1}` : p.label, x, y, aim: 0, monitor: null, vocal: false };
}
/** Marks a performer that was added to a full stage (placed provisionally). */
export function markOverflow(item, full) { if (full) item.overflow = true; else delete item.overflow; return item;
}

const BACK_LINE = new Set(['drums', 'bass', 'keys', 'piano', 'eguitar', 'choir', 'playback', 'cajon']);
/**
 * A sensible free spot for a new performer: back line (drums, bass, keys, amps, choir) near the back wall,
 * front line (singers, speakers, acoustic instruments) near the front edge; spread out from the centre.
 */
export function placeOnStage(kind, stage, items) {
  const size = (k) => PERFORMERS[k]?.size || [0.9, 0.9];
  const [sw, sd] = size(kind);
  const back = BACK_LINE.has(kind);
  const half = Math.max(0, stage.w / 2 - sw / 2 - 0.1);
  const free = (x, y) => !items.some((i) => { const [w, d] = size(i.kind); return Math.abs(i.x - x) < (w + sw) / 2 + 0.1 && Math.abs(i.y - y) < (d + sd) / 2 + 0.1; });
  // rows from the back wall (back line) or from the front edge (front line), centre outwards in 0.3 m steps
  for (let row = 0; row < 5; row++) {
    const y = back ? 0.2 + sd / 2 + row * 1.1 : stage.d - 0.15 - sd / 2 - row * 1.1;
    if (y - sd / 2 < 0 || y + sd / 2 > stage.d) continue;
    for (let k = 0; k <= Math.ceil(half / 0.3) * 2; k++) {
      const off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.3;
      if (Math.abs(off) > half + 1e-9) continue;
      if (free(stage.x + off, y)) return { x: +(stage.x + off).toFixed(1), y: +y.toFixed(1) };
    }
  }
  // the stage is full: fan the extras out along the front edge so none hide under another; the user moves them
  const extra = items.filter((i) => i.overflow).length, off = ((extra % 5) - 2) * 0.5;
  return { x: +(stage.x + Math.max(-half, Math.min(half, off))).toFixed(1), y: +Math.max(sd / 2, stage.d - sd / 2).toFixed(1), full: true };
}

/** Typical band order on a desk: drums, bass, guitars, keys, vocals, speech, playback. */
export function standardOrder(items) {
  return [...items].sort((a, b) => (PERFORMERS[a.kind]?.group ?? 9) - (PERFORMERS[b.kind]?.group ?? 9));
}

/**
 * Channel list from the stage plot, in item order. overrides[key] can change name / mic / stand / p48 per row.
 * Returns [{ ch, key, item, name, mic, stand, p48, di, box }].
 */
export function inputList(plot) {
  const rows = [];
  for (const it of plot.items || []) {
    const p = PERFORMERS[it.kind]; if (!p) continue;
    const ins = [...p.inputs];
    if (it.vocal && !['vocal', 'wireless', 'speaker', 'lectern', 'choir', 'playback'].includes(it.kind)) ins.push(IN('Vocal', 'Dynamic vocal mic (cardioid)', 'Tall boom'));
    ins.forEach((inp, k) => {
      const key = `${it.id}:${k}`, o = plot.overrides?.[key] || {};
      const base = p.inputs.length > 1 || it.vocal ? `${it.label} – ${inp.name}` : it.label;
      rows.push({ key, item: it, name: o.name ?? base, mic: o.mic ?? inp.mic, stand: o.stand ?? inp.stand, p48: o.p48 ?? inp.p48, di: inp.di, wireless: /wireless/i.test(o.mic ?? inp.mic) });
    });
  }
  return rows.map((r, i) => ({ ...r, ch: i + 1, box: r.wireless ? 'Receiver' : `SB ${i + 1}` }));
}

/** Monitor mixes: who is in each mix number. */
export function monitorMixes(plot) {
  const mixes = new Map();
  for (const it of plot.items || []) if (it.monitor) { if (!mixes.has(it.monitor)) mixes.set(it.monitor, []); mixes.get(it.monitor).push(it.label); }
  return [...mixes.entries()].sort((a, b) => a[0] - b[0]).map(([mix, who]) => ({ mix, who }));
}

// ------------------------------------------------------------------------------------------------ cables
export const CABLE_LENGTHS = [3, 5, 7.5, 10, 15, 20, 30, 50, 75, 100];
export const cableSize = (m) => CABLE_LENGTHS.find((l) => l >= m) ?? null; // null = longer than 100 m

/** Where the stage box sits: the plot's choice, or the back corner of the stage on the FOH side. */
export function stageBoxPos(R, plot, layout) {
  if (plot?.stageBox) return plot.stageBox;
  const foh = layout.find((o) => o.type === 'foh');
  const right = !foh || foh.x >= R.stage.x;
  return { x: R.stage.x + (right ? 1 : -1) * Math.max(0.5, R.stage.w / 2 - 0.6), y: 0.6 };
}

/** Run along the floor: across, then along (the way cables follow walls and stage edges), plus rises. */
function floorRun(a, b, rise) { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + rise; }

/**
 * Estimated cable runs (metres, rounded up to a standard length, 10 % slack). Not a substitute for measuring
 * the real route on site.
 */
export function cableRuns(R, layout, plot = defaultPlot()) {
  const sb = stageBoxPos(R, plot, layout), out = [];
  const add = (from, to, kind, m, note = '') => { const len = m * 1.1 + 1; out.push({ from, to, kind, metres: +len.toFixed(1), size: cableSize(len), note }); };
  const foh = layout.find((o) => o.type === 'foh');
  if (foh) {
    // multicore / network cable to FOH along the nearest side wall, not across the seats
    const wallX = (foh.x + sb.x) / 2 < (R.zone.x0 + R.zone.x1) / 2 ? 0.3 : R.W - 0.3;
    const run = Math.abs(sb.x - wallX) + Math.abs(foh.y - sb.y) + Math.abs(foh.x - wallX) + 2;
    add('Stage box', foh.label, 'Multicore / network (snake)', run, 'routed along the side wall; ramps where it crosses a walkway');
  }
  for (const o of layout) {
    if (['main', 'sub', 'fill', 'delay', 'monitor'].includes(o.type)) add('Stage box', o.label, 'XLR (speaker signal)', floorRun(sb, o, (o.z || 0) + 0.5), o.type === 'delay' ? 'long run — follow the wall' : '');
  }
  for (const r of inputList(plot)) {
    if (r.wireless) continue;
    add(r.name, 'Stage box', r.di ? 'XLR from DI box' : 'XLR (mic)', floorRun(r.item, sb, 1.5), r.di ? `plus a short instrument cable to the DI (${r.di} DI)` : '');
  }
  return { stageBox: sb, runs: out };
}

/** Everything to pack, counted from the layout, stage plot and cable runs. */
export function checklist(R, layout, plot = defaultPlot(), runs = cableRuns(R, layout, plot).runs) {
  const c = (t) => layout.filter((o) => o.type === t).length;
  const rows = [], add = (group, item, qty, note = '') => { if (qty > 0) rows.push({ group, item, qty, note }); };
  add('Speakers', 'Main speakers', c('main'));
  add('Speakers', 'Subwoofers', c('sub'));
  add('Speakers', 'Front fills', c('fill'));
  add('Speakers', 'Delay speakers', c('delay'), 'set delay on the processor/mixer — verify by measurement');
  add('Speakers', 'Stage monitors', c('monitor'));
  const stands = c('main') + c('delay');
  add('Stands & rigging', 'Speaker stands (rated for the cabinet)', stands, 'safety pins in, legs fully out');
  add('Stands & rigging', 'Sandbags / stand weights', stands * 2);
  const ins = inputList(plot);
  const count = (arr, f) => arr.reduce((m, r) => { const k = f(r); if (k) m.set(k, (m.get(k) || 0) + 1); return m; }, new Map());
  for (const [mic, q] of count(ins.filter((r) => !r.di), (r) => r.mic)) add('Microphones', mic, q);
  for (const [di, q] of count(ins.filter((r) => r.di), (r) => `${r.di[0].toUpperCase()}${r.di.slice(1)} DI box`)) add('Microphones', di, q);
  for (const [st, q] of count(ins, (r) => (/none|lectern|clip/i.test(r.stand) ? null : `${r.stand} mic stand`))) add('Stands & rigging', st, q);
  const wl = ins.filter((r) => r.wireless).length;
  add('Microphones', 'Spare batteries (wireless)', wl * 2, 'fresh set per show');
  const p48 = ins.filter((r) => r.p48).length;
  if (p48) rows.push({ group: 'Microphones', item: `Phantom power (+48 V) on ${p48} channel${p48 > 1 ? 's' : ''}`, qty: '', note: ins.filter((r) => r.p48).map((r) => r.ch).join(', ') });
  for (const [len, q] of count(runs.filter((r) => /XLR/.test(r.kind)), (r) => r.size)) add('Cables', `XLR cable ${len} m`, q);
  const long = runs.filter((r) => r.size == null);
  if (long.length) add('Cables', 'Runs longer than 100 m — plan a different route or a digital link', long.length);
  const snake = runs.find((r) => /snake/.test(r.kind));
  if (snake) add('Cables', `Multicore / network cable ≥ ${snake.size ?? '100+'} m`, 1, 'stage box to FOH');
  add('Cables', 'Instrument (jack) cables 3–6 m', ins.filter((r) => r.di).length);
  add('Cables', 'Spare XLR cables', Math.max(2, Math.ceil(runs.length * 0.1)));
  const powered = c('main') + c('sub') + c('fill') + c('delay') + c('monitor');
  add('Power', 'Power points needed at speaker positions (powered speakers)', powered, 'use earthed outlets and leads; never remove or bypass the earth');
  add('Power', 'Cable ramps / gaffer tape for walkways', snake ? 2 : 1);
  return rows;
}
