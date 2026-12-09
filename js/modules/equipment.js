// Equipment Library — the user's own inventory and reusable packages.
// AudioSense ships no manufacturer data: every specification is entered by the user, with its source.
// Empty fields stay empty ("not specified") — nothing is guessed.
import { h, clear, toast } from '../core/ui.js';
import { api } from '../core/store.js';

export const CATEGORIES = [
  ['active', 'Active speaker'], ['passive', 'Passive speaker'], ['linearray', 'Line array'], ['sub', 'Subwoofer'],
  ['monitor', 'Stage monitor'], ['mic', 'Microphone'], ['dmixer', 'Digital mixer'], ['amixer', 'Analog mixer'],
  ['interface', 'Audio interface'], ['amp', 'Amplifier'], ['dsp', 'DSP / processor'], ['other', 'Other'],
];
const SPEAKERS = ['active', 'passive', 'linearray', 'sub', 'monitor'];
// field: [key, label, unit, categories (null = all)]
const FIELDS = [
  ['freqResponse', 'Frequency response', 'e.g. 55 Hz – 20 kHz (−10 dB)', [...SPEAKERS, 'mic', 'amp', 'interface']],
  ['hDisp', 'Horizontal dispersion', '°', ['active', 'passive', 'linearray', 'monitor']],
  ['vDisp', 'Vertical dispersion', '°', ['active', 'passive', 'linearray', 'monitor']],
  ['maxSpl', 'Maximum SPL', 'dB SPL (state peak/continuous and distance)', SPEAKERS],
  ['sensitivity', 'Sensitivity', 'dB SPL @ 1 W / 1 m', ['passive', 'linearray', 'sub', 'monitor']],
  ['power', 'Power rating', 'W (state RMS/program/peak)', [...SPEAKERS, 'amp']],
  ['impedance', 'Nominal impedance', 'Ω', ['passive', 'linearray', 'sub', 'monitor', 'amp']],
  ['minLoad', 'Minimum load', 'Ω', ['amp']],
  ['channels', 'Channels / inputs', '', ['dmixer', 'amixer', 'interface', 'amp', 'dsp']],
  ['pattern', 'Pickup pattern', 'cardioid, supercardioid, omni…', ['mic']],
  ['micType', 'Type', 'dynamic, condenser, ribbon…', ['mic']],
  ['weight', 'Weight', 'kg', null],
  ['mounting', 'Mounting / rigging notes', 'pole socket, fly points — from the manual only', SPEAKERS],
];

export default {
  mount(root) {
    root.append(h('div.page-head', h('div', h('h1', 'Equipment Library'),
      h('p', 'Your own inventory. Enter specifications from the manufacturer’s data sheet and note the source — AudioSense never fills in missing specifications.'))));
    const search = h('input', { type: 'text', placeholder: 'Search brand, model, notes…', style: { minWidth: '240px' } });
    const catSel = h('select', h('option', { value: '' }, 'All categories'), ...CATEGORIES.map(([k, l]) => h('option', { value: k }, l)));
    root.append(h('div.toolbar', search, catSel, h('button.btn.primary', { onclick: () => edit(null) }, '+ Add equipment'), h('button.btn', { onclick: () => editPkg(null) }, '+ New package')));
    const list = h('div.card'), side = h('div.card');
    root.append(h('div.grid', { style: { gridTemplateColumns: 'minmax(0, 1.6fr) minmax(300px, 1fr)' } }, list, side));
    let items = [], pkgs = [];

    const load = async () => {
      try { [items, pkgs] = await Promise.all([api('GET', '/api/equipment'), api('GET', '/api/packages')]); }
      catch { clear(list).append(h('p.callout.err', 'Could not reach the AudioSense database.')); return; }
      paint(); paintSide();
    };
    const catName = (k) => (CATEGORIES.find((c) => c[0] === k) || [, 'Other'])[1];

    const paint = () => {
      const q = search.value.trim().toLowerCase(), cat = catSel.value;
      const rows = items.filter((e) => (!cat || e.category === cat) && (!q || [e.brand, e.model, e.notes, e.source].join(' ').toLowerCase().includes(q)))
        .sort((a, b) => `${a.category}${a.brand}${a.model}`.localeCompare(`${b.category}${b.brand}${b.model}`));
      clear(list).append(h('h2', `Inventory (${items.length})`));
      if (!items.length) { list.append(h('p.small.muted', 'No equipment yet. Add your speakers, microphones and mixer so the Venue Planner can use their real specifications.')); return; }
      if (!rows.length) { list.append(h('p.small.muted', 'Nothing matches the search.')); return; }
      list.append(h('table.t', h('tr', h('th', 'Equipment'), h('th', 'Category'), h('th', 'Qty'), h('th', 'Key specs'), h('th', 'Source')),
        ...rows.map((e) => h('tr.click', { onclick: () => edit(e) },
          h('td', h('b', `${e.brand || ''} ${e.model || ''}`.trim() || '(unnamed)')),
          h('td.small', catName(e.category)),
          h('td.small', String(e.qty ?? 1)),
          h('td.small', keySpecs(e)),
          h('td.small', e.source ? h('span', { title: e.source }, e.verified ? '✓ ' : '', e.source.length > 28 ? e.source.slice(0, 28) + '…' : e.source) : h('span.muted', 'not recorded'))))));
    };

    const paintSide = () => {
      clear(side).append(h('h2', 'Packages'), h('p.small.muted', 'Reusable sets of equipment for different events (e.g. "Small conference", "Sunday service").'));
      if (!pkgs.length) side.append(h('p.small.muted', 'No packages yet.'));
      for (const p of pkgs) {
        const lines = (p.items || []).map((it) => { const e = items.find((x) => x.id === it.id); return e ? `${it.qty} × ${e.brand} ${e.model}` : null; }).filter(Boolean);
        side.append(h('div.pkg', { onclick: () => editPkg(p) }, h('b', p.name || 'Package'), h('div.small.muted', lines.length ? lines.join(' · ') : 'empty')));
      }
    };

    const edit = (e) => {
      const isNew = !e;
      const d = { category: 'active', qty: 1, ...(e || {}) };
      const dlg = h('dialog.wide');
      const form = h('div.eq-form');
      const field = (k, label, ph, type = 'text') => {
        const el = h('input', { type, value: d[k] ?? '', placeholder: ph || '' });
        el.oninput = () => { d[k] = type === 'number' ? (el.value === '' ? null : +el.value) : el.value; };
        return h('label.field', h('span', label), el);
      };
      const cat = h('select', ...CATEGORIES.map(([k, l]) => h('option', { value: k }, l)));
      cat.value = d.category;
      const specs = h('div.calc-inputs');
      const paintSpecs = () => {
        clear(specs);
        for (const [k, label, unit, cats] of FIELDS) if (!cats || cats.includes(d.category)) {
          specs.append(field(k, label, unit ? `${unit} — leave empty if unknown` : 'leave empty if unknown', ['hDisp', 'vDisp', 'maxSpl', 'sensitivity', 'impedance', 'minLoad', 'weight'].includes(k) ? 'number' : 'text'));
        }
      };
      cat.onchange = () => { d.category = cat.value; paintSpecs(); };
      paintSpecs();
      const verified = h('input', { type: 'checkbox', checked: !!d.verified });
      verified.onchange = () => { d.verified = verified.checked; };
      const notes = h('textarea', { rows: 2 }); notes.value = d.notes || ''; notes.oninput = () => { d.notes = notes.value; };
      form.append(
        h('div.calc-inputs', h('label.field', h('span', 'Category'), cat), field('brand', 'Brand', ''), field('model', 'Model', ''), field('qty', 'Quantity owned', '', 'number')),
        h('h3', 'Specifications'), specs,
        h('h3', 'Source'),
        h('div.calc-inputs', field('source', 'Where the specifications come from', 'e.g. manufacturer data sheet v2.1, URL, manual page')),
        h('label.check', verified, ' I checked these values against the manufacturer’s published specification'),
        h('label.field', h('span', 'Notes'), notes));
      dlg.append(h('h2', isNew ? 'Add equipment' : 'Edit equipment'), form,
        h('div.toolbar', { style: { justifyContent: 'flex-end', marginTop: '12px' } },
          !isNew ? h('button.btn', { onclick: async () => { if (confirm(`Delete ${d.brand} ${d.model} permanently? This cannot be undone.`)) { await api('DELETE', `/api/equipment/${e.id}`); dlg.close(); load(); } } }, 'Delete') : null,
          h('button.btn', { onclick: () => dlg.close() }, 'Cancel'),
          h('button.btn.primary', { onclick: async () => {
            if (!(d.brand || d.model)) { toast('Enter at least a brand or model.'); return; }
            await api(isNew ? 'POST' : 'PUT', isNew ? '/api/equipment' : `/api/equipment/${e.id}`, d);
            dlg.close(); load();
          } }, 'Save')));
      dlg.addEventListener('close', () => dlg.remove());
      document.body.append(dlg); dlg.showModal();
    };

    const editPkg = (p) => {
      const isNew = !p;
      const d = { name: '', items: [], ...(p ? structuredClone(p) : {}) };
      const dlg = h('dialog.wide');
      const name = h('input', { type: 'text', value: d.name, placeholder: 'e.g. Sunday service' }); name.oninput = () => { d.name = name.value; };
      const rows = h('div');
      const paintRows = () => {
        clear(rows);
        if (!items.length) { rows.append(h('p.small.muted', 'Add equipment to the inventory first.')); return; }
        rows.append(h('table.t', h('tr', h('th', 'Equipment'), h('th', 'In package')), ...items.map((e) => {
          const it = d.items.find((x) => x.id === e.id);
          const qty = h('input', { type: 'number', min: 0, max: e.qty ?? 99, value: it?.qty ?? 0, style: { width: '70px' } });
          qty.oninput = () => { const n = Math.max(0, +qty.value || 0); d.items = d.items.filter((x) => x.id !== e.id); if (n) d.items.push({ id: e.id, qty: n }); };
          return h('tr', h('td', `${e.brand || ''} ${e.model || ''}`, h('span.small.muted', ` · ${catName(e.category)} · owned ${e.qty ?? 1}`)), h('td', qty));
        })));
      };
      paintRows();
      dlg.append(h('h2', isNew ? 'New package' : 'Edit package'), h('label.field', h('span', 'Package name'), name), rows,
        h('div.toolbar', { style: { justifyContent: 'flex-end', marginTop: '12px' } },
          !isNew ? h('button.btn', { onclick: async () => { if (confirm(`Delete package "${d.name}"? The equipment itself is kept.`)) { await api('DELETE', `/api/packages/${p.id}`); dlg.close(); load(); } } }, 'Delete') : null,
          h('button.btn', { onclick: () => dlg.close() }, 'Cancel'),
          h('button.btn.primary', { onclick: async () => { if (!d.name.trim()) { toast('Name the package.'); return; } await api(isNew ? 'POST' : 'PUT', isNew ? '/api/packages' : `/api/packages/${p.id}`, d); dlg.close(); load(); } }, 'Save')));
      dlg.addEventListener('close', () => dlg.remove());
      document.body.append(dlg); dlg.showModal();
    };

    search.oninput = paint; catSel.onchange = paint;
    load();
    return {};
  },
};

export function keySpecs(e) {
  const p = [];
  if (e.hDisp || e.vDisp) p.push(`${e.hDisp ?? '?'}° × ${e.vDisp ?? '?'}°`);
  if (e.maxSpl) p.push(`${e.maxSpl} dB max`);
  if (e.sensitivity) p.push(`${e.sensitivity} dB 1W/1m`);
  if (e.power) p.push(`${e.power}${/\D/.test(String(e.power)) ? '' : ' W'}`);
  if (e.impedance) p.push(`${e.impedance} Ω`);
  if (e.pattern) p.push(e.pattern);
  if (e.freqResponse) p.push(e.freqResponse);
  return p.length ? p.join(' · ') : '—';
}
