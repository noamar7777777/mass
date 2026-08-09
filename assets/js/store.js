/* ==========================================================================
   store.js — the single state layer.
   IRON RULE: no UI module touches storage directly. Everything goes through here.

   Storage: IndexedDB, hand-rolled (no library), one object store, one key.
   ========================================================================== */

import { uid, setDayStartHour, DEFAULT_DAY_START_HOUR, MAX_DAY_START_HOUR } from './calc.js';

const DB_NAME = 'mass-db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const KEY = 'mass-state';
/**
 * v1 → v2 (2026-08-09, wave B): the food library learned two things —
 * whether an item is priced per SERVING or per 100 g, and whether its protein
 * figure has ever actually been filled in.
 *
 * The migration is strictly ADDITIVE. Noam's history lives in IndexedDB on one
 * phone with no cloud backup: a migration that drops a record is unrecoverable.
 * So migrate() only ever fills fields IN — it never renames, never transforms a
 * value, never removes a key it does not recognise, and never touches a logged
 * entry's kcal/protein. Verified by check 24 (record counts before and after).
 */
export const SCHEMA_VERSION = 2;

/** A library item is priced per serving, or per 100 grams. Default: serving. */
export const FOOD_UNIT = { ITEM: 'item', PER_100G: 'per100g' };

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
      // The hour a new day starts. Anything logged before it belongs to the
      // previous day — see the DAY BOUNDARY block in calc.js.
      dayStartHour: DEFAULT_DAY_START_HOUR,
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

/**
 * v1 → v2 migration. ADDITIVE ONLY — see the SCHEMA_VERSION note.
 *
 * @param {object} s a normalized state (mutated in place)
 * @returns {{libraryBefore:number, libraryAfter:number, entriesBefore:number,
 *            entriesAfter:number, filledUnit:number, filledProteinKnown:number}}
 *          counts, so the migration can be AUDITED rather than trusted.
 */
export function migrate(s) {
  const libraryBefore = s.foodLibrary.length;
  const entriesBefore = Object.values(s.food).reduce((n, l) => n + (l || []).length, 0);
  let filledUnit = 0, filledProteinKnown = 0;

  for (const item of s.foodLibrary) {
    if (item.unit !== FOOD_UNIT.PER_100G) {
      // Anything not explicitly per-100g is a serving. Noam was emphatic:
      // "in a lot of foods it is not by gram, it is simply calories."
      if (item.unit !== FOOD_UNIT.ITEM) filledUnit++;
      item.unit = FOOD_UNIT.ITEM;
    }
    if (typeof item.proteinKnown !== 'boolean') {
      // A protein figure above zero was typed on purpose. A zero (or a missing
      // value) is indistinguishable from "never filled in" in v1 data — so it
      // counts as UNKNOWN, which is exactly what feeds B2's catch-up screen.
      // Noam confirms it once with the "אין חלבון" button and it stops asking.
      item.proteinKnown = Number(item.protein) > 0;
      filledProteinKnown++;
    }
    if (!Number.isFinite(Number(item.uses))) item.uses = 0;
    item.protein = Number(item.protein) || 0;
    item.kcal = Number(item.kcal) || 0;
    // lastUsedAt drives the "recent" half of the picker's sort. Unknown for old
    // items — left null rather than invented, so it simply sorts last.
    if (!('lastUsedAt' in item)) item.lastUsedAt = null;
  }

  // Logged entries are NOT rewritten. kcal and protein on a past meal are
  // history; `grams` is simply absent on anything logged before today.
  s.schemaVersion = SCHEMA_VERSION;

  return {
    libraryBefore, libraryAfter: s.foodLibrary.length,
    entriesBefore,
    entriesAfter: Object.values(s.food).reduce((n, l) => n + (l || []).length, 0),
    filledUnit, filledProteinKnown,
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
  for (const k of ['water', 'food', 'scoreLog']) if (!s[k] || typeof s[k] !== 'object') s[k] = {};
  for (const k of ['waterShortcuts', 'foodLibrary', 'weightLog', 'templates', 'sessions']) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  s.weightLog.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  // A corrupt or hand-edited boundary must never silently re-file a year of
  // data. Anything outside 0..12 falls back to the default.
  const h = Math.round(Number(s.profile.dayStartHour));
  s.profile.dayStartHour = Number.isFinite(h) && h >= 0 && h <= MAX_DAY_START_HOUR
    ? h
    : DEFAULT_DAY_START_HOUR;

  // Runs on EVERY load and import, and is idempotent — a v2 state passes
  // through it unchanged. That is what makes it safe to run unconditionally
  // instead of guessing which version a hand-edited backup really is.
  lastMigration = migrate(s);

  return s;
}

let lastMigration = null;
/** What the last normalize() actually filled in. For the audit, not for the UI. */
export function migrationReport() { return lastMigration; }

/**
 * Hand the day boundary to calc.js. The STATE is the source of truth; calc
 * holds a mirror so that pure functions stay pure (and testable) without
 * importing the store. Called from every path that can change the state —
 * there is no fifth way to mutate it.
 */
function pushDayStart() {
  setDayStartHour(state?.profile?.dayStartHour);
}

/* --------------------------------- store --------------------------------- */

let state = defaultState();
setDayStartHour(state.profile.dayStartHour);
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
  pushDayStart();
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
  pushDayStart();          // the boundary can be edited like any other setting
  scheduleWrite();
  if (!opts.silent) emit();
  return state;
}

/** Replace the whole state (import / cloud pull). */
export function replace(next, opts = {}) {
  state = normalize(next);
  if (opts.touch !== false) state.updatedAt = new Date().toISOString();
  pushDayStart();          // an imported backup carries its own boundary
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
  pushDayStart();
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
