/* ==========================================================================
   score.js — the points system.
   Points are RECOMPUTED from the raw data every time, never accumulated blindly.
   ========================================================================== */

import * as C from './calc.js';

export const RULES = [
  { id: 'water', points: 3, label: 'הגעת ליעד המים' },
  { id: 'waterLow', points: -2, label: 'מתחת ל-60% מיעד המים' },
  { id: 'kcal', points: 3, label: 'בטווח ±10% מיעד הקלוריות' },
  { id: 'protein', points: 3, label: 'הגעת ליעד החלבון' },
  { id: 'workout', points: 5, label: 'ביצעת אימון' },
  { id: 'weigh', points: 1, label: 'נשקלת' },
  { id: 'perfect', points: 3, label: 'בונוס יום מושלם' },
];

export const RANKS = [
  { min: 0, name: 'מתחיל' },
  { min: 100, name: 'עקבי' },
  { min: 300, name: 'רציני' },
  { min: 700, name: 'מכונה' },
  { min: 1500, name: 'חיה' },
  { min: 3000, name: 'מפלצת' },
];

/** A day only counts if Noam actually used the app that day. */
export function dayHasData(state, key) {
  return Boolean(
    (state.water?.[key] || []).length ||
    (state.food?.[key] || []).length ||
    (state.sessions || []).some(s => s.date === key && s.endedAt) ||
    (state.weightLog || []).some(w => w.date === key)
  );
}

/**
 * Score for one calendar day.
 * Two deliberate guards, both learned from real behaviour:
 *  1. A day with NO data at all is not scored (0) — otherwise every untracked
 *     day in the past silently collects the −2 water penalty.
 *  2. The water penalty never applies to *today* (the day isn't over), nor to a
 *     day whose only entry is a back-dated weigh-in.
 */
export function dayScore(state, key) {
  const t = C.targets(state);
  const isToday = key === C.today();

  const water = C.waterTotal(state, key);
  const food = C.foodTotals(state, key);
  const workedOut = (state.sessions || []).some(s => s.date === key && s.endedAt);
  const weighed = (state.weightLog || []).some(w => w.date === key);

  const b = {};
  let pts = 0;

  if (!dayHasData(state, key)) {
    return { points: 0, breakdown: b, perfect: false, water, food, workedOut, weighed, targets: t, empty: true };
  }

  // a day is "tracked" for water purposes once anything but a weigh-in exists
  const tracked = water > 0 || (state.food?.[key] || []).length > 0 || workedOut;

  // water
  if (t.water > 0) {
    if (water >= t.water) { b.water = 3; pts += 3; }
    else if (!isToday && tracked && water < t.water * 0.6) { b.waterLow = -2; pts -= 2; }
  }
  // calories — within ±10% of target
  if (t.kcal && food.kcal > 0) {
    const dev = Math.abs(food.kcal - t.kcal) / t.kcal;
    if (dev <= 0.10) { b.kcal = 3; pts += 3; }
  }
  // protein
  if (t.protein && food.protein >= t.protein) { b.protein = 3; pts += 3; }
  // workout
  if (workedOut) { b.workout = 5; pts += 5; }
  // weigh-in
  if (weighed) { b.weigh = 1; pts += 1; }

  // perfect day = every green available today
  const perfect = b.water === 3 && b.kcal === 3 && b.protein === 3 && b.workout === 5 && b.weigh === 1;
  if (perfect) { b.perfect = 3; pts += 3; }

  return { points: pts, breakdown: b, perfect, water, food, workedOut, weighed, targets: t };
}

/** Earliest date that carries any data — the start of the scoreable range. */
export function firstDataDay(state) {
  const keys = [
    ...Object.keys(state.water || {}),
    ...Object.keys(state.food || {}),
    ...(state.weightLog || []).map(w => w.date),
    ...(state.sessions || []).filter(s => s.endedAt).map(s => s.date),
  ].filter(Boolean).sort();
  return keys[0] || null;
}

/** { 'YYYY-MM-DD': points } for every day with data up to today. */
export function scoreRange(state, from = null, to = C.today()) {
  const start = from || firstDataDay(state);
  const out = {};
  if (!start) return out;
  let k = start;
  let guard = 0;
  while (k <= to && guard++ < 4000) {
    out[k] = dayScore(state, k).points;
    k = C.addDays(k, 1);
  }
  return out;
}

export function totalPoints(state) {
  const range = scoreRange(state);
  return Object.values(range).reduce((s, v) => s + v, 0);
}

/**
 * Consecutive days with a positive daily score, ending today.
 * Today counts only if it is already positive; if it isn't (early morning),
 * the streak is measured from yesterday so it doesn't visually die each night.
 */
export function streak(state) {
  const todayKey = C.today();
  let k = todayKey;
  let n = 0;
  if (dayScore(state, todayKey).points <= 0) k = C.addDays(todayKey, -1);
  let guard = 0;
  while (guard++ < 2000) {
    if (dayScore(state, k).points > 0) { n++; k = C.addDays(k, -1); }
    else break;
  }
  return n;
}

export function rankFor(points) {
  let idx = 0;
  for (let i = 0; i < RANKS.length; i++) if (points >= RANKS[i].min) idx = i;
  const cur = RANKS[idx];
  const next = RANKS[idx + 1] || null;
  // negative totals still sit in the first rank, with an empty progress bar
  const progress = next
    ? C.clamp((points - cur.min) / (next.min - cur.min), 0, 1)
    : 1;
  return { rank: cur, next, progress, toNext: next ? Math.max(0, next.min - points) : 0 };
}

/* ------------------------------ achievements ----------------------------- */

function longestWaterStreak(state) {
  const goal = state.profile?.waterGoalMl || 0;
  if (!goal) return 0;
  const keys = Object.keys(state.water || {}).sort();
  if (!keys.length) return 0;
  let best = 0, run = 0, prev = null;
  for (const k of keys) {
    const hit = C.waterTotal(state, k) >= goal;
    if (!hit) { run = 0; prev = k; continue; }
    run = (prev && C.daysBetween(prev, k) === 1 && run > 0) ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  return best;
}

function perfectWeeks(state) {
  const range = scoreRange(state);
  const keys = Object.keys(range).sort();
  let run = 0, best = 0;
  for (const k of keys) {
    if (dayScore(state, k).perfect) { run++; best = Math.max(best, run); } else run = 0;
  }
  return best >= 7 ? 1 : 0;
}

function prCount(state) {
  const byEx = new Map();
  let prs = 0;
  const sessions = (state.sessions || []).filter(s => s.endedAt)
    .sort((a, b) => String(a.startedAt || a.date).localeCompare(String(b.startedAt || b.date)));
  for (const s of sessions) {
    for (const ex of s.exercises || []) {
      const key = C.exKey(ex.name);
      let best = byEx.get(key) || 0;
      let hit = false;
      for (const set of ex.sets || []) {
        if (!set.done) continue;
        const v = C.epley(set.kg, set.reps);
        if (v > best) { best = v; hit = true; }
      }
      if (hit && byEx.has(key)) prs++;
      byEx.set(key, best);
    }
  }
  return prs;
}

function massGained(state) {
  const log = state.weightLog || [];
  if (log.length < 2) return 0;
  return Math.max(0, log[log.length - 1].kg - log[0].kg);
}

export function achievements(state) {
  const workouts = (state.sessions || []).filter(s => s.endedAt).length;
  return [
    { id: 'week', icon: '🏆', name: 'שבוע מושלם', desc: '7 ימים מושלמים ברצף', done: perfectWeeks(state) >= 1 },
    { id: 'water30', icon: '💧', name: '30 ימי מים', desc: '30 ימים ברצף ביעד המים', done: longestWaterStreak(state) >= 30, progress: `${longestWaterStreak(state)}/30` },
    { id: 'w50', icon: '🏋️', name: '50 אימונים', desc: '50 אימונים שהושלמו', done: workouts >= 50, progress: `${workouts}/50` },
    { id: 'pr10', icon: '🔥', name: '10 שיאים', desc: '10 שיאים אישיים', done: prCount(state) >= 10, progress: `${prCount(state)}/10` },
    { id: 'mass5', icon: '📈', name: '5 ק"ג מסה', desc: '5 ק"ג עלייה מהשקילה הראשונה', done: massGained(state) >= 5, progress: `${C.fmtKg(massGained(state))}/5` },
  ];
}

/** Cache the recomputed daily scores into state.scoreLog (display only). */
export function refreshScoreLog(draft) {
  const range = scoreRange(draft);
  const log = {};
  for (const [k, points] of Object.entries(range)) {
    log[k] = { points, breakdown: dayScore(draft, k).breakdown };
  }
  draft.scoreLog = log;
}
