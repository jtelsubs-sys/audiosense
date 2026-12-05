// AudioSense phone version — the phone's own database (IndexedDB) behind the same /api/... calls the PC server
// answers, so the shared engine and analysis code run unchanged. Nothing leaves the phone.
// Export/import use the PC's file format (datasync.py): files move PC → phone and phone → PC without duplicates.

const DB_NAME = 'audiosense';
const COLLECTIONS = ['venues', 'equipment', 'packages', 'profiles', 'sessions', 'comparisons', 'soundchecks'];
const DEVICE_SETTINGS = new Set(['deviceId', 'deviceLabel', 'sampleRate', 'channel', 'sourceKind', 'calibration', 'calibrationDb', 'mixerConn', 'liveOrder']);
const COMMENT_COLS = ['ts', 'category', 'key', 'title', 'text', 'recommendation', 'freq', 'confidence', 'severity', 'status', 'urgent', 'bookmarked', 'client_id'];
const FORMAT = 'audiosense-export', FORMAT_VERSION = 1;

let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB_NAME, 1);
    rq.onupgradeneeded = () => {
      const db = rq.result;
      for (const c of COLLECTIONS) db.createObjectStore(c, { keyPath: 'id', autoIncrement: true });
      const cm = db.createObjectStore('comments', { keyPath: 'id', autoIncrement: true });
      cm.createIndex('session', 'session_id');
      cm.createIndex('client', 'client_id');
      db.createObjectStore('kv'); // settings + meta
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
  return dbp;
}
const done = (rq) => new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
async function tx(stores, mode, fn) {
  const db = await open();
  const t = db.transaction(stores, mode);
  const out = await fn(...(Array.isArray(stores) ? stores : [stores]).map((s) => t.objectStore(s)));
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return out;
}
const now = () => Date.now() / 1000;
// records are stored as { id, created, updated, data } like the PC database
const toObj = (r) => ({ ...r.data, id: r.id, created: r.created, updated: r.updated });

async function machineId() {
  let id = await tx('kv', 'readonly', (kv) => done(kv.get('meta:machine_id')));
  if (!id) { id = 'phone-' + crypto.getRandomValues(new Uint32Array(2)).join('').slice(0, 12); await tx('kv', 'readwrite', (kv) => done(kv.put(id, 'meta:machine_id'))); }
  return id;
}

// ------------------------------------------------------------------------------------------- API
export async function localApi(method, url, body) {
  const parts = url.replace(/^\/api\//, '').split('?')[0].split('/').filter(Boolean);
  const [c, id, sub] = parts;
  if (parts[0] === 'settings') {
    if (method === 'PUT') await tx('kv', 'readwrite', (kv) => Promise.all(Object.entries(body || {}).map(([k, v]) => done(kv.put(v, 'set:' + k)))));
    return tx('kv', 'readonly', async (kv) => {
      const keys = (await done(kv.getAllKeys())).filter((k) => String(k).startsWith('set:'));
      const vals = await Promise.all(keys.map((k) => done(kv.get(k))));
      return Object.fromEntries(keys.map((k, i) => [k.slice(4), vals[i]]));
    });
  }
  if (parts[0] === 'health') return { app: 'AudioSense', version: 'phone', data: 'this phone (browser storage)' };
  if (parts[0] === 'mixer') return { connected: false, readOnly: true, phone: true };
  if (parts[0] === 'remote') return { running: false };
  if (parts[0] === 'system') return { cpuCount: navigator.hardwareConcurrency || null, cpuPct: null, memPct: null, gpu: null };
  if (parts[0] === 'export' && method === 'GET') return exportData();
  if (parts[0] === 'import') return parts[1] === 'preview' ? summarize(body?.payload) : importData(body?.payload, !!body?.includeSettings);
  if (c === 'comments' && id && method === 'PUT') {
    return tx('comments', 'readwrite', async (cm) => {
      let r = await done(cm.index('client').get(id));
      if (!r && /^\d+$/.test(id)) r = await done(cm.get(Number(id)));
      if (r) { for (const k of ['bookmarked', 'status']) if (k in (body || {})) r[k] = body[k]; await done(cm.put(r)); }
      return { ok: true };
    });
  }
  if (!COLLECTIONS.includes(c)) throw new Error('Not available in the phone version.');
  if (!id) {
    if (method === 'GET') {
      const rows = (await tx(c, 'readonly', (s) => done(s.getAll()))).map(toObj).sort((a, b) => b.updated - a.updated);
      if (c === 'sessions') {
        const cms = await tx('comments', 'readonly', (s) => done(s.getAll()));
        const n = {}; for (const x of cms) n[x.session_id] = (n[x.session_id] || 0) + 1;
        rows.forEach((r) => { r.commentCount = n[r.id] || 0; });
      }
      return rows;
    }
    if (method === 'POST') {
      const data = { ...(body || {}) }; delete data.id;
      const t = now();
      const nid = await tx(c, 'readwrite', (s) => done(s.add({ created: t, updated: t, data })));
      return { ...data, id: nid, created: t, updated: t };
    }
  }
  const oid = Number(id);
  if (c === 'sessions' && sub === 'comments') {
    if (method === 'POST') {
      await tx('comments', 'readwrite', (cm) => Promise.all((body || []).map((it) => done(cm.add({
        session_id: oid, ts: it.time, category: it.category, key: it.key, title: it.title, text: it.text, recommendation: it.recommendation,
        freq: it.freq, confidence: it.confidence, severity: it.severity, status: it.status, urgent: it.urgent ? 1 : 0, bookmarked: it.bookmarked ? 1 : 0, client_id: it.id,
      })))));
      return { ok: true, count: (body || []).length };
    }
    return (await tx('comments', 'readonly', (cm) => done(cm.index('session').getAll(oid)))).sort((a, b) => a.ts - b.ts);
  }
  if (c === 'sessions' && sub === 'close') return { ok: true };
  return tx(c === 'sessions' && method === 'DELETE' ? [c, 'comments'] : c, 'readwrite', async (s, cm) => {
    const r = await done(s.get(oid));
    if (!r) throw new Error('not found');
    if (method === 'GET') return toObj(r);
    if (method === 'PUT') {
      const data = { ...r.data, ...(body || {}) }; for (const k of ['id', 'created', 'updated']) delete data[k];
      r.data = data; r.updated = now(); await done(s.put(r)); return toObj(r);
    }
    if (method === 'DELETE') {
      await done(s.delete(oid));
      if (cm) for (const k of await done(cm.index('session').getAllKeys(oid))) await done(cm.delete(k));
      return { ok: true };
    }
    throw new Error('method not allowed');
  });
}

// ------------------------------------------------------------------------------------ export/import
async function exportData() {
  const mid = await machineId();
  const out = { format: FORMAT, formatVersion: FORMAT_VERSION, app: 'AudioSense', appVersion: 'phone', exported: now(), machine: mid, collections: {}, comments: {}, settings: {} };
  for (const c of COLLECTIONS) {
    const rows = await tx(c, 'readonly', (s) => done(s.getAll()));
    out.collections[c] = rows.map((r) => ({ id: r.id, created: r.created, updated: r.updated, data: { ...r.data, uid: r.data.uid || `${mid}:${c}:${r.id}` } }));
  }
  const cms = await tx('comments', 'readonly', (s) => done(s.getAll()));
  for (const x of cms) (out.comments[String(x.session_id)] ||= []).push(Object.fromEntries(COMMENT_COLS.map((k) => [k, x[k] ?? null])));
  out.settings = await localApi('GET', '/api/settings');
  return out;
}

function validate(p) {
  if (!p || typeof p !== 'object' || p.format !== FORMAT) throw new Error('This is not an AudioSense export file.');
  if ((Number(p.formatVersion) || 0) > FORMAT_VERSION) throw new Error('This export was made by a newer AudioSense version — update first.');
  if (!p.collections || typeof p.collections !== 'object') throw new Error('The export file is damaged (no collections).');
}

function summarize(p) {
  validate(p);
  return {
    machine: p.machine, exported: p.exported, appVersion: p.appVersion,
    counts: Object.fromEntries(COLLECTIONS.map((c) => [c, (p.collections[c] || []).length])),
    comments: Object.values(p.comments || {}).reduce((a, v) => a + v.length, 0),
    settings: Object.keys(p.settings || {}).filter((k) => !DEVICE_SETTINGS.has(k)).length,
  };
}

async function importData(p, includeSettings) {
  validate(p);
  const mid = await machineId();
  const added = {}, skipped = {}, idmap = {}, newSessions = {};
  for (const c of COLLECTIONS) {
    added[c] = 0; skipped[c] = 0; idmap[c] = {};
    const existing = new Map((await tx(c, 'readonly', (s) => done(s.getAll()))).map((r) => [r.data.uid || `${mid}:${c}:${r.id}`, r.id]));
    for (const rec of p.collections[c] || []) {
      const d = { ...(rec.data || {}) };
      const uid = d.uid || `${p.machine || 'unknown'}:${c}:${rec.id}`;
      d.uid = uid;
      if (existing.has(uid)) { idmap[c][rec.id] = existing.get(uid); skipped[c]++; continue; }
      if (c === 'packages') d.items = (d.items || []).filter((it) => it && typeof it === 'object').map((it) => ({ ...it, id: idmap.equipment[it.id] ?? it.id }));
      if (c === 'comparisons' && d.sessionId != null) d.sessionId = idmap.sessions[d.sessionId] ?? null;
      if (c === 'soundchecks' && d.venueId !== '' && d.venueId != null) { const n = idmap.venues[Number(d.venueId)]; d.venueId = n == null ? '' : typeof d.venueId === 'string' ? String(n) : n; }
      delete d.id;
      const t = now();
      const nid = await tx(c, 'readwrite', (s) => done(s.add({ created: rec.created || t, updated: rec.updated || t, data: d })));
      idmap[c][rec.id] = nid; existing.set(uid, nid); added[c]++;
      if (c === 'sessions') newSessions[String(rec.id)] = nid;
    }
  }
  let comments = 0;
  for (const [sid, rows] of Object.entries(p.comments || {})) {
    const local = newSessions[sid];
    if (!local) continue;
    await tx('comments', 'readwrite', (cm) => Promise.all(rows.map((row) => done(cm.add({ ...Object.fromEntries(COMMENT_COLS.map((k) => [k, row[k] ?? null])), session_id: local })))));
    comments += rows.length;
  }
  let settings = 0;
  if (includeSettings) {
    const keep = Object.fromEntries(Object.entries(p.settings || {}).filter(([k]) => !DEVICE_SETTINGS.has(k)));
    await localApi('PUT', '/api/settings', keep);
    settings = Object.keys(keep).length;
  }
  return { added, skipped, comments, settings };
}

/** Delete everything AudioSense stored on this phone. */
export async function wipe() {
  const db = await open(); db.close(); dbp = null;
  await new Promise((res, rej) => { const rq = indexedDB.deleteDatabase(DB_NAME); rq.onsuccess = res; rq.onerror = () => rej(rq.error); rq.onblocked = res; });
}

globalThis.__audiosenseLocalApi = localApi;
