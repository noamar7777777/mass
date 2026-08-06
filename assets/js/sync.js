/* ==========================================================================
   sync.js — optional Supabase mirror.

   CONTRACT (spec §3):
   • The app is 100% usable with no cloud account.
   • With no credentials configured this module is COMPLETELY SILENT:
     no fetch, no console output, no banners, no timers.
   • Credentials live in IndexedDB only. Nothing is ever written to a repo file.

   Table (single row, single user):
     create table mass_state (
       id text primary key default 'noam',
       state jsonb not null,
       updated_at timestamptz not null
     );
   Merge policy: last-write-wins on `updatedAt`.
   ========================================================================== */

import * as store from './store.js';

const ROW_ID = 'noam';
const TABLE = 'mass_state';
const PUSH_DEBOUNCE = 3000;

let pushTimer = null;
let busy = false;
let statusListeners = new Set();

const status = {
  configured: false,
  state: 'idle',     // idle | syncing | ok | error | off
  lastSyncAt: null,
  error: null,
};

export function onStatus(cb) {
  statusListeners.add(cb);
  cb(getStatus());
  return () => statusListeners.delete(cb);
}
export function getStatus() { return { ...status }; }

function setStatus(patch) {
  Object.assign(status, patch);
  for (const cb of [...statusListeners]) { try { cb(getStatus()); } catch { /* silent */ } }
}

function creds() {
  const s = store.get().settings || {};
  const url = (s.supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = (s.supabaseKey || '').trim();
  return url && key ? { url, key } : null;
}

function endpoint(c, qs = '') {
  return `${c.url}/rest/v1/${TABLE}${qs}`;
}
function headers(c, extra = {}) {
  return {
    apikey: c.key,
    Authorization: `Bearer ${c.key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function req(url, opts, timeoutMs = 12000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}

/* ------------------------------- pull ----------------------------------- */

async function pull() {
  const c = creds();
  if (!c) return null;
  const res = await req(endpoint(c, `?id=eq.${ROW_ID}&select=state,updated_at`), {
    method: 'GET',
    headers: headers(c),
  });
  if (!res.ok) throw new Error(`שגיאה ${res.status} מהשרת`);
  const rows = await res.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

/* ------------------------------- push ----------------------------------- */

async function push() {
  const c = creds();
  if (!c) return;
  const snapshot = store.get();
  const body = [{ id: ROW_ID, state: snapshot, updated_at: snapshot.updatedAt }];
  const res = await req(endpoint(c), {
    method: 'POST',
    headers: headers(c, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`שגיאה ${res.status} מהשרת`);
}

/* ------------------------------ scheduling ------------------------------ */

function schedulePush() {
  if (!creds()) return;                       // silent when unconfigured
  clearTimeout(pushTimer);
  pushTimer = setTimeout(runPush, PUSH_DEBOUNCE);
}

async function runPush() {
  if (busy || !creds()) return;
  busy = true;
  setStatus({ state: 'syncing', error: null });
  try {
    await push();
    const at = new Date().toISOString();
    store.update(s => { s.settings.lastSyncAt = at; }, { touch: false, silent: true });
    setStatus({ state: 'ok', lastSyncAt: at, error: null });
  } catch (e) {
    setStatus({ state: 'error', error: e.message || 'סנכרון נכשל' });
  } finally {
    busy = false;
  }
}

/* --------------------------------- API ---------------------------------- */

/** Called once at boot. Does nothing at all if no credentials exist. */
export async function init() {
  store.subscribe(schedulePush);

  const c = creds();
  status.configured = Boolean(c);
  if (!c) { setStatus({ state: 'off' }); return; }

  setStatus({ state: 'syncing', lastSyncAt: store.get().settings.lastSyncAt });
  try {
    const row = await pull();
    const localAt = store.get().updatedAt || '';
    if (row && row.state && String(row.updated_at || row.state.updatedAt || '') > localAt) {
      store.replace(row.state, { touch: false });
      setStatus({ state: 'ok', lastSyncAt: new Date().toISOString() });
    } else {
      await runPush();
    }
  } catch (e) {
    setStatus({ state: 'error', error: e.message || 'סנכרון נכשל' });
  }
}

/** Settings screen — "בדוק חיבור". Returns a human message, never throws. */
export async function testConnection(url, key) {
  const c = { url: (url || '').trim().replace(/\/+$/, ''), key: (key || '').trim() };
  if (!c.url || !c.key) return { ok: false, message: 'חסרים כתובת או מפתח' };
  if (!/^https?:\/\//.test(c.url)) return { ok: false, message: 'הכתובת חייבת להתחיל ב-https://' };
  try {
    const res = await req(endpoint(c, `?id=eq.${ROW_ID}&select=id`), { method: 'GET', headers: headers(c) }, 9000);
    if (res.ok) return { ok: true, message: 'החיבור תקין ✓' };
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'המפתח נדחה (401/403)' };
    if (res.status === 404) return { ok: false, message: 'הטבלה mass_state לא נמצאה' };
    return { ok: false, message: `השרת החזיר ${res.status}` };
  } catch (e) {
    return { ok: false, message: e.name === 'AbortError' ? 'פסק זמן — אין תגובה' : 'לא הצלחתי להתחבר' };
  }
}

/** Manual "סנכרן עכשיו". */
export async function syncNow() {
  if (!creds()) return { ok: false, message: 'לא הוגדר חשבון ענן' };
  clearTimeout(pushTimer);
  try {
    const row = await pull();
    const localAt = store.get().updatedAt || '';
    if (row && row.state && String(row.updated_at || '') > localAt) {
      store.replace(row.state, { touch: false });
      setStatus({ state: 'ok', lastSyncAt: new Date().toISOString() });
      return { ok: true, message: 'נמשך מהענן' };
    }
    await runPush();
    return status.state === 'ok'
      ? { ok: true, message: 'נדחף לענן' }
      : { ok: false, message: status.error || 'סנכרון נכשל' };
  } catch (e) {
    setStatus({ state: 'error', error: e.message });
    return { ok: false, message: e.message || 'סנכרון נכשל' };
  }
}

/** Re-evaluate after the user saves credentials. */
export async function reconfigure() {
  status.configured = Boolean(creds());
  if (!status.configured) { setStatus({ state: 'off', error: null }); return; }
  await init();
}

export function relativeSync(iso) {
  if (!iso) return 'לא סונכרן';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'סונכרן עכשיו';
  if (mins < 60) return `סונכרן לפני ${mins} דקות`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `סונכרן לפני ${h} שעות`;
  return `סונכרן לפני ${Math.floor(h / 24)} ימים`;
}
