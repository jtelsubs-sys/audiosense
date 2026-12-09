// Intelligent Venue Setup Planner — describe or draw the venue, get a geometry-based layout, adjust it, plan the
// stage (stage plot, input list, monitor mixes) and print a setup plan for the crew.
// Coverage shown here is a GEOMETRIC ESTIMATE (nominal angles + distance), never an acoustic simulation.
import { h, clear, toast, fitCanvas, cssVar, download } from '../core/ui.js';
import { api } from '../core/store.js';
import * as V from '../dsp/venue.js';
import * as A from '../dsp/acoustics.js';
import * as G from '../dsp/room.js';
import * as SP from '../dsp/stageplot.js';
import { keySpecs } from './equipment.js';
import { printPlan, PAPER } from './printplan.js';

// Planner state survives screen changes while the app is open.
const S = {
  venue: V.defaultVenue(), parsed: null, rec: null, configs: [], active: 0, sel: null, venueId: null, unit: 'm',
  view: { rot: 0, zoom: 1, panX: 0, panY: 0 }, show: { heat: true, cones: true, gaps: true, risks: true, measure: false },
  tab: 'room', edit: false, stale: false, plot: SP.defaultPlot(), psel: null,
};
export function openVenueRecord(rec) {
  const d = V.defaultVenue();
  S.venue = { ...d, ...rec.venue, stage: { ...d.stage, ...rec.venue?.stage }, gear: { ...d.gear, ...rec.venue?.gear } };
  for (const k of ['pillars', 'balconies', 'doors']) if (!Array.isArray(S.venue[k])) S.venue[k] = [];
  S.configs = structuredClone(rec.configs || []); S.active = Math.min(rec.active || 0, Math.max(0, S.configs.length - 1));
  S.plot = rec.stagePlot ? { ...SP.defaultPlot(), ...structuredClone(rec.stagePlot) } : SP.defaultPlot();
  S.venueId = rec.id; S.rec = null; S.sel = null; S.psel = null; S.parsed = null; S.edit = false; S.stale = false;
  if (S.configs.length) { try { S.rec = V.recommend(S.venue); } catch { S.rec = null; } }
}

const TYPES = { main: 'Main speaker', sub: 'Subwoofer', mic: 'Microphone', monitor: 'Stage monitor', fill: 'Front fill', delay: 'Delay speaker', foh: 'Mixer (FOH)' };
const FEATURES = { pillar: 'Pillar / column', balcony: 'Balcony', door: 'Door / exit' };
const MAT = (filter) => Object.entries(A.MATERIALS).filter(([k]) => filter(k)).map(([k, m]) => [k, m.name]);
const f1 = (v, d = 1) => (v == null || !isFinite(v) ? '—' : (+v.toFixed(d)).toLocaleString());

export default {
  mount(root) {
    root.append(h('div.page-head', h('div', h('h1', 'Venue Setup Planner'),
      h('p', 'Describe or draw the venue, get a speaker and microphone layout calculated from its real geometry, plan the stage, and print a setup plan.'))));
    root.append(h('p.callout', { style: { marginBottom: '12px' } }, h('b', 'Geometric estimate, not an acoustic simulation. '),
      'Coverage uses nominal speaker angles, distance and line of sight only — no reflections, room modes or frequency behaviour. Confirm every setup by listening and measuring (Smart Listening, RTA).'));
    const left = h('div.card.vp-left'), center = h('div.vp-center'), right = h('div.card.vp-right');
    root.append(h('div.vp-grid', left, center, right));
    let lib = [], saved = [];
    api('GET', '/api/equipment').then((x) => { lib = x; paintForm(); }).catch(() => {});
    const loadSaved = () => api('GET', '/api/venues').then((x) => { saved = x || []; paintLeft(); }).catch(() => {});

    // ------------------------------------------------------------------ input panel
    const desc = h('textarea', { rows: 4, placeholder: 'e.g. A rectangular banquet hall, 25 meters long, 15 meters wide, 4 meters high, carpeted floor, approximately 150 seated attendees, with a stage at the front and two main speakers, two monitors and one subwoofer available.' });
    const parsedBox = h('div');
    const formBox = h('div');
    const paintLeft = () => {
      const pick = h('select', h('option', { value: '' }, saved.length ? `Open a saved venue (${saved.length})…` : 'No saved venues yet'),
        ...saved.map((r) => h('option', { value: r.id }, r.name || `Venue ${r.id}`)));
      pick.onchange = () => {
        const rec = saved.find((r) => String(r.id) === pick.value); if (!rec) return;
        openVenueRecord(rec); paintLeft(); paintAll(); toast(`Opened ${rec.name || 'venue'}.`);
      };
      clear(left).append(
        h('h2', 'Venue'),
        h('div.toolbar', pick, h('button.btn.sm', { title: 'Start a new, empty plan', onclick: () => {
          if (!confirm('Start a new plan? Unsaved changes to this plan will be lost.')) return;
          Object.assign(S, { venue: V.defaultVenue(), parsed: null, rec: null, configs: [], active: 0, sel: null, venueId: null, edit: false, stale: false, plot: SP.defaultPlot(), psel: null });
          desc.value = ''; paintLeft(); paintAll();
        } }, 'New')),
        h('label.field', h('span', 'Describe the venue in your own words'), desc),
        h('div.toolbar', h('button.btn', { onclick: () => {
          if (!desc.value.trim()) { toast('Type a description first.'); return; }
          S.parsed = V.parseDescription(desc.value, S.venue); S.venue = S.parsed.venue;
          if (S.venue.shape && S.venue.shape !== 'rectangle' && !S.venue.outline && S.venue.W > 0 && S.venue.L > 0) {
            const k = S.venue.shape === 'l-shape' ? 'l-shape' : S.venue.shape === 'irregular' ? 'fan' : null;
            if (k) { S.venue.outline = G.presetOutline(k, S.venue.W, S.venue.L); S.venue.shape = k; }
          }
          roomChanged(); paintParsed(); paintForm();
        } }, 'Read description')),
        parsedBox, formBox);
      paintParsed(); paintForm();
    };
    const paintParsed = () => {
      clear(parsedBox);
      if (!S.parsed) return;
      parsedBox.append(h('div.callout', { style: { margin: '8px 0' } },
        h('div', h('b', 'Understood: '), S.parsed.found.length ? S.parsed.found.join(', ') : 'nothing recognisable — use the form below.'),
        V.missingDetails(S.venue).length ? h('div', { style: { marginTop: '6px' } }, h('b', 'Please add: '), V.missingDetails(S.venue).join(' · ')) : h('div.sev-good', 'All key details are present.')));
    };

    const paintForm = () => {
      const v = S.venue, u = S.unit;
      const lenIn = (obj, k, label, after) => {
        const el = h('input', { type: 'number', step: 'any', min: 0, value: obj[k] == null ? '' : +A.fromMetres(obj[k], u).toFixed(2) });
        el.onchange = () => { const old = obj[k]; obj[k] = el.value === '' ? null : A.toMetres(+el.value, u); after?.(old, obj[k]); paintParsed(); roomChanged(); };
        return h('label.field', h('span', label, h('span.muted', ` (${u})`)), el);
      };
      const numIn = (obj, k, label, unit = '') => {
        const el = h('input', { type: 'number', step: 'any', min: 0, value: obj[k] ?? '' });
        el.onchange = () => { obj[k] = el.value === '' ? null : +el.value; paintParsed(); };
        return h('label.field', h('span', label, unit ? h('span.muted', ` (${unit})`) : null), el);
      };
      const txt = (obj, k, label, ph = '') => { const el = h('input', { type: 'text', value: obj[k] || '', placeholder: ph }); el.onchange = () => { obj[k] = el.value; }; return h('label.field', h('span', label), el); };
      const sel = (obj, k, label, opts) => { const el = h('select', ...opts.map(([a, b]) => h('option', { value: a }, b))); el.value = String(obj[k]); el.onchange = () => { obj[k] = el.value === 'true' ? true : el.value === 'false' ? false : el.value; paintParsed(); }; return h('label.field', h('span', label), el); };
      const unitSel = h('select', h('option', { value: 'm' }, 'metres'), h('option', { value: 'ft' }, 'feet'));
      unitSel.value = u; unitSel.onchange = () => { S.unit = unitSel.value; paintForm(); paintAll(); };
      // scale a drawn outline when the length or width is typed in
      const scaleOutline = (axis) => (old, now) => { if (v.outline && old > 0 && now > 0) v.outline = v.outline.map((p) => ({ ...p, [axis]: +(p[axis] * now / old).toFixed(3) })); };
      const shapeSel = h('select', ...G.SHAPES.map(([k, l]) => h('option', { value: k }, l)), h('option', { value: 'custom' }, 'Custom (drawn on the plan)'));
      shapeSel.value = v.outline ? (G.SHAPES.some(([k]) => k === v.shape) ? v.shape : 'custom') : 'rectangle';
      shapeSel.onchange = () => {
        if (!(v.W > 0 && v.L > 0)) { toast('Enter the length and width first.'); shapeSel.value = 'rectangle'; return; }
        const k = shapeSel.value;
        if (k === 'rectangle') { v.outline = null; v.shape = 'rectangle'; }
        else if (k === 'custom') { if (!v.outline) v.outline = G.presetOutline('rectangle', v.W, v.L); v.shape = 'custom'; S.edit = true; S.tab = 'room'; }
        else { v.outline = G.presetOutline(k, v.W, v.L); v.shape = k; }
        roomChanged(); paintForm(); paintToggles();
      };
      const g = v.gear;
      const libSpk = lib.filter((e) => ['active', 'passive', 'linearray'].includes(e.category));
      const pick = h('select', h('option', { value: '' }, libSpk.length ? 'Use a speaker from the Equipment Library…' : 'No speakers in the Equipment Library'), ...libSpk.map((e) => h('option', { value: e.id }, `${e.brand} ${e.model} (${keySpecs(e)})`)));
      pick.onchange = () => {
        const e = libSpk.find((x) => String(x.id) === pick.value); if (!e) return;
        Object.assign(g.mains, { hDisp: e.hDisp ?? null, vDisp: e.vDisp ?? null, maxSpl: e.maxSpl ?? null, label: `${e.brand} ${e.model}` });
        if (!g.mains.count) g.mains.count = Math.min(e.qty || 2, 3);
        toast(e.hDisp && e.vDisp ? `Using ${e.brand} ${e.model}${e.source ? ` (source: ${e.source})` : ''}.` : `${e.brand} ${e.model} has no dispersion recorded — enter it from the data sheet.`);
        paintForm(); paintParsed();
      };
      const featList = [...v.pillars.map((x) => ['pillar', x]), ...v.balconies.map((x) => ['balcony', x]), ...v.doors.map((x) => ['door', x])];
      clear(formBox).append(
        h('details.vp-sec', { open: true }, h('summary', 'Room'),
          h('div.vp-fields', txt(v, 'name', 'Venue name'), h('label.field', h('span', 'Units'), unitSel), sel(v, 'indoor', 'Setting', [['true', 'Indoor'], ['false', 'Outdoor']]), txt(v, 'type', 'Venue type', 'hall, church…'),
            lenIn(v, 'L', 'Length (stage wall → back)', scaleOutline('y')), lenIn(v, 'W', 'Width', scaleOutline('x')), lenIn(v, 'H', 'Ceiling height'),
            h('label.field', h('span', 'Shape'), shapeSel),
            sel(v, 'floor', 'Floor', MAT((k) => ['wood', 'tile', 'vinyl', 'concrete', 'carpet', 'carpetPad'].includes(k))),
            sel(v, 'walls', 'Walls', MAT((k) => ['plaster', 'brick', 'concrete', 'gypsum', 'woodPanel', 'glass', 'curtain'].includes(k))),
            sel(v, 'ceiling', 'Ceiling', MAT((k) => ['plaster', 'gypsum', 'acousticTile', 'concrete', 'wood', 'metal'].includes(k))),
            numIn(v, 'glassArea', 'Windows / glass', 'm²'), numIn(v, 'treatmentArea', 'Acoustic panels', 'm²'), numIn(v, 'tempC', 'Temperature', '°C')),
          h('div.toolbar', h(`button.btn.sm${S.edit ? '.on' : ''}`, { onclick: () => toggleEdit() }, S.edit ? 'Done editing shape' : 'Edit shape on the plan')),
          v.outline ? h('p.small.muted', 'Length and width are the outer size of the shape. Drag corners on the plan; tap a + to add a corner; double-click (double-tap) a corner to remove it.') : null),
        h('details.vp-sec', { open: featList.length > 0 }, h('summary', `Pillars, balconies & doors${featList.length ? ` (${featList.length})` : ''}`),
          h('div.toolbar', ...Object.entries(FEATURES).map(([k, l]) => h('button.btn.sm', { onclick: () => addFeature(k) }, `+ ${l}`))),
          featList.length ? h('ul.vp-feat', ...featList.map(([k, x]) => h(`li${S.sel === x.id ? '.on' : ''}`, { onclick: () => { S.sel = x.id; S.tab = 'room'; paintAll(); } }, h('b', x.label || FEATURES[k]), h('span.muted', ` · ${FEATURES[k]}${k === 'balcony' ? `, ${f1(A.fromMetres(x.z, u), 1)} ${u} high` : k === 'door' && x.exit ? ', emergency exit' : ''}`))))
            : h('p.small.muted', 'Pillars block sound behind them, balcony seats are checked at balcony height, and speakers too close to a door or exit are flagged.')),
        h('details.vp-sec', { open: true }, h('summary', 'Stage & audience'),
          h('div.vp-fields', lenIn(v.stage, 'w', 'Stage width'), lenIn(v.stage, 'd', 'Stage depth'), lenIn(v.stage, 'h', 'Stage height'), lenIn(v.stage, 'x', 'Stage centre from left wall (blank = centred)'),
            numIn(v, 'audience', 'Audience size', 'people'), sel(v, 'standing', 'Audience', [['false', 'Seated'], ['true', 'Standing']]),
            sel(v, 'seating', 'Seating', [['rows', 'Rows'], ['tables', 'Tables'], ['mixed', 'Mixed / other']]),
            sel(v, 'event', 'Event type', [['speech', 'Mostly speech'], ['mixed', 'Speech and music'], ['music', 'Mostly music']]),
            txt(v, 'obstacles', 'Other notes', 'low beams, steps… (noted, not modelled)')),
          h('p.small.muted', 'The stage is drawn at the top. Length is measured from the stage wall to the back wall.')),
        h('details.vp-sec', { open: true }, h('summary', 'Equipment'),
          pick,
          h('div.vp-fields', numIn(g.mains, 'count', 'Main speakers', 'qty'), numIn(g.mains, 'hDisp', 'Horizontal coverage', '°'), numIn(g.mains, 'vDisp', 'Vertical coverage', '°'), numIn(g.mains, 'maxSpl', 'Max SPL @ 1 m', 'dB'),
            lenIn(g, 'mountMax', 'Max mounting height (cabinet bottom)'),
            numIn(g.subs, 'count', 'Subwoofers', 'qty'), numIn(g.monitors, 'count', 'Stage monitors', 'qty'), numIn(g.mics, 'count', 'Microphones', 'qty'),
            sel(g.mics, 'pattern', 'Mic pattern', [['cardioid', 'Cardioid'], ['supercardioid', 'Supercardioid'], ['hypercardioid', 'Hypercardioid'], ['omni', 'Omnidirectional']]),
            numIn(g.fills, 'count', 'Front fills (blank = recommend)', 'qty'), numIn(g.fills, 'hDisp', 'Front-fill coverage', '°'),
            numIn(g.delays, 'count', 'Delay speakers (blank = recommend, 0 = none)', 'qty'), numIn(g.delays, 'hDisp', 'Delay coverage H', '°'), numIn(g.delays, 'vDisp', 'Delay coverage V', '°'),
            txt(g, 'mixer', 'Mixer', 'brand and model'))),
        h('div.toolbar', { style: { marginTop: '10px' } }, h('button.btn.primary', { onclick: generate }, S.configs.length ? 'Recalculate recommendation' : 'Generate recommendation')));
    };

    const generate = () => {
      const miss = V.missingDetails(S.venue).filter((m) => /length|width/i.test(m));
      if (miss.length) { toast(`Needed first: ${miss.join(', ')}.`); return; }
      try { S.rec = V.recommend(S.venue); } catch (e) { toast(e.message); return; }
      const cfg = { name: S.configs.length ? `Recommended ${S.configs.length + 1}` : 'Recommended', layout: structuredClone(S.rec.layout), created: Date.now() };
      S.configs.push(cfg); S.active = S.configs.length - 1; S.sel = null; S.stale = false; S.tab = 'room'; S.view = { ...S.view, zoom: 1, panX: 0, panY: 0 };
      paintAll();
    };

    // ------------------------------------------------------------------ room editing
    const toggleEdit = () => {
      const v = S.venue;
      if (!S.edit && !(v.W > 0 && v.L > 0)) { toast('Enter the length and width first.'); return; }
      S.edit = !S.edit;
      if (S.edit && !v.outline) { v.outline = G.presetOutline('rectangle', v.W, v.L); v.shape = 'custom'; }
      S.tab = 'room'; paintForm(); paintAll();
    };
    const addFeature = (k) => {
      const v = S.venue;
      if (!(v.W > 0 && v.L > 0)) { toast('Enter the length and width first.'); return; }
      const n = v[`${k === 'balcony' ? 'balconies' : `${k}s`}`].length + 1;
      let f;
      const ol = G.roomOutline(v);
      if (k === 'pillar') {
        // pairs either side of the centre line, stepping back through the room, always inside the walls
        const y = v.L * Math.min(0.85, 0.4 + 0.12 * Math.floor((n - 1) / 2)), sp = G.spanAt(ol, y) || [0, v.W];
        f = { id: G.featureId('pillar'), label: `Pillar ${n}`, x: +(sp[0] + (sp[1] - sp[0]) * (n % 2 ? 0.25 : 0.75)).toFixed(1), y: +y.toFixed(1), size: 0.5 };
      } else if (k === 'balcony') {
        // across the back of the room, as wide as the room is there
        const d = Math.min(5, v.L * 0.25), y = v.L - d / 2 - 0.05;
        const sp = [G.spanAt(ol, v.L - d + 0.05), G.spanAt(ol, v.L - 0.05)].filter(Boolean).reduce((a, s) => [Math.max(a[0], s[0]), Math.min(a[1], s[1])], [0, v.W]);
        f = { id: G.featureId('balcony'), label: `Balcony ${n}`, x: +((sp[0] + sp[1]) / 2).toFixed(1), y: +y.toFixed(2), w: +Math.max(2, sp[1] - sp[0] - 0.1).toFixed(1), d: +d.toFixed(1), z: (v.H || 8) >= 6 ? 3.5 : Math.max(2.4, (v.H || 4) - 1.2) };
      }
      else { const e = G.nearestEdge({ x: v.W / 2, y: v.L }, G.roomOutline(v)); f = { id: G.featureId('door'), label: n === 1 ? 'Main exit' : `Door ${n}`, x: e.x, y: e.y, w: 1.2, exit: true }; }
      v[k === 'balcony' ? 'balconies' : `${k}s`].push(f);
      S.sel = f.id; S.tab = 'room'; roomChanged(); paintForm();
    };
    const findFeature = (id) => {
      for (const [k, arr] of [['pillar', S.venue.pillars], ['balcony', S.venue.balconies], ['door', S.venue.doors]]) { const f = arr.find((x) => x.id === id); if (f) return { k, f, arr }; }
      return null;
    };
    /** Shift everything when the outline moves so the stage wall stays at y = 0 and the left wall at x = 0. */
    const normaliseRoom = () => {
      const v = S.venue; if (!v.outline) return;
      const n = G.normalise(v.outline);
      v.outline = n.outline; v.W = n.W; v.L = n.L;
      if (!n.dx && !n.dy) return;
      const mv = (o) => { if (o) { o.x += n.dx; o.y += n.dy; } };
      [...v.pillars, ...v.balconies, ...v.doors, ...S.plot.items].forEach(mv);
      mv(S.plot.stageBox);
      for (const c of S.configs) c.layout.forEach(mv);
      if (v.stage.x > 0) v.stage.x += n.dx;
    };
    const roomChanged = () => {
      if (S.rec) { try { S.rec.R = V.resolve(S.venue); S.stale = true; } catch { /* keep the old one */ } }
      changed();
    };

    // ------------------------------------------------------------------ canvases
    const top = h('canvas.vp-top', { tabindex: 0 }), side = h('canvas.vp-side'), stg = h('canvas.vp-stage');
    const tabs = h('div.seg.vp-tabs');
    const toggles = h('div.toolbar.vp-tools');
    const inspector = h('div.card.vp-insp');
    const roomPane = h('div.card', toggles, top, h('div.small.muted.vp-hint', 'Drag objects to move them · drag empty space to pan · wheel or pinch to zoom · [ and ] rotate the selected object · Delete removes it'), h('h3', 'Side elevation (centre line)'), side);
    const stageTools = h('div.toolbar.vp-tools'), inputBox = h('div');
    const stagePane = h('div.card', stageTools, stg, h('div.small.muted.vp-hint', 'Drag performers and the stage box (SB). Channel numbers follow the order of the performers — use “Standard order” or move them in the panel below.'), inputBox);
    center.append(tabs, roomPane, stagePane, inspector);

    const cfg = () => S.configs[S.active];
    const R = () => (S.rec ? S.rec.R : null);
    // the room as drawn, even before a recommendation exists
    const RD = () => { if (S.rec) return S.rec.R; const v = S.venue; if (!(v.L > 0 && v.W > 0)) return null; try { return V.resolve(v); } catch { return null; } };
    let met = null;
    const recompute = () => { met = cfg() && R() ? V.metrics(R(), cfg().layout) : null; };

    const view = (c = top, fixed = false) => {
      const r = c.getBoundingClientRect(), W = S.venue.W || 10, L = S.venue.L || 10, rot = fixed ? 0 : S.view.rot;
      const dims = rot % 2 ? [L, W] : [W, L];
      const sc = Math.min((r.width - 40) / dims[0], (r.height - 40) / dims[1]) * (fixed ? 1 : S.view.zoom);
      return { sc, cx: r.width / 2 + (fixed ? 0 : S.view.panX), cy: r.height / 2 + (fixed ? 0 : S.view.panY), W, L, rot };
    };
    const toS = (x, y, vw = view()) => {
      let u = x - vw.W / 2, w = y - vw.L / 2;
      for (let i = 0; i < vw.rot; i++) [u, w] = [-w, u];
      return [vw.cx + u * vw.sc, vw.cy + w * vw.sc];
    };
    const toW = (sx, sy, vw = view()) => {
      let u = (sx - vw.cx) / vw.sc, w = (sy - vw.cy) / vw.sc;
      for (let i = 0; i < vw.rot; i++) [u, w] = [w, -u];
      return [u + vw.W / 2, w + vw.L / 2];
    };
    const palette = (paper) => (paper ? PAPER : Object.fromEntries(Object.keys(PAPER).map((k) => [k, cssVar(`--${k}`)])));

    const drawTop = (c = top, paper = false) => {
      const { ctx, w, h: hh } = fitCanvas(c);
      const K = palette(paper);
      ctx.clearRect(0, 0, w, hh);
      if (paper) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hh); }
      const v = S.venue;
      if (!(v.L > 0 && v.W > 0)) { ctx.fillStyle = K.muted; ctx.font = '14px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText('Enter the room size (or a description) and press Generate.', w / 2, hh / 2); return; }
      const vw = view(c, paper), P = (x, y) => toS(x, y, vw);
      const path = (pts) => { ctx.beginPath(); pts.forEach((p, i) => { const [a, b] = P(p.x ?? p[0], p.y ?? p[1]); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.closePath(); };
      const poly = (pts, fill, stroke, lw = 1) => { path(pts); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); } };
      const Rr = RD();
      const outline = G.roomOutline(v);
      // room & stage
      poly(outline, K.panel2, K.ink, 2);
      const st = Rr ? Rr.stage : { w: v.stage.w || v.W * 0.5, d: v.stage.d || 3, x: v.W / 2 };
      const sx0 = st.x - st.w / 2;
      ctx.save(); path(outline); ctx.clip();
      poly([[sx0, 0], [sx0 + st.w, 0], [sx0 + st.w, st.d], [sx0, st.d]], K.raised, K.line2);
      ctx.restore();
      { const [a, b] = P(st.x, st.d / 2); ctx.fillStyle = K.muted; ctx.font = '12px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText('STAGE', a, b + 4); }
      const z = Rr?.zone;
      // heat map
      if (Rr && cfg() && met && S.show.heat) {
        const ev = met.ev, dx = (z.x1 - z.x0) / ev.nx, dy = (z.y1 - z.y0) / ev.ny, med = ev.median ?? 0;
        for (const p of ev.pts) {
          if (!p.covered && S.show.gaps) continue;
          const d = p.level - med, col = d > 3 ? '#3BA7FF' : d >= -3 ? K.accent : d >= -6 ? K.warn : K.crit;
          ctx.globalAlpha = paper ? 0.28 : 0.33;
          if (p.bal) { const [a, b] = P(p.x, p.y); ctx.fillStyle = col; ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.arc(a, b, Math.max(2, Math.min(dx, dy) * vw.sc * 0.22), 0, 7); ctx.fill(); }
          else poly([[p.x - dx / 2, p.y - dy / 2], [p.x + dx / 2, p.y - dy / 2], [p.x + dx / 2, p.y + dy / 2], [p.x - dx / 2, p.y + dy / 2]], col);
        }
        ctx.globalAlpha = 1;
      }
      // gaps (hatched) and seats with no line of sight (dark dot)
      if (Rr && cfg() && met && S.show.gaps) {
        const ev = met.ev, dx = (z.x1 - z.x0) / ev.nx, dy = (z.y1 - z.y0) / ev.ny;
        ctx.strokeStyle = K.crit; ctx.lineWidth = 1;
        for (const p of ev.gaps) { if (p.bal) continue; const [a, b] = P(p.x - dx / 2, p.y - dy / 2), [c2, d] = P(p.x + dx / 2, p.y + dy / 2); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke(); }
        ctx.fillStyle = K.ink;
        for (const p of ev.shadowed || []) { const [a, b] = P(p.x, p.y); ctx.beginPath(); ctx.arc(a, b, 2.2, 0, 7); ctx.fill(); }
      }
      if (Rr && !Rr.drawn) poly([[z.x0, z.y0], [z.x1, z.y0], [z.x1, z.y1], [z.x0, z.y1]], null, K.muted, 1);
      if (Rr) { const [a, b] = P(z.x0 + 0.3, z.y1 - 0.3); ctx.fillStyle = K.muted; ctx.font = '11px Segoe UI'; ctx.textAlign = 'left'; ctx.fillText(`Audience area · ear height ${Rr.ear} m`, a, b); }
      drawFeatures(ctx, P, vw, K, outline);
      // coverage cones
      if (Rr && cfg() && S.show.cones) for (const o of cfg().layout) if (o.hDisp && ['main', 'fill', 'delay'].includes(o.type)) {
        const r = Math.hypot(v.W, v.L) * 0.6, pts = [[o.x, o.y]];
        for (let a = -o.hDisp / 2; a <= o.hDisp / 2 + 1e-9; a += o.hDisp / 16) { const t = ((o.aim + a) * Math.PI) / 180; pts.push([o.x + Math.sin(t) * r, o.y + Math.cos(t) * r]); }
        ctx.save(); path(outline); ctx.clip();
        poly(pts, o.type === 'main' ? 'rgba(31,202,210,.07)' : 'rgba(167,139,250,.08)', o.type === 'main' ? 'rgba(31,202,210,.45)' : 'rgba(167,139,250,.5)');
        ctx.restore();
      }
      if (Rr && cfg()) {
        // risks & measurement points
        if (met && S.show.risks) for (const r of met.risks) if (r.x != null) { const [a, b] = P(r.x, r.y); ctx.strokeStyle = r.sev === 'critical' ? K.crit : K.warn; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(a, b, 14, 0, 7); ctx.stroke(); }
        if (S.show.measure || paper) for (const m of S.rec.measure) { const [a, b] = P(m.x, m.y); ctx.fillStyle = K.ink; ctx.beginPath(); ctx.moveTo(a, b - 6); ctx.lineTo(a + 5, b + 4); ctx.lineTo(a - 5, b + 4); ctx.fill(); ctx.font = '10.5px Segoe UI'; ctx.textAlign = 'left'; ctx.fillText(m.label, a + 8, b + 3); }
        // objects (selected last so its label wins)
        const lay = cfg().layout;
        labelBoxes = [];
        const sorted = [...lay].sort((a, b) => (a.id === S.sel) - (b.id === S.sel));
        const selObj = lay.find((o) => o.id === S.sel);
        if (selObj) { const [sx, sy] = P(selObj.x, selObj.y); labelBoxes.push({ x0: sx - 40, x1: sx + 40, y0: sy + 12, y1: sy + 24 }); }
        for (const o of sorted) drawObj(ctx, o, P, o.id === S.sel && !paper, K);
        // distance indicators for the selection
        const s = selObj && !paper ? selObj : null;
        if (s) {
          ctx.setLineDash([4, 4]); ctx.strokeStyle = K.ink; ctx.lineWidth = 1; ctx.fillStyle = K.ink; ctx.font = '11px Segoe UI'; ctx.textAlign = 'center';
          const dl = (x, y, txt) => { const [a, b] = P(s.x, s.y), [c2, d] = P(x, y); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke(); ctx.fillText(txt, (a + c2) / 2, (b + d) / 2 - 4); };
          const lenTxt = (m) => `${f1(A.fromMetres(m, S.unit), 1)} ${S.unit}`;
          const [wl, wr] = G.spanAt(outline, s.y, s.x) || [0, v.W];
          dl(wl, s.y, lenTxt(s.x - wl)); dl(wr, s.y, lenTxt(wr - s.x)); dl(s.x, 0, lenTxt(s.y));
          if (['main', 'fill', 'delay'].includes(s.type)) { dl(s.x, z.y1, `${lenTxt(Math.hypot(z.y1 - s.y, s.z - Rr.ear))} to last row`); }
          ctx.setLineDash([]);
        }
      }
      // shape editing handles
      if (S.edit && !paper) {
        outline.forEach((p, i) => {
          const [a, b] = P(p.x, p.y); ctx.fillStyle = K.accent; ctx.strokeStyle = K.bg; ctx.lineWidth = 2; ctx.fillRect(a - 6, b - 6, 12, 12); ctx.strokeRect(a - 6, b - 6, 12, 12);
          const q = outline[(i + 1) % outline.length], [c2, d] = P((p.x + q.x) / 2, (p.y + q.y) / 2);
          ctx.beginPath(); ctx.arc(c2, d, 7, 0, 7); ctx.fillStyle = K.bg; ctx.fill(); ctx.strokeStyle = K.accent; ctx.stroke();
          ctx.fillStyle = K.accent; ctx.font = '600 12px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText('+', c2, d + 4);
        });
      }
      // dimensions on paper
      if (paper) {
        ctx.fillStyle = K.ink; ctx.font = '12px Segoe UI'; ctx.textAlign = 'center';
        const [a, b] = P(v.W / 2, 0); ctx.fillText(`${f1(A.fromMetres(v.W, S.unit), 1)} ${S.unit} wide`, a, b - 8);
        const [c2, d] = P(v.W, v.L / 2); ctx.save(); ctx.translate(c2 + 14, d); ctx.rotate(Math.PI / 2); ctx.fillText(`${f1(A.fromMetres(v.L, S.unit), 1)} ${S.unit} long`, 0, 0); ctx.restore();
      }
      // scale bar
      const len = S.unit === 'ft' ? A.toMetres(10, 'ft') : 5;
      ctx.strokeStyle = K.ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(14, hh - 14); ctx.lineTo(14 + len * vw.sc, hh - 14); ctx.stroke();
      ctx.fillStyle = K.ink; ctx.font = '11px Segoe UI'; ctx.textAlign = 'left'; ctx.fillText(S.unit === 'ft' ? '10 ft' : '5 m', 14, hh - 20);
    };

    const drawFeatures = (ctx, P, vw, K, outline) => {
      const v = S.venue, lab = (txt, x, y, col = K.ink) => { ctx.fillStyle = col; ctx.font = '600 11px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText(txt, x, y); };
      for (const b of v.balconies) {
        const [a, c] = P(b.x - b.w / 2, b.y - b.d / 2), [e, d] = P(b.x + b.w / 2, b.y + b.d / 2);
        const x0 = Math.min(a, e), y0 = Math.min(c, d), ww = Math.abs(e - a), hh2 = Math.abs(d - c);
        ctx.fillStyle = 'rgba(150,140,200,.12)'; ctx.fillRect(x0, y0, ww, hh2);
        ctx.setLineDash([6, 4]); ctx.strokeStyle = S.sel === b.id ? K.accent : '#8B7FD6'; ctx.lineWidth = S.sel === b.id ? 2.5 : 1.5; ctx.strokeRect(x0, y0, ww, hh2); ctx.setLineDash([]);
        lab(`${b.label || 'Balcony'} · ${f1(A.fromMetres(b.z, S.unit), 1)} ${S.unit} up`, x0 + ww / 2, y0 + 14, '#7B6FC6');
      }
      for (const d of v.doors) {
        const e = G.nearestEdge(d, outline); if (!e) continue;
        const a0 = outline[e.i], a1 = outline[(e.i + 1) % outline.length], len = Math.hypot(a1.x - a0.x, a1.y - a0.y) || 1;
        const ux = (a1.x - a0.x) / len, uy = (a1.y - a0.y) / len;
        const [p, q] = P(e.x - ux * d.w / 2, e.y - uy * d.w / 2), [r, s] = P(e.x + ux * d.w / 2, e.y + uy * d.w / 2);
        ctx.strokeStyle = d.exit ? '#22A35A' : K.muted; ctx.lineWidth = S.sel === d.id ? 9 : 6; ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(p, q); ctx.lineTo(r, s); ctx.stroke();
        const [m, n] = P(e.x, e.y); lab(d.exit ? 'EXIT' : (d.label || 'Door'), m, n - 8, d.exit ? '#22A35A' : K.muted);
      }
      for (const c of v.pillars) {
        const [a, b] = P(c.x, c.y), r = Math.max(4, (c.size / 2) * vw.sc);
        ctx.fillStyle = K.ink2; ctx.strokeStyle = S.sel === c.id ? K.accent : K.ink; ctx.lineWidth = S.sel === c.id ? 3 : 1;
        ctx.beginPath(); if (c.square) ctx.rect(a - r, b - r, r * 2, r * 2); else ctx.arc(a, b, r, 0, 7); ctx.fill(); ctx.stroke();
      }
    };

    const COLORS = { main: 'accent', sub: 'ink2', mic: 'warn', monitor: 'good', fill: '#A78BFA', delay: '#A78BFA', foh: 'muted' };
    const drawObj = (ctx, o, P, selected, K) => {
      const col = COLORS[o.type].startsWith('#') ? COLORS[o.type] : K[COLORS[o.type]];
      const [cx, cy] = P(o.x, o.y);
      const t = ((o.aim || 0) * Math.PI) / 180, fx = o.x + Math.sin(t), fy = o.y + Math.cos(t);
      const [ax, ay] = P(fx, fy), ang = Math.atan2(ay - cy, ax - cx); // canvas direction of the aim
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang);
      const sz = { main: [14, 22], sub: [18, 18], fill: [8, 14], delay: [12, 20], monitor: [12, 18], mic: [7, 7], foh: [26, 18] }[o.type];
      ctx.fillStyle = col; ctx.strokeStyle = selected ? K.ink : 'rgba(0,0,0,.35)'; ctx.lineWidth = selected ? 2.5 : 1;
      if (o.type === 'mic') { ctx.beginPath(); ctx.arc(0, 0, 6, 0, 7); ctx.fill(); ctx.stroke(); ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(13, 0); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke(); }
      else if (o.type === 'monitor') { ctx.beginPath(); ctx.moveTo(-6, -9); ctx.lineTo(6, -6); ctx.lineTo(6, 6); ctx.lineTo(-6, 9); ctx.closePath(); ctx.fill(); ctx.stroke(); }
      else { ctx.fillRect(-sz[0] / 2, -sz[1] / 2, sz[0], sz[1]); ctx.strokeRect(-sz[0] / 2, -sz[1] / 2, sz[0], sz[1]); if (o.type !== 'foh' && o.type !== 'sub') { ctx.fillStyle = K.bg; ctx.fillRect(sz[0] / 2 - 3, -sz[1] / 4, 3, sz[1] / 2); } }
      ctx.restore();
      // label: try below, above, right, left; skip when every spot collides (the selected object always shows)
      ctx.font = `${selected ? 600 : 500} 11px Segoe UI`; ctx.textAlign = 'center';
      const tw = ctx.measureText(o.label).width + 4;
      const spots = [[cx, cy + 22], [cx, cy - 14], [cx + tw / 2 + 12, cy + 4], [cx - tw / 2 - 12, cy + 4]];
      const box = ([x, y]) => ({ x0: x - tw / 2, x1: x + tw / 2, y0: y - 10, y1: y + 2 });
      const free = (b) => !labelBoxes.some((q) => b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0);
      const spot = selected ? spots[0] : spots.find((sp) => free(box(sp)));
      if (!spot) return;
      labelBoxes.push(box(spot));
      ctx.fillStyle = K.ink; ctx.fillText(o.label, spot[0], spot[1]);
    };
    let labelBoxes = [];

    const drawSide = (c = side, paper = false) => {
      const v0 = S.venue, wpx = c.getBoundingClientRect().width || 600;
      const Hh0 = v0.indoor ? (v0.H || 4) : 6;
      if (!paper) c.style.height = `${Math.round(Math.max(130, Math.min(280, (wpx - 50) * Hh0 / (v0.L || 10) + 40)))}px`;
      const { ctx, w, h: hh } = fitCanvas(c);
      const K = palette(paper);
      ctx.clearRect(0, 0, w, hh);
      if (paper) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hh); }
      const v = S.venue, Rr = R();
      if (!Rr || !cfg()) return;
      const Hh = v.indoor ? Rr.H : Math.max(6, ...cfg().layout.map((o) => (o.z || 0) + 1));
      const sc = Math.min((w - 50) / v.L, (hh - 30) / Hh), X = (y) => 30 + y * sc, Y = (z) => hh - 18 - z * sc;
      ctx.strokeStyle = K.ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(X(0), Y(Hh)); ctx.lineTo(X(0), Y(0)); ctx.lineTo(X(v.L), Y(0)); ctx.lineTo(X(v.L), Y(Hh)); if (v.indoor) ctx.lineTo(X(0), Y(Hh)); ctx.stroke();
      ctx.fillStyle = K.raised; ctx.fillRect(X(0), Y(Rr.stage.h || 0), Rr.stage.d * sc, (Rr.stage.h || 0) * sc);
      for (const b of Rr.balconies) {
        ctx.fillStyle = '#8B7FD6'; ctx.fillRect(X(b.y0), Y(b.z) - 2, (b.y1 - b.y0) * sc, 5);
        ctx.strokeStyle = 'rgba(139,127,214,.6)'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(X(b.y0), Y(b.z + Rr.ear)); ctx.lineTo(X(b.y1), Y(b.z + Rr.ear)); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = K.muted; ctx.font = '11px Segoe UI'; ctx.textAlign = 'left'; ctx.fillText(b.label || 'Balcony', X(b.y0) + 4, Y(b.z) - 6);
      }
      // audience ear-height line
      ctx.strokeStyle = K.good; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(X(Rr.zone.y0), Y(Rr.ear)); ctx.lineTo(X(Rr.zone.y1), Y(Rr.ear)); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = K.muted; ctx.font = '11px Segoe UI'; ctx.textAlign = 'left'; ctx.fillText(`ear height ${f1(A.fromMetres(Rr.ear, S.unit), 1)} ${S.unit}`, X(Rr.zone.y0), Y(Rr.ear) - 5);
      const seen = new Set(), sideLabels = [];
      for (const o of cfg().layout) {
        if (!['main', 'fill', 'delay'].includes(o.type)) continue;
        const key = `${o.type}${o.y.toFixed(1)}${o.z}${o.tilt}`; if (seen.has(key)) continue; seen.add(key);
        const r = Math.hypot(v.L, Hh), col = o.type === 'main' ? K.accent : '#A78BFA';
        ctx.save(); ctx.beginPath(); ctx.rect(X(0), Y(Hh), v.L * sc, Hh * sc); ctx.clip();
        ctx.beginPath(); ctx.moveTo(X(o.y), Y(o.z));
        for (const a of [o.tilt - o.vDisp / 2, o.tilt + o.vDisp / 2]) { const t = (a * Math.PI) / 180; ctx.lineTo(X(o.y + Math.cos(t) * r), Y(o.z - Math.sin(t) * r)); }
        ctx.closePath(); ctx.fillStyle = o.type === 'main' ? 'rgba(31,202,210,.1)' : 'rgba(167,139,250,.1)'; ctx.fill();
        const t = (o.tilt * Math.PI) / 180; ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(X(o.y), Y(o.z)); ctx.lineTo(X(o.y + Math.cos(t) * r), Y(o.z - Math.sin(t) * r)); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = col; ctx.fillRect(X(o.y) - 4, Y(o.z) - 7, 8, 14);
        const txt = `${o.label.replace(/ [LR]$/, '')}: ${f1(A.fromMetres(o.z, S.unit), 1)} ${S.unit}, ${f1(o.tilt, 1)}° down`;
        let ly = Y(o.z) - 8; const lx = X(o.y) + 8, tw = ctx.measureText(txt).width;
        while (sideLabels.some((q) => lx < q.x1 && lx + tw > q.x0 && Math.abs(q.y - ly) < 12)) ly -= 13;
        sideLabels.push({ x0: lx, x1: lx + tw, y: ly });
        ctx.fillStyle = K.ink; ctx.fillText(txt, lx, ly);
      }
    };

    // ------------------------------------------------------------------ room interaction (mouse, pen and touch)
    let drag = null;
    const ptrs = new Map();
    const hitTest = (e) => {
      const r = top.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, [x, y] = toW(sx, sy);
      const vw = view(), hitR = (e.pointerType === 'touch' ? 24 : 14) / vw.sc, v = S.venue;
      if (S.edit && v.outline) {
        const ol = v.outline;
        const ci = ol.findIndex((p) => Math.hypot(p.x - x, p.y - y) < hitR);
        if (ci >= 0) return { kind: 'corner', i: ci };
        for (let i = 0; i < ol.length; i++) { const q = ol[(i + 1) % ol.length]; if (Math.hypot((ol[i].x + q.x) / 2 - x, (ol[i].y + q.y) / 2 - y) < hitR) return { kind: 'mid', i }; }
      }
      if (cfg() && R()) { const o = [...cfg().layout].reverse().find((q) => Math.hypot(q.x - x, q.y - y) < hitR); if (o) return { kind: 'obj', o, dx: o.x - x, dy: o.y - y }; }
      const pil = v.pillars.find((c) => Math.hypot(c.x - x, c.y - y) < Math.max(hitR, c.size / 2)); if (pil) return { kind: 'feat', f: pil, dx: pil.x - x, dy: pil.y - y };
      const door = v.doors.find((d) => Math.hypot(d.x - x, d.y - y) < Math.max(hitR, d.w / 2)); if (door) return { kind: 'feat', f: door, door: true, dx: 0, dy: 0 };
      const bal = v.balconies.find((b) => Math.abs(b.x - x) < b.w / 2 && Math.abs(b.y - y) < b.d / 2); if (bal) return { kind: 'feat', f: bal, dx: bal.x - x, dy: bal.y - y };
      return null;
    };
    top.addEventListener('pointerdown', (e) => {
      top.focus();
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      top.setPointerCapture(e.pointerId);
      if (ptrs.size === 2) { // pinch to zoom
        const [a, b] = [...ptrs.values()];
        drag = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), z0: S.view.zoom, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, px: S.view.panX, py: S.view.panY };
        return;
      }
      if (!(S.venue.L > 0 && S.venue.W > 0)) return;
      const hit = hitTest(e);
      if (hit?.kind === 'mid') { // insert a corner and drag it
        const ol = S.venue.outline, q = ol[(hit.i + 1) % ol.length];
        ol.splice(hit.i + 1, 0, { x: (ol[hit.i].x + q.x) / 2, y: (ol[hit.i].y + q.y) / 2 });
        drag = { kind: 'corner', i: hit.i + 1 };
      } else if (hit?.kind === 'corner') drag = hit;
      else if (hit) { S.sel = (hit.o || hit.f).id; drag = hit; }
      else { S.sel = null; drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: S.view.panX, py: S.view.panY }; }
      paintInspector(); drawTop();
    });
    top.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId) || !drag) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (drag.kind === 'pinch') {
        if (ptrs.size < 2) return;
        const [a, b] = [...ptrs.values()];
        S.view.zoom = Math.max(0.4, Math.min(6, drag.z0 * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, drag.d0)));
        S.view.panX = drag.px + (a.x + b.x) / 2 - drag.mx; S.view.panY = drag.py + (a.y + b.y) / 2 - drag.my;
        drawTop(); return;
      }
      if (drag.kind === 'pan') { S.view.panX = drag.px + e.clientX - drag.sx; S.view.panY = drag.py + e.clientY - drag.sy; drawTop(); return; }
      const r = top.getBoundingClientRect(), [x, y] = toW(e.clientX - r.left, e.clientY - r.top);
      const snap = (n) => Math.round(n * 10) / 10;
      if (drag.kind === 'corner') { S.venue.outline[drag.i] = { x: snap(x), y: snap(y) }; liveRoom(); drawTop(); return; }
      if (drag.kind === 'feat') {
        if (drag.door) { const ed = G.nearestEdge({ x, y }, G.roomOutline(S.venue)); drag.f.x = +ed.x.toFixed(2); drag.f.y = +ed.y.toFixed(2); }
        else { drag.f.x = snap(x + drag.dx); drag.f.y = snap(y + drag.dy); }
        liveRoom(); drawTop(); paintInspectorValues(); return;
      }
      drag.o.x = Math.max(0, Math.min(S.venue.W, x + drag.dx)); drag.o.y = Math.max(0, Math.min(S.venue.L, y + drag.dy));
      drawTop(); paintInspectorValues();
    });
    const endPtr = (e) => {
      ptrs.delete(e.pointerId);
      if (!drag) return;
      const k = drag.kind;
      if (k === 'pinch') { if (ptrs.size === 0) drag = null; return; }
      drag = null;
      if (k === 'obj') changed();
      else if (k === 'corner') { S.venue.shape = 'custom'; normaliseRoom(); roomChanged(); paintForm(); }
      else if (k === 'feat') { roomChanged(); paintForm(); }
    };
    top.addEventListener('pointerup', endPtr);
    top.addEventListener('pointercancel', endPtr);
    top.addEventListener('dblclick', (e) => {
      if (!S.edit || !S.venue.outline) return;
      const hit = hitTest(e);
      if (hit?.kind === 'corner') {
        if (S.venue.outline.length <= 3) { toast('A room needs at least 3 corners.'); return; }
        S.venue.outline.splice(hit.i, 1); S.venue.shape = 'custom'; normaliseRoom(); roomChanged(); paintForm();
      }
    });
    // live preview while dragging room parts (coverage is recalculated when the drag ends)
    const liveRoom = () => { if (S.rec) { try { S.rec.R = V.resolve(S.venue); } catch { /* ignore */ } } };
    top.addEventListener('wheel', (e) => { e.preventDefault(); S.view.zoom = Math.max(0.4, Math.min(6, S.view.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12))); drawTop(); }, { passive: false });
    top.addEventListener('keydown', (e) => {
      const o = cfg()?.layout.find((x) => x.id === S.sel);
      const ft = findFeature(S.sel);
      if (e.key === 'Delete') {
        if (o) { cfg().layout = cfg().layout.filter((x) => x !== o); S.sel = null; changed(); }
        else if (ft) { ft.arr.splice(ft.arr.indexOf(ft.f), 1); S.sel = null; roomChanged(); paintForm(); }
        return;
      }
      if (!o) return;
      if (e.key === '[' || e.key === ']') { o.aim = (((o.aim || 0) + (e.key === ']' ? 5 : -5) + 540) % 360) - 180; changed(); e.preventDefault(); }
    });

    const changed = () => { recompute(); drawTop(); drawSide(); drawStage(); paintInspector(); paintRight(); paintInputs(); };

    // ------------------------------------------------------------------ tabs, toolbar & inspector
    const paintTabs = () => {
      clear(tabs).append(
        h(`button${S.tab === 'room' ? '.on' : ''}`, { onclick: () => { S.tab = 'room'; paintAll(); } }, 'Room & speakers'),
        h(`button${S.tab === 'stage' ? '.on' : ''}`, { onclick: () => { S.tab = 'stage'; S.edit = false; paintAll(); } }, `Stage plot & inputs${S.plot.items.length ? ` (${SP.inputList(S.plot).length})` : ''}`));
      roomPane.style.display = S.tab === 'room' ? '' : 'none';
      stagePane.style.display = S.tab === 'stage' ? '' : 'none';
    };
    const paintToggles = () => {
      clear(toggles);
      const roomAdd = h('select', h('option', { value: '' }, '+ Room…'), ...Object.entries(FEATURES).map(([k, l]) => h('option', { value: k }, l)));
      roomAdd.onchange = () => { if (roomAdd.value) addFeature(roomAdd.value); roomAdd.value = ''; };
      const roomTools = [roomAdd, h(`button.btn.sm${S.edit ? '.on' : ''}`, { onclick: toggleEdit }, S.edit ? 'Done editing shape' : 'Edit shape'),
        h('button.btn.sm', { title: 'Rotate view 90°', onclick: () => { S.view.rot = (S.view.rot + 1) % 4; drawTop(); } }, '⟳ 90°'),
        h('button.btn.sm', { onclick: () => { S.view = { ...S.view, zoom: 1, panX: 0, panY: 0 }; drawTop(); } }, 'Fit')];
      if (!S.configs.length) { toggles.append(...roomTools); return; }
      const cs = h('select', ...S.configs.map((c, i) => h('option', { value: i }, c.name)));
      cs.value = S.active; cs.onchange = () => { S.active = +cs.value; S.sel = null; changed(); };
      const tg = (k, label) => h(`button.btn.sm${S.show[k] ? '.on' : ''}`, { onclick: () => { S.show[k] = !S.show[k]; paintToggles(); drawTop(); } }, label);
      const add = h('select', h('option', { value: '' }, '+ Add…'), ...Object.entries(TYPES).map(([k, l]) => h('option', { value: k }, l)));
      add.onchange = () => {
        const t = add.value; if (!t) return;
        const Rr = R(), m = cfg().layout.find((o) => o.type === 'main');
        const o = { id: `${t}-u${Date.now()}`, type: t, label: `${TYPES[t]} ${cfg().layout.filter((x) => x.type === t).length + 1}`, x: Rr.stage.x, y: t === 'mic' || t === 'monitor' ? Rr.stage.d - 1 : (Rr.zone.y0 + Rr.zone.y1) / 2, z: t === 'mic' ? 1.6 : t === 'sub' ? 0.3 : t === 'foh' ? 1.2 : Math.min(Rr.mountMax + 0.3, (Rr.H || 9) - 0.4), aim: t === 'mic' ? 180 : 0, tilt: 10 };
        if (['main', 'fill', 'delay', 'monitor'].includes(t)) Object.assign(o, { hDisp: m?.hDisp || V.ASSUMED.hDisp, vDisp: m?.vDisp || V.ASSUMED.vDisp });
        if (t === 'mic') o.pattern = S.venue.gear.mics.pattern;
        cfg().layout.push(o); S.sel = o.id; changed(); add.value = '';
      };
      toggles.append(h('span.small', 'Configuration'), cs,
        h('button.btn.sm', { onclick: () => { const c = structuredClone(cfg()); c.name = `${c.name} (copy)`; S.configs.push(c); S.active = S.configs.length - 1; paintAll(); } }, 'Duplicate'),
        h('button.btn.sm', { onclick: () => { const n = prompt('Configuration name', cfg().name); if (n) { cfg().name = n; paintToggles(); paintRight(); } } }, 'Rename'),
        S.configs.length > 1 ? h('button.btn.sm', { onclick: () => { if (confirm(`Remove configuration "${cfg().name}"?`)) { S.configs.splice(S.active, 1); S.active = 0; paintAll(); } } }, 'Remove') : null,
        add, h('span.vp-sep'),
        tg('heat', 'Level map'), tg('cones', 'Coverage'), tg('gaps', 'Gaps'), tg('risks', 'Risks'), tg('measure', 'Measure points'), ...roomTools,
        h('button.btn.sm', { onclick: () => top.toBlob((b) => download(`${(S.venue.name || 'venue').replace(/[^\w-]+/g, '_')}-${cfg().name.replace(/[^\w-]+/g, '_')}.png`, b)) }, 'Export image'));
    };

    const insVals = {};
    const paintInspector = () => {
      clear(inspector);
      if (S.tab === 'stage') return paintStageInspector();
      const ft = findFeature(S.sel);
      if (ft) return paintFeatureInspector(ft);
      const o = cfg()?.layout.find((x) => x.id === S.sel);
      if (!o) { inspector.append(h('p.small.muted', cfg() ? 'Select an object to see and edit its position, height and aiming.' : S.edit ? 'Drag the square corners to shape the room. Tap a + on a wall to add a corner; double-click a corner to remove it.' : 'Enter the room, then press Generate recommendation. You can add pillars, balconies and doors, or draw the room shape, at any time.')); return; }
      const fld = (k, label, unit, isLen) => {
        const el = h('input', { type: 'number', step: isLen ? 0.1 : 1, value: o[k] == null ? '' : +(isLen ? A.fromMetres(o[k], S.unit) : o[k]).toFixed(isLen ? 2 : 1) });
        el.onchange = () => { o[k] = el.value === '' ? null : isLen ? A.toMetres(+el.value, S.unit) : +el.value; changed(); };
        insVals[k] = () => { el.value = o[k] == null ? '' : +(isLen ? A.fromMetres(o[k], S.unit) : o[k]).toFixed(isLen ? 2 : 1); };
        return h('label.field', h('span', label, h('span.muted', ` (${unit})`)), el);
      };
      const lab = h('input', { type: 'text', value: o.label }); lab.onchange = () => { o.label = lab.value; changed(); };
      const rot = h('input', { type: 'range', min: -180, max: 180, step: 1, value: o.aim || 0 }); rot.oninput = () => { o.aim = +rot.value; recompute(); drawTop(); insVals.aim?.(); }; rot.onchange = changed;
      inspector.append(h('h3', TYPES[o.type], o.delayMs ? h('span.right.small', `starting delay ${o.delayMs} ms (verify by measurement)`) : null),
        h('div.vp-fields', h('label.field', h('span', 'Label'), lab), fld('x', 'Across (from left wall)', S.unit, true), fld('y', 'From stage wall', S.unit, true), fld('z', 'Height', S.unit, true),
          fld('aim', 'Horizontal aim', '° (+ = towards right)', false), ['main', 'fill', 'delay', 'monitor'].includes(o.type) ? fld('tilt', 'Down-tilt', '°', false) : null,
          ['main', 'fill', 'delay', 'monitor'].includes(o.type) ? fld('hDisp', 'Horizontal coverage', '°', false) : null, ['main', 'fill', 'delay', 'monitor'].includes(o.type) ? fld('vDisp', 'Vertical coverage', '°', false) : null),
        h('label.field', h('span', 'Rotate'), rot),
        o.assumed ? h('p.small.sev-warn', 'Coverage angles are assumed — enter this speaker\'s specification.') : null,
        h('div.toolbar', h('button.btn.sm', { onclick: () => { cfg().layout = cfg().layout.filter((x) => x !== o); S.sel = null; changed(); } }, 'Remove object')));
    };
    const paintFeatureInspector = ({ k, f, arr }) => {
      const len = (key, label) => {
        const el = h('input', { type: 'number', step: 0.1, min: 0, value: f[key] == null ? '' : +A.fromMetres(f[key], S.unit).toFixed(2) });
        el.onchange = () => { if (el.value !== '') { f[key] = A.toMetres(+el.value, S.unit); if (k === 'door') { const e = G.nearestEdge(f, G.roomOutline(S.venue)); f.x = e.x; f.y = e.y; } roomChanged(); paintForm(); } };
        insVals[key] = () => { el.value = +A.fromMetres(f[key], S.unit).toFixed(2); };
        return h('label.field', h('span', label, h('span.muted', ` (${S.unit})`)), el);
      };
      const lab = h('input', { type: 'text', value: f.label || '' }); lab.onchange = () => { f.label = lab.value; roomChanged(); paintForm(); };
      const chk = (key, label) => { const el = h('input', { type: 'checkbox', checked: !!f[key] }); el.onchange = () => { f[key] = el.checked; roomChanged(); paintForm(); }; return h('label.check', el, ` ${label}`); };
      inspector.append(h('h3', FEATURES[k]),
        h('div.vp-fields', h('label.field', h('span', 'Label'), lab), len('x', 'Across (from left wall)'), len('y', 'From stage wall'),
          k === 'pillar' ? len('size', 'Diameter / width') : null,
          k === 'balcony' ? [len('w', 'Width'), len('d', 'Depth'), len('z', 'Balcony floor height')] : null,
          k === 'door' ? len('w', 'Door width') : null),
        k === 'pillar' ? chk('square', 'Square column') : null,
        k === 'door' ? chk('exit', 'Emergency exit (must stay clear)') : null,
        h('p.small.muted', k === 'pillar' ? 'Seats with a pillar between them and every speaker are marked: they lose clarity (high frequencies).'
          : k === 'balcony' ? 'Seats on the balcony are checked at balcony height. Seats deep underneath are flagged when the overhang is more than about twice its opening height.'
            : 'Doors snap to the nearest wall. Speakers, stands and the mixer within 1 m of a door are flagged.'),
        h('div.toolbar', h('button.btn.sm', { onclick: () => { arr.splice(arr.indexOf(f), 1); S.sel = null; roomChanged(); paintForm(); } }, `Remove ${FEATURES[k].toLowerCase()}`)));
    };
    const paintInspectorValues = () => { insVals.x?.(); insVals.y?.(); };

    // ------------------------------------------------------------------ stage plot
    const stageView = (c = stg) => {
      const Rr = RD(); if (!Rr) return null;
      const r = c.getBoundingClientRect();
      const bx0 = Rr.stage.x - Rr.stage.w / 2 - 1.2, bx1 = Rr.stage.x + Rr.stage.w / 2 + 1.2, by0 = -0.3, by1 = Rr.stage.d + 2.2;
      const sc = Math.min((r.width - 24) / (bx1 - bx0), (r.height - 24) / (by1 - by0));
      const ox = (r.width - (bx1 - bx0) * sc) / 2, oy = (r.height - (by1 - by0) * sc) / 2;
      return { Rr, sc, P: (x, y) => [ox + (x - bx0) * sc, oy + (y - by0) * sc], W: (sx, sy) => [(sx - ox) / sc + bx0, (sy - oy) / sc + by0] };
    };
    const drawStage = (c = stg, paper = false) => {
      if (!paper && S.tab !== 'stage') return;
      const Rs = RD();
      if (!paper && Rs) { // canvas height follows the stage's proportions (no empty bands on narrow screens)
        const wpx = c.getBoundingClientRect().width || 600, ar = (Rs.stage.d + 2.5) / (Rs.stage.w + 2.4);
        c.style.height = `${Math.round(Math.max(240, Math.min(560, (wpx - 24) * ar + 24)))}px`;
      }
      const { ctx, w, h: hh } = fitCanvas(c);
      const K = palette(paper);
      ctx.clearRect(0, 0, w, hh);
      if (paper) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hh); }
      const sv = stageView(c);
      if (!sv) { ctx.fillStyle = K.muted; ctx.font = '14px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText('Enter the room size and stage first.', w / 2, hh / 2); return; }
      // stage view is drawn into the on-screen canvas size; for paper the same bounds are reused
      const { Rr, sc, P } = sv;
      const outline = G.roomOutline(S.venue);
      ctx.save(); ctx.beginPath(); outline.forEach((p, i) => { const [a, b] = P(p.x, p.y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.closePath();
      ctx.fillStyle = K.panel2; ctx.fill(); ctx.strokeStyle = K.ink; ctx.lineWidth = 2; ctx.stroke(); ctx.clip();
      const [s0, s1] = P(Rr.stage.x - Rr.stage.w / 2, 0), [s2, s3] = P(Rr.stage.x + Rr.stage.w / 2, Rr.stage.d);
      ctx.fillStyle = K.raised; ctx.fillRect(s0, s1, s2 - s0, s3 - s1); ctx.strokeStyle = K.line2; ctx.lineWidth = 1; ctx.strokeRect(s0, s1, s2 - s0, s3 - s1);
      ctx.restore();
      ctx.fillStyle = K.muted; ctx.font = '11px Segoe UI'; ctx.textAlign = 'center';
      ctx.fillText('BACK OF STAGE', (s0 + s2) / 2, s1 - 6 > 0 ? s1 - 6 : s1 + 12); ctx.fillText('AUDIENCE ↓', (s0 + s2) / 2, s3 + 30);
      // speakers, mics and wedges from the room layout, for reference
      if (cfg()) for (const o of cfg().layout) if (['main', 'sub', 'monitor', 'fill'].includes(o.type)) {
        const [a, b] = P(o.x, o.y); if (a < -20 || b < -20 || a > w + 20 || b > hh + 20) continue;
        ctx.globalAlpha = 0.45; ctx.fillStyle = o.type === 'monitor' ? K.good : o.type === 'mic' ? K.warn : K.ink2;
        ctx.beginPath(); ctx.arc(a, b, o.type === 'mic' ? 4 : 7, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
        ctx.fillStyle = K.muted; ctx.font = '10px Segoe UI'; ctx.fillText(o.label, a, b + 16);
      }
      // stage box
      const sb = SP.stageBoxPos(Rr, S.plot, cfg()?.layout || []);
      { const [a, b] = P(sb.x, sb.y); ctx.fillStyle = K.ink2; ctx.fillRect(a - 13, b - 9, 26, 18); ctx.fillStyle = K.bg; ctx.font = '600 10px Segoe UI'; ctx.fillText('SB', a, b + 4); }
      // performers
      const rows = SP.inputList(S.plot);
      for (const it of S.plot.items) {
        const p = SP.PERFORMERS[it.kind], [sw, sd] = p?.size || [0.9, 0.9], [a, b] = P(it.x, it.y), sel = it.id === S.psel && !paper;
        ctx.save(); ctx.translate(a, b); ctx.rotate(((it.aim || 0) * Math.PI) / 180);
        ctx.fillStyle = paper ? '#dff3f4' : 'rgba(31,202,210,.18)'; ctx.strokeStyle = sel ? K.ink : K.accent; ctx.lineWidth = sel ? 2.5 : 1.5;
        ctx.beginPath(); ctx.roundRect(-sw * sc / 2, -sd * sc / 2, sw * sc, sd * sc, 6); ctx.fill(); ctx.stroke();
        ctx.fillStyle = K.accent; ctx.beginPath(); ctx.moveTo(-5, sd * sc / 2 - 2); ctx.lineTo(5, sd * sc / 2 - 2); ctx.lineTo(0, sd * sc / 2 + 5); ctx.fill(); // facing the audience
        ctx.restore();
        const chs = rows.filter((r) => r.item === it).map((r) => r.ch);
        ctx.fillStyle = K.ink; ctx.font = `${sel ? 700 : 600} ${sc < 40 ? 10 : 11}px Segoe UI`; ctx.textAlign = 'center';
        // shorten long names to fit, keeping a trailing number ("Vocalist 2" → "Voca… 2")
        const room = Math.max(34, sw * sc + 6), [, base0, num = ''] = it.label.match(/^(.*?)((?: \d+)?)$/);
        let base = base0, name = it.label;
        while (base.length > 2 && ctx.measureText(name).width > room) { base = base.slice(0, -1); name = `${base}…${num}`; }
        ctx.fillText(name, a, b - 2);
        ctx.fillStyle = K.muted; ctx.font = '10px Segoe UI';
        ctx.fillText(chs.length ? `ch ${chs.length > 1 ? `${chs[0]}–${chs[chs.length - 1]}` : chs[0]}` : '', a, b + 11);
        if (it.monitor) { ctx.fillStyle = K.good; ctx.beginPath(); ctx.arc(a + sw * sc / 2 - 2, b - sd * sc / 2 + 2, 9, 0, 7); ctx.fill(); ctx.fillStyle = K.bg; ctx.font = '600 9px Segoe UI'; ctx.fillText(`M${it.monitor}`, a + sw * sc / 2 - 2, b - sd * sc / 2 + 5); }
      }
      if (!S.plot.items.length && !paper) { ctx.fillStyle = K.muted; ctx.font = '13px Segoe UI'; ctx.fillText('Add performers with “+ Add performer…”.', (s0 + s2) / 2, (s1 + s3) / 2 + 4); }
      const m1 = 1 * sc; ctx.strokeStyle = K.ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(12, hh - 10); ctx.lineTo(12 + m1, hh - 10); ctx.stroke(); ctx.fillStyle = K.ink; ctx.textAlign = 'left'; ctx.font = '10px Segoe UI'; ctx.fillText('1 m', 12, hh - 15);
    };
    let sdrag = null;
    stg.addEventListener('pointerdown', (e) => {
      const sv = stageView(); if (!sv) return;
      const r = stg.getBoundingClientRect(), [x, y] = sv.W(e.clientX - r.left, e.clientY - r.top), tol = (e.pointerType === 'touch' ? 0.45 : 0.3);
      const it = [...S.plot.items].reverse().find((i) => { const [sw, sd] = SP.PERFORMERS[i.kind]?.size || [0.9, 0.9]; return Math.abs(i.x - x) < sw / 2 + tol * 0.3 && Math.abs(i.y - y) < sd / 2 + tol * 0.3; });
      const sb = SP.stageBoxPos(sv.Rr, S.plot, cfg()?.layout || []);
      if (it) { S.psel = it.id; sdrag = { it, dx: it.x - x, dy: it.y - y }; }
      else if (Math.hypot(sb.x - x, sb.y - y) < tol + 0.2) { S.plot.stageBox = { ...sb }; sdrag = { it: S.plot.stageBox, dx: sb.x - x, dy: sb.y - y }; }
      else S.psel = null;
      stg.setPointerCapture(e.pointerId); drawStage(); paintInspector();
    });
    stg.addEventListener('pointermove', (e) => {
      if (!sdrag) return;
      const sv = stageView(), r = stg.getBoundingClientRect(), [x, y] = sv.W(e.clientX - r.left, e.clientY - r.top);
      sdrag.it.x = Math.round((x + sdrag.dx) * 10) / 10; sdrag.it.y = Math.round((y + sdrag.dy) * 10) / 10; delete sdrag.it.overflow; drawStage();
    });
    const sEnd = () => { if (sdrag) { sdrag = null; paintInputs(); paintRight(); } };
    stg.addEventListener('pointerup', sEnd); stg.addEventListener('pointercancel', sEnd);

    const paintStageTools = () => {
      const add = h('select', h('option', { value: '' }, '+ Add performer…'), ...SP.KIND_LIST.map(([k, l]) => h('option', { value: k }, l)));
      add.onchange = () => {
        const Rr = RD(); if (!Rr) { toast('Enter the room size and stage first.'); add.value = ''; return; }
        const { x, y, full } = SP.placeOnStage(add.value, Rr.stage, S.plot.items);
        if (full) toast('The stage is full — drag the new performer to where it fits, or make the stage bigger.', 5000);
        const it = SP.markOverflow(SP.newItem(add.value, x, y, S.plot.items), full);
        S.plot.items.push(it); S.psel = it.id; add.value = ''; paintTabs(); drawStage(); paintInspector(); paintInputs(); paintRight();
      };
      clear(stageTools).append(add,
        h('button.btn.sm', { title: 'Drums, bass, guitars, keys, vocals, speech, playback', onclick: () => { S.plot.items = SP.standardOrder(S.plot.items); paintInputs(); drawStage(); paintRight(); } }, 'Standard order'),
        S.plot.items.length ? h('button.btn.sm', { onclick: () => { if (confirm('Remove every performer from the stage plot?')) { S.plot = { ...SP.defaultPlot(), stageBox: S.plot.stageBox }; S.psel = null; paintAll(); } } }, 'Clear') : null,
        h('span.vp-sep'),
        h('button.btn.sm', { onclick: () => stg.toBlob((b) => download(`${(S.venue.name || 'venue').replace(/[^\w-]+/g, '_')}-stage-plot.png`, b)) }, 'Export image'));
    };
    const paintStageInspector = () => {
      const it = S.plot.items.find((i) => i.id === S.psel);
      if (!it) { inspector.append(h('p.small.muted', 'Select a performer to change it, give it a monitor mix, or move it in the channel order.')); return; }
      const lab = h('input', { type: 'text', value: it.label }); lab.onchange = () => { it.label = lab.value; drawStage(); paintInputs(); };
      const kind = h('select', ...SP.KIND_LIST.map(([k, l]) => h('option', { value: k }, l))); kind.value = it.kind; kind.onchange = () => { it.kind = kind.value; drawStage(); paintInputs(); paintTabs(); paintRight(); };
      const mon = h('select', h('option', { value: '' }, 'No monitor'), ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => h('option', { value: n }, `Mix ${n}`))); mon.value = it.monitor || ''; mon.onchange = () => { it.monitor = mon.value ? +mon.value : null; drawStage(); paintInputs(); };
      const voc = h('input', { type: 'checkbox', checked: !!it.vocal }); voc.onchange = () => { it.vocal = voc.checked; drawStage(); paintInputs(); paintTabs(); paintRight(); };
      const rot = h('input', { type: 'range', min: -180, max: 180, step: 5, value: it.aim || 0 }); rot.oninput = () => { it.aim = +rot.value; drawStage(); };
      const i = S.plot.items.indexOf(it), move = (d) => { const j = i + d; if (j < 0 || j >= S.plot.items.length) return; [S.plot.items[i], S.plot.items[j]] = [S.plot.items[j], S.plot.items[i]]; paintInspector(); paintInputs(); drawStage(); };
      inspector.append(h('h3', SP.PERFORMERS[it.kind]?.label || 'Performer'),
        h('div.vp-fields', h('label.field', h('span', 'Name'), lab), h('label.field', h('span', 'Type'), kind), h('label.field', h('span', 'Monitor'), mon)),
        !['vocal', 'wireless', 'speaker', 'lectern', 'choir', 'playback'].includes(it.kind) ? h('label.check', voc, ' Also sings (adds a vocal mic)') : null,
        h('label.field', h('span', 'Rotate'), rot),
        h('div.toolbar', h('button.btn.sm', { disabled: i === 0, onclick: () => move(-1) }, '↑ Earlier channels'), h('button.btn.sm', { disabled: i === S.plot.items.length - 1, onclick: () => move(1) }, '↓ Later channels'),
          h('button.btn.sm', { onclick: () => { S.plot.items.splice(i, 1); S.psel = null; paintAll(); } }, 'Remove')));
    };
    const paintInputs = () => {
      clear(inputBox);
      const rows = SP.inputList(S.plot);
      if (!rows.length) return;
      const ov = (r, key, val) => { S.plot.overrides[r.key] = { ...S.plot.overrides[r.key], [key]: val }; };
      const cell = (r, key) => { const el = h('input', { type: 'text', value: r[key] }); el.onchange = () => { ov(r, key, el.value); paintInputs(); paintRight(); drawStage(); }; return el; };
      const p48 = (r) => { const el = h('input', { type: 'checkbox', checked: !!r.p48, title: 'Phantom power +48 V' }); el.onchange = () => { ov(r, 'p48', el.checked); paintRight(); }; return el; };
      const mixes = SP.monitorMixes(S.plot);
      inputBox.append(h('h3', `Input list (${rows.length} channel${rows.length > 1 ? 's' : ''})`),
        h('div.vp-table', h('table.t.vp-inputs', h('tr', h('th', 'Ch'), h('th', 'Name'), h('th', 'Mic / DI'), h('th', 'Stand'), h('th', '48V'), h('th', 'Stage box')),
          ...rows.map((r) => h('tr', h('td', String(r.ch)), h('td', cell(r, 'name')), h('td', cell(r, 'mic')), h('td', cell(r, 'stand')), h('td', p48(r)), h('td.muted', r.box))))),
        h('p.small.muted', 'Suggested mics and stands are common starting points — change any cell to match what you have.'),
        h('h3', 'Monitor mixes'), mixes.length ? h('ul.vp-list', ...mixes.map((m) => h('li', h('b', `Mix ${m.mix}: `), m.who.join(', ')))) : h('p.small.muted', 'Give performers a monitor mix in the panel below the plan.'));
    };

    // ------------------------------------------------------------------ results panel
    const paintRight = () => {
      clear(right);
      if (S.tab === 'stage') return paintStageRight();
      if (!S.rec || !cfg()) {
        right.append(h('h2', 'Recommendations'), h('p.small.muted', 'Generate a recommendation to see coverage, delays, safety notes and risks.'));
        return paintSave();
      }
      const r = S.rec, m = met;
      const mains = cfg().layout.filter((o) => o.type === 'main');
      const dist = mains.length >= 2 ? Math.abs(mains[mains.length - 1].x - mains[0].x) : null;
      const L = (x) => `${f1(A.fromMetres(x, S.unit), 1)} ${S.unit}`;
      if (S.stale) right.append(h('p.callout', { style: { marginBottom: '8px' } }, h('b', 'Room changed. '), 'Coverage below is up to date for the speakers as placed. Press “Recalculate recommendation” for new speaker positions and notes.'));
      right.append(h('h2', 'Estimated results', h('span.right.badge', 'geometric')),
        h('dl.kv',
          h('dt', 'Audience in nominal coverage'), h('dd', `${f1(m.coverage * 100, 0)} %`),
          h('dt', 'Direct-level spread (5–95 %)'), h('dd', m.spread == null ? '—' : `${f1(m.spread, 1)} dB`),
          h('dt', 'Front-to-back (centre line)'), h('dd', m.frontToBack == null ? '—' : `${f1(m.frontToBack, 1)} dB`),
          m.ev.shadowed?.length ? [h('dt', 'Seats with no line of sight'), h('dd', `${f1((m.ev.shadowed.length / m.ev.pts.length) * 100, 0)} %`)] : null,
          m.backSpl != null ? [h('dt', 'Max SPL at last row (theoretical)'), h('dd', `${f1(m.backSpl, 0)} dB SPL`)] : null,
          dist != null ? [h('dt', 'Main speaker separation'), h('dd', L(dist))] : null,
          mains[0] ? [h('dt', 'Mains: height / tilt / toe-in'), h('dd', `${L(mains[0].z)} · ${f1(mains[0].tilt, 1)}° · ${f1(Math.abs(mains[0].aim), 1)}°`)] : null,
          r.R.drawn ? [h('dt', 'Floor area (drawn shape)'), h('dd', `${f1(r.R.area, 0)} m²`)] : null,
          r.rt ? [h('dt', 'Estimated reverberation (mid)'), h('dd', `${f1(r.rt.mid, 2)} s (materials estimate)`), h('dt', 'Estimated critical distance'), h('dd', L(r.rt.Dc))] : null));
      if (S.configs.length > 1) {
        right.append(h('h3', 'Compare configurations'), h('table.t', h('tr', h('th', ''), h('th', 'Coverage'), h('th', 'Spread'), h('th', 'Risks')),
          ...S.configs.map((c, i) => { const mm = V.metrics(r.R, c.layout); return h(`tr${i === S.active ? '.on' : ''}`, h('td', c.name), h('td', `${f1(mm.coverage * 100, 0)}%`), h('td', `${f1(mm.spread, 1)} dB`), h('td', String(mm.risks.length))); })));
      }
      if (m.risks.length) right.append(h('h3', 'Risks in this configuration'), h('ul.cmp-list', ...m.risks.map((x) => h(`li.sev-${x.sev === 'critical' ? 'critical' : x.sev === 'warn' ? 'warn' : 'info'}`, x.text))));
      right.append(h('h3', 'Recommendations'), h('ul.vp-list', ...r.notes.map((n) => h('li', n))));
      right.append(h('h3', 'Measure here after setting up'), h('ul.vp-list', ...r.measure.map((x) => h('li', x.label))));
      right.append(h('h3', 'Assumptions'), h('ul.vp-list.small', ...r.R.assumptions.map((n) => h('li', n)), S.venue.obstacles ? h('li', `Other notes (not modelled): ${S.venue.obstacles}.`) : null));
      right.append(h('h3', 'Safety'), h('ul.cmp-list', ...r.warnings.map((x) => h('li.sev-warn', x))));
      paintSave();
    };
    const paintStageRight = () => {
      const Rr = RD();
      if (!Rr) { right.append(h('h2', 'Cables & checklist'), h('p.small.muted', 'Enter the room and stage first.')); return paintSave(); }
      const layout = cfg()?.layout || [];
      const { runs } = SP.cableRuns(Rr, layout, S.plot), list = SP.checklist(Rr, layout, S.plot, runs);
      const bySize = runs.filter((r) => /XLR/.test(r.kind)).reduce((m, r) => m.set(r.size ?? '100+', (m.get(r.size ?? '100+') || 0) + 1), new Map());
      const snake = runs.find((r) => /snake/.test(r.kind));
      right.append(h('h2', 'Cables & checklist', h('span.right.badge', 'estimate')),
        !cfg() ? h('p.small.muted', 'Generate a speaker recommendation to include speaker cables and the FOH run.') : null,
        h('dl.kv', snake ? [h('dt', 'Stage box → FOH'), h('dd', `${f1(A.fromMetres(snake.metres, S.unit), 0)} ${S.unit} (take ${snake.size ?? '100+'} m)`)] : null,
          ...[...bySize.entries()].sort((a, b) => (+a[0] || 999) - (+b[0] || 999)).flatMap(([s, q]) => [h('dt', `XLR ${s} m`), h('dd', `× ${q}`)])),
        h('p.small.muted', 'Lengths follow the floor with 10 % slack. Measure the real routes on site.'),
        h('h3', 'Checklist'), h('ul.vp-list', ...list.map((r) => h('li', h('b', r.qty !== '' ? `${r.qty} × ` : ''), r.item, r.note ? h('span.muted', ` — ${r.note}`) : null))));
      paintSave();
    };

    const paintSave = () => {
      right.append(h('h3', 'Save & print'), h('div.toolbar',
        h('button.btn.primary', { onclick: save }, S.venueId ? 'Save changes' : 'Save to Venue Memory'),
        S.venueId ? h('button.btn', { onclick: () => { S.venueId = null; save(); } }, 'Save as new venue') : null,
        h('button.btn', { onclick: print }, 'Print setup plan')),
        h('p.small.muted', 'Print, or choose “Save as PDF” in the print window, to give the crew the floor plan, positions, stage plot, input list, cables and checklist.'));
    };
    const save = async () => {
      if (!S.venue.name) { const n = prompt('Venue name', S.venue.type || 'My venue'); if (!n) return; S.venue.name = n; paintForm(); }
      const body = { name: S.venue.name, venue: S.venue, configs: S.configs, active: S.active, stagePlot: S.plot, updatedPlan: Date.now() };
      try {
        if (S.venueId) await api('PUT', `/api/venues/${S.venueId}`, body);
        else { const r = await api('POST', '/api/venues', { ...body, notes: '', knownFreqs: [], corrections: [], mixerSettings: '', soundchecks: [], events: [] }); S.venueId = r.id; }
        toast('Saved to Venue Memory.'); paintRight(); loadSaved();
      } catch { toast('Could not save the venue.'); }
    };

    // render a canvas off screen at a fixed size, for paper
    const snapshot = (w, hh, draw) => {
      const c = h('canvas', { style: { position: 'fixed', left: '-10000px', top: '0', width: `${w}px`, height: `${hh}px` } });
      document.body.append(c);
      try { draw(c); return c.toDataURL('image/png'); } finally { c.remove(); }
    };
    const print = () => {
      if (!S.rec || !cfg()) { toast('Generate a recommendation first — the plan prints the speaker layout.'); return; }
      const v = S.venue, ratio = v.L / v.W, tw = 1000, th = Math.round(Math.max(420, Math.min(1300, (tw - 40) * ratio + 40)));
      const prevSel = S.sel, prevEdit = S.edit; S.sel = null; S.edit = false;
      const images = {
        top: snapshot(tw, th, (c) => drawTop(c, true)),
        side: snapshot(1000, 260, (c) => drawSide(c, true)),
        stage: S.plot.items.length ? snapshot(1000, 560, (c) => drawStage(c, true)) : null,
      };
      S.sel = prevSel; S.edit = prevEdit;
      printPlan({ venue: v, unit: S.unit, R: S.rec.R, cfg: cfg(), rec: S.rec, met, plot: S.plot, images });
    };

    const paintAll = () => { recompute(); paintTabs(); paintToggles(); paintStageTools(); drawTop(); drawSide(); drawStage(); paintInspector(); paintRight(); paintInputs(); };
    paintLeft(); paintAll(); loadSaved();
    const ro = new ResizeObserver(() => { drawTop(); drawSide(); drawStage(); });
    ro.observe(top); ro.observe(side); ro.observe(stg);
    return { unmount() { ro.disconnect(); } };
  },
};
