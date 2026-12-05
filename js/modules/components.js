// Shared AudioSense UI components: comment feed, indicator tiles, region balance chart, verdict card.
import { h, clear, clock, sevClass, confLabel, mmss } from '../core/ui.js';
import { hzLabel } from '../dsp/features.js';
import { scoreLabel } from '../dsp/analyzer.js';
import { engine } from '../core/engine.js';
import { settings } from '../core/store.js';

export function commentEl(c, { onClick, star = true, fileTime = false } = {}) {
  const el = h(`div.cmt.${sevClass(c.category)}${c.status === 'resolved' ? '.resolved' : ''}${onClick ? '.clickable' : ''}`,
    { onclick: onClick ? () => onClick(c) : null },
    h('div.ts', fileTime ? mmss(c.t) : clock(c.time || Date.now())),
    h('div.tt', c.title),
    star ? h(`button.star${c.bookmarked ? '.on' : ''}`, { title: c.bookmarked ? 'Remove bookmark' : 'Bookmark this observation', onclick: (e) => { e.stopPropagation(); engine.setBookmark(c, !c.bookmarked); } }, c.bookmarked ? '★' : '☆') : h('span'),
    c.text ? h('div.tx', c.text) : null,
    c.recommendation ? h('div.rc', c.recommendation) : null,
    h('div.meta',
      c.category === 'critical' ? h('span', 'Critical') : c.category === 'warn' ? h('span', `Severity: ${c.severity}`) : null,
      c.freq ? h('span', hzLabel(c.freq)) : null,
      c.confidence != null ? h('span', `${Math.round(c.confidence * 100)}% · ${confLabel(c.confidence)}`) : null,
      settings.mode === 'pro' && c.value ? h('span', c.value) : null,
      c.status === 'open' ? h('span', 'Open') : c.status === 'resolved' ? h('span', 'Resolved') : null));
  return el;
}

/** Live comment feed bound to the engine. filter: all | alerts | obs | bookmarked */
export function liveFeed(container, { filter = 'all', limit = 120, compact = false } = {}) {
  let f = filter, paused = false, pausedAt = 0;
  const list = h('div.feed', { style: { maxHeight: compact ? '360px' : 'calc(100vh - 260px)' } });
  const seg = h('div.seg', ...[['all', 'All'], ['alerts', 'Alerts'], ['obs', 'Observations'], ['bookmarked', '★ Saved']].map(([k, l]) =>
    h(`button${k === f ? '.on' : ''}`, { onclick: (e) => { f = k; [...seg.children].forEach((b) => b.classList.remove('on')); e.target.classList.add('on'); render(); } }, l)));
  const pauseBtn = h('button.btn.sm', { onclick: () => { paused = !paused; pausedAt = engine.comments.length; pauseBtn.textContent = paused ? 'Resume comments' : 'Pause comments'; pauseBtn.classList.toggle('on', paused); render(); } }, 'Pause comments');
  const info = h('div.small.muted');
  container.append(h('div.row', { style: { marginBottom: '10px' } }, seg, pauseBtn), info, list);
  const render = () => {
    clear(list);
    let items = engine.comments;
    if (paused) items = items.slice(items.length - pausedAt).filter((c) => !c.urgent).concat(items.filter((c) => c.urgent)).sort((a, b) => b.time - a.time);
    if (f === 'alerts') items = items.filter((c) => c.urgent || c.category === 'critical');
    if (f === 'obs') items = items.filter((c) => !c.urgent && c.category !== 'critical');
    if (f === 'bookmarked') items = items.filter((c) => c.bookmarked);
    info.textContent = paused ? 'Comments paused — critical alerts still appear.' : '';
    if (!items.length) {
      list.append(h('div.feed-empty', engine.running ? (f === 'all' ? 'Listening… the sound engineer will comment when there is something useful to say.' : 'Nothing here yet.') : 'Start listening to receive live comments.'));
      return;
    }
    for (const c of items.slice(0, limit)) list.append(commentEl(c));
  };
  const on = () => render();
  engine.addEventListener('comments', on);
  engine.addEventListener('status', on);
  render();
  return { unmount: () => { engine.removeEventListener('comments', on); engine.removeEventListener('status', on); } };
}

export function indicatorsEl(inds) {
  const wrap = h('div.indicators');
  for (const i of inds || []) {
    const na = i.score == null;
    const color = na ? 'var(--faint)' : i.score >= 70 ? 'var(--good)' : i.score >= 55 ? 'var(--accent)' : i.score >= 40 ? 'var(--warn)' : 'var(--crit)';
    wrap.append(h(`div.ind${na ? '.na' : ''}`, { title: i.basis },
      h('div.t', h('span', i.label), h('span.badge.est', 'est.')),
      h('div.v', na ? i.text : `${scoreLabel(i.score)}`, na ? null : h('span.small.muted', { style: { fontWeight: 400 } }, `  ≈${i.score}`)),
      h('div.bar', h('i', { style: { width: `${na ? 0 : i.score}%`, background: color } })),
      h('div.d', na ? i.basis : i.text)));
  }
  return wrap;
}

export function bandsEl(bands) {
  const wrap = h('div.bands-wrap', h('div.bands', ...(bands || []).map((b) => {
    const v = b.dev;
    const col = h('div.col');
    if (v != null) {
      const mag = Math.min(12, Math.abs(v)) / 12 * 50;
      Object.assign(col.style, v >= 0 ? { bottom: '50%', height: `${mag}%` } : { top: '50%', height: `${mag}%` });
      col.style.background = Math.abs(v) > 6 ? 'var(--warn)' : Math.abs(v) > 3.5 ? 'var(--accent)' : 'var(--accent2)';
    }
    return h('div.b', { title: `${b.label} (${hzLabel(b.lo)}–${hzLabel(b.hi)}): ${v == null ? 'not available' : `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB vs reference`}` },
      h('div.zero'), col, h('div.lb', b.label.split(' ')[0].replace('Sibilance', 'Sibil.')));
  })));
  return wrap;
}

export function verdictEl(a, { big = false } = {}) {
  const s = a?.summary;
  const top = s?.topIssue;
  const cls = !a || !a.active || a.insufficient ? 'sev-info' : top ? (top.severity === 'critical' ? 'sev-critical' : 'sev-warn') : 'sev-good';
  const el = h(`div.verdict.${cls}`);
  el.append(h('div.lab', 'Current sound characteristic'));
  el.append(h('div.char', { style: big ? { fontSize: '32px' } : null }, s ? s.characteristic : engine.running ? 'Listening…' : 'Not listening'));
  if (s?.observation) el.append(h('div.lab', 'Observation'), h('div.obs', s.observation));
  if (s?.recommendation) el.append(h('div.lab', { style: { marginBottom: '4px' } }, 'Recommendation'), h('div.rec', s.recommendation));
  return el;
}
