/* ==========================================================================
   calc.js — pure functions only. No DOM, no storage, no side effects.
   Every formula is documented inline; Noam must be able to trace any number.
   ========================================================================== */

/* ----------------------------- dates ----------------------------------- */

/** Local calendar date as YYYY-MM-DD. 'sv-SE' is the ISO-shaped locale.
 *  Deliberately LOCAL, not UTC — otherwise the day flips at 03:00 in Israel. */
export function dateKey(d = new Date()) {
  return d.toLocaleDateString('sv-SE');
}
export function today() { return dateKey(); }

export function parseKey(k) {
  const [y, m, d] = String(k).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0); // noon = DST-proof arithmetic
}
export function addDays(k, n) {
  const d = parseKey(k);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}
/** whole days from a → b (b later = positive) */
export function daysBetween(a, b) {
  return Math.round((parseKey(b) - parseKey(a)) / 86400000);
}
/** dd.MM */
export function fmtDM(k) {
  const d = parseKey(k);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}
/** dd.MM.yy */
export function fmtDMY(k) {
  const d = parseKey(k);
  return `${fmtDM(k)}.${String(d.getFullYear()).slice(2)}`;
}
export const DOW_HE = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
export function dowHe(k) { return DOW_HE[parseKey(k).getDay()]; }

/** last n date keys ending today (oldest first) */
export function lastNDays(n, end = today()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(addDays(end, -i));
  return out;
}

/* ----------------------------- numbers --------------------------------- */

export function round(n, p = 0) {
  const f = 10 ** p;
  return Math.round((Number(n) + Number.EPSILON) * f) / f;
}
/** 1650 → "1,650" */
export function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}
export function fmtKg(n) {
  const v = round(Number(n) || 0, 1);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
export function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

/* ----------------------------- body math -------------------------------- */

/** BMI = kg / m²  */
export function bmi(kg, cm) {
  if (!kg || !cm) return null;
  return kg / ((cm / 100) ** 2);
}

/** WHO categories */
export function bmiCategory(v) {
  if (v == null) return null;
  if (v < 18.5) return { label: 'תת-משקל', tone: 'warn', min: 0, max: 18.5 };
  if (v < 25) return { label: 'תקין', tone: 'ok', min: 18.5, max: 25 };
  if (v < 30) return { label: 'עודף משקל', tone: 'warn', min: 25, max: 30 };
  return { label: 'השמנה', tone: 'bad', min: 30, max: 100 };
}

/** BMR — Mifflin-St Jeor (1990), the current clinical standard.
 *  male:   10·kg + 6.25·cm − 5·age + 5
 *  female: 10·kg + 6.25·cm − 5·age − 161 */
export function bmr({ sex, weightKg, heightCm, age }) {
  if (!weightKg || !heightCm || !age || !sex) return null;
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return sex === 'female' ? base - 161 : base + 5;
}

/** Harris-Benedict activity multipliers, bucketed by weekly training sessions. */
export function activityFactor(workoutsPerWeek) {
  const w = Number(workoutsPerWeek);
  if (!Number.isFinite(w) || w <= 0) return 1.2;
  if (w <= 2) return 1.375;
  if (w <= 4) return 1.55;
  if (w <= 6) return 1.725;
  return 1.9;
}
export function activityLabel(workoutsPerWeek) {
  const f = activityFactor(workoutsPerWeek);
  return { 1.2: 'יושבני', 1.375: 'קל', 1.55: 'בינוני', 1.725: 'גבוה', 1.9: 'אתלטי' }[f];
}

/** TDEE = BMR × activity factor */
export function tdee(profile) {
  const b = bmr(profile);
  return b == null ? null : b * activityFactor(profile.workoutsPerWeek);
}

/** Minimum planning window used for the daily-delta math.
 *  Without a floor, the last days of a cycle produce absurd targets. */
export const MIN_PLAN_DAYS = 7;

/**
 * Daily calorie target.
 *   delta/day = (goalWeightKg − currentKg) × 7700 kcal/kg ÷ days remaining
 *   target    = TDEE + delta
 * 7700 kcal ≈ energy content of 1 kg of body mass (the standard planning figure).
 */
export function calorieTarget({ profile, currentKg, todayKey = today() }) {
  const t = tdee({ ...profile, weightKg: currentKg ?? profile.weightKg });
  if (t == null) return null;

  const goalKg = Number(profile.goalWeightKg);
  const start = profile.goalStartDate;
  const weeks = Number(profile.goalWeeks);
  if (!goalKg || !start || !weeks) {
    return { tdee: t, target: Math.round(t), deltaPerDay: 0, daysLeft: null, aggressive: false, endDate: null };
  }

  const endDate = addDays(start, Math.round(weeks * 7));
  const daysLeftRaw = daysBetween(todayKey, endDate);
  const days = Math.max(MIN_PLAN_DAYS, daysLeftRaw);
  const kg = currentKg ?? profile.weightKg;
  const deltaPerDay = ((goalKg - kg) * 7700) / days;

  return {
    tdee: t,
    target: Math.round(t + deltaPerDay),
    deltaPerDay,
    daysLeft: daysLeftRaw,
    endDate,
    aggressive: Math.abs(deltaPerDay) > 700,
    kgPerWeek: (deltaPerDay * 7) / 7700,
  };
}

/** Protein target: 2.0 g per kg of bodyweight (upper end of the hypertrophy range). */
export function proteinTarget(kg) {
  return kg ? Math.round(2.0 * kg) : null;
}

/** Epley 1-rep-max estimate: kg × (1 + reps/30) */
export function epley(kg, reps) {
  const k = Number(kg), r = Number(reps);
  if (!k || !r) return 0;
  return k * (1 + r / 30);
}

/* --------------------------- statistics --------------------------------- */

/**
 * Ordinary least squares over {x, y} points.
 * Returns null for fewer than 2 points or a degenerate x-spread.
 */
export function leastSquares(points) {
  const pts = (points || []).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  const n = pts.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (const p of pts) { sx += p.x; sy += p.y; sxy += p.x * p.y; sxx += p.x * p.x; }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  return { slope, intercept, n, at: x => intercept + slope * x };
}

/* --------------------------- derived helpers ---------------------------- */

/** Most recent logged weight, falling back to the profile figure. */
export function currentWeight(state) {
  const log = state.weightLog || [];
  if (log.length) return log[log.length - 1].kg;
  return state.profile?.weightKg ?? null;
}

/** Weight the goal line starts from. */
export function goalStartWeight(state) {
  const p = state.profile || {};
  if (Number.isFinite(p.goalStartWeightKg)) return p.goalStartWeightKg;
  const log = state.weightLog || [];
  if (log.length) return log[0].kg;
  return p.weightKg ?? null;
}

/** Sum of a day's water log, in ml. */
export function waterTotal(state, key = today()) {
  return (state.water?.[key] || []).reduce((s, e) => s + (Number(e.ml) || 0), 0);
}

/** Sum of a day's food log. */
export function foodTotals(state, key = today()) {
  const list = state.food?.[key] || [];
  return list.reduce(
    (acc, e) => ({ kcal: acc.kcal + (Number(e.kcal) || 0), protein: acc.protein + (Number(e.protein) || 0) }),
    { kcal: 0, protein: 0 }
  );
}

/** Effective daily targets: calculated values unless Noam overrode them. */
export function targets(state) {
  const p = state.profile || {};
  const kg = currentWeight(state);
  const ct = calorieTarget({ profile: p, currentKg: kg });
  return {
    water: Number(p.waterGoalMl) || 0,
    kcal: Number.isFinite(p.calorieOverride) && p.calorieOverride
      ? p.calorieOverride
      : (ct ? ct.target : null),
    protein: Number.isFinite(p.proteinOverride) && p.proteinOverride
      ? p.proteinOverride
      : proteinTarget(kg),
    calc: ct,
    weightKg: kg,
  };
}

/** True once the profile carries enough data to compute BMR/TDEE. */
export function profileComplete(state) {
  const p = state.profile || {};
  return Boolean(p.sex && p.age && p.heightCm && (currentWeight(state)));
}

/** Normalized exercise key — templates get duplicated and renamed, names persist. */
export function exKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Completed sessions, newest first. */
export function completedSessions(state) {
  return (state.sessions || [])
    .filter(s => s.endedAt)
    .sort((a, b) => (b.startedAt || b.date).localeCompare(a.startedAt || a.date));
}

/**
 * ★ The heart of the workout tab: the sets Noam did last time for this exercise.
 * Looks through completed sessions, newest first, matching on the normalized name.
 */
export function lastSetsFor(state, name, excludeSessionId = null) {
  const key = exKey(name);
  for (const s of completedSessions(state)) {
    if (s.id === excludeSessionId) continue;
    const ex = (s.exercises || []).find(e => exKey(e.name) === key);
    if (!ex) continue;
    const done = (ex.sets || []).filter(x => x.done && (x.kg || x.reps));
    if (done.length) return { date: s.date, sets: done };
  }
  return null;
}

/** Best e1RM ever recorded for an exercise. */
export function bestE1RM(state, name, excludeSessionId = null) {
  const key = exKey(name);
  let best = 0, meta = null;
  for (const s of state.sessions || []) {
    if (!s.endedAt || s.id === excludeSessionId) continue;
    for (const ex of s.exercises || []) {
      if (exKey(ex.name) !== key) continue;
      for (const set of ex.sets || []) {
        if (!set.done) continue;
        const v = epley(set.kg, set.reps);
        if (v > best) { best = v; meta = { date: s.date, kg: set.kg, reps: set.reps }; }
      }
    }
  }
  return { value: best, ...(meta || {}) };
}

/** Every exercise name that has ever been performed or templated. */
export function allExerciseNames(state) {
  const set = new Map();
  for (const t of state.templates || []) for (const e of t.exercises || []) set.set(exKey(e.name), e.name);
  for (const s of state.sessions || []) for (const e of s.exercises || []) set.set(exKey(e.name), e.name);
  return [...set.values()].sort((a, b) => a.localeCompare(b, 'he'));
}

/** Total kg lifted in a session (Σ kg × reps over completed sets). */
export function sessionVolume(session) {
  let v = 0;
  for (const ex of session.exercises || []) {
    for (const s of ex.sets || []) if (s.done) v += (Number(s.kg) || 0) * (Number(s.reps) || 0);
  }
  return v;
}
export function sessionSetCount(session) {
  let n = 0;
  for (const ex of session.exercises || []) for (const s of ex.sets || []) if (s.done) n++;
  return n;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
