/* ==========================================================================
   store.js — the single state layer.
   IRON RULE: no UI module touches storage directly. Everything goes through here.

   Storage: IndexedDB, hand-rolled (no library), one object store, one key.
   ========================================================================== */

import { uid } from './calc.js';

const DB_NAME = 'mass-db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const KEY = 'mass-state';
export const SCHEMA_VERSION = 1;

/* ------------------------------ IndexedDB -------------------------------- */

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('idb blocked'));
  });
  return dbPromise;
}

function idbGet(key) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const r = tx.objectStore(STORE_NAME).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

function idbSet(key, value) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

function idbClear() {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

/* ------------------------------ default state ---------------------------- */

/**
 * First run = EMPTY. The only seeded content is the two water shortcuts, which
 * are defaults defined by the spec (an empty water tab with no buttons is
 * unusable) — they are editable and deletable like any other shortcut.
 */
export function defaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    profile: {
      sex: null,
      age: null,
      heightCm: null,
      weightKg: null,
      workoutsPerWeek: null,
      goalWeightKg: null,
      goalWeeks: 12,
      goalStartDate: null,
      goalStartWeightKg: null,
      calorieOverride: null,
      proteinOverride: null,
      waterGoalMl: 3000,
      restSeconds: 90,
    },
    waterShortcuts: [
      { id: uid(), label: 'כוס מים', ml: 150, icon: '🥛' },
      { id: uid(), label: 'בקבוק תדיראן', ml: 800, icon: '🍶' },
    ],
    water: {},
    food: {},
    foodLibrary: [],
    weightLog: [],
    templates: [],
    sessions: [],
    scoreLog: {},
    settings: { supabaseUrl: null, supabaseKey: null, lastSyncAt: null },
  };
}

/** Fill in anything a stored/imported state is missing, without losing data. */
export function normalize(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const s = {
    ...base,
    ...raw,
    profile: { ...base.profile, ...(raw.profile || {}) },
    settings: { ...base.settings, ...(raw.settings || {}) },
  };
  s.schemaVersion = SCHEMA_VERSION;
  for (const k of ['water', 'food', 'scoreLog']) if (!s[k] || typeof s[k] !== 'object') s[k] = {};
  for (const k of ['waterShortcuts', 'foodLibrary', 'weightLog', 'templates', 'sessions']) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  s.weightLog.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return s;
}

/* --------------------------------- store --------------------------------- */

let state = defaultState();
let loaded = false;
const listeners = new Set();

let writeTimer = null;
let writePending = false;

function scheduleWrite() {
  writePending = true;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(flush, 140);
}

/** Force the pending write to disk. Awaited by export/import and page-hide. */
export async function flush() {
  clearTimeout(writeTimer);
  if (!writePending) return;
  writePending = false;
  try {
    await idbSet(KEY, state);
  } catch (e) {
    writePending = true; // keep the intent; next update retries
    notifyError(e);
  }
}

let errorHandler = null;
/** Storage failures are surfaced to the app shell, never console-spammed. */
export function onError(fn) { errorHandler = fn; }
function notifyError(e) { if (errorHandler) errorHandler(e); }

export async function init() {
  if (loaded) return state;
  try {
    const stored = await idbGet(KEY);
    if (stored) state = normalize(stored);
  } catch (e) {
    notifyError(e);
  }
  loaded = true;
  return state;
}

export function get() { return state; }
export function isLoaded() { return loaded; }

/**
 * The only write path.
 * @param {(draft:object)=>void} mutator mutates the state in place
 * @param {{silent?:boolean, touch?:boolean}} opts
 *        silent — don't notify subscribers (rare; used by sync bootstrap)
 *        touch  — false to keep updatedAt (used when applying a remote state)
 */
export function update(mutator, opts = {}) {
  mutator(state);
  if (opts.touch !== false) state.updatedAt = new Date().toISOString();
  scheduleWrite();
  if (!opts.silent) emit();
  return state;
}

/** Replace the whole state (import / cloud pull). */
export function replace(next, opts = {}) {
  state = normalize(next);
  if (opts.touch !== false) state.updatedAt = new Date().toISOString();
  scheduleWrite();
  if (!opts.silent) emit();
  return state;
}

export function subscribe(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function emit() {
  for (const cb of [...listeners]) {
    try { cb(state); } catch (e) { notifyError(e); }
  }
}

/* ------------------------------ backup I/O -------------------------------- */

export function exportJson() {
  return JSON.stringify(state, null, 2);
}

export function importJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('הקובץ אינו JSON תקין');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.profile) {
    throw new Error('הקובץ אינו גיבוי של MASS');
  }
  replace(parsed);
  return state;
}

/** Wipe everything — used by "מחק את כל הנתונים" and by the restore test. */
export async function wipe() {
  clearTimeout(writeTimer);
  writePending = false;
  await idbClear();
  state = defaultState();
  await idbSet(KEY, state);
  emit();
  return state;
}

/* Persist before the tab goes away (iOS kills backgrounded PWAs hard). */
if (typeof document !== 'undefined') {
  const bail = () => { flush(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') bail(); });
  window.addEventListener('pagehide', bail);
}
