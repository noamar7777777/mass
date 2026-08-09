/* ==========================================================================
   tabs/data.js — 📊 profile · calculations · weight tracking · settings
   ========================================================================== */

import * as store from '../store.js';
import * as sync from '../sync.js';
import * as C from '../calc.js';
import { lineChart } from '../chart.js';
import {
  esc, elm, qs, qsa, toast, sheet, confirmSheet, deletableRow, emptyState,
  chartSlot, num, fieldHtml, NUM_ATTRS, INT_ATTRS, haptic,
} from '../ui.js';

/**
 * THE single write path for "what does Noam weigh".
 *
 * Bug reported 2026-08-07: the profile card *read* the weight from weightLog
 * (via calc.currentWeight) but *wrote* it to profile.weightKg — a field
 * currentWeight only falls back to when the log is empty. So the first save
 * seeded the log and worked; every later edit changed a value nothing reads,
 * the card repainted from the log, and the number never moved.
 *
 * The field is a weigh-in. Saving it upserts today's weigh-in, exactly like the
 * שקילה sheet. Saving an unchanged number logs nothing — otherwise pressing
 * "שמור פרופיל" would mint a weigh-in (and its +1 point) out of nothing.
 */
function setWeight(draft, kg, { date = C.today(), force = false } = {}) {
  const v = C.round(kg, 1);
  if (!Number.isFinite(v) || v <= 0) return false;
  // An untouched field must not mint a weigh-in (and its +1 point) out of thin air.
  if (!force && C.currentWeight(draft) === v) return false;
  draft.weightLog = draft.weightLog.filter(w => w.date !== date);   // one weigh-in per day
  draft.weightLog.push({ date, kg: v });
  draft.weightLog.sort((a, b) => a.date.localeCompare(b.date));
  draft.profile.weightKg = draft.weightLog[draft.weightLog.length - 1].kg;
  if (draft.profile.goalStartWeightKg == null) draft.profile.goalStartWeightKg = draft.weightLog[0].kg;
  return true;
}

/** Keep profile.weightKg honest after a weigh-in is deleted. */
function syncWeightFromLog(draft) {
  draft.profile.weightKg = draft.weightLog.length
    ? draft.weightLog[draft.weightLog.length - 1].kg
    : null;
}

const MASS = '#34D399';
const GOALC = '#8A94A2';
const TREND = '#FBBF24';

/* ------------------------------- profile --------------------------------- */

function profileCard(host) {
  const p = store.get().profile;
  const card = elm('div', 'card');
  card.innerHTML = `
    <div class="card__head"><span class="card__title">הפרופיל</span></div>
    <div class="stack">
      <div class="field">
        <span class="field__label">מין</span>
        <div class="seg" id="p-sex">
          <button class="seg__opt${p.sex === 'male' ? ' is-on' : ''}" type="button" data-v="male">גבר</button>
          <button class="seg__opt${p.sex === 'female' ? ' is-on' : ''}" type="button" data-v="female">אישה</button>
        </div>
      </div>
      <div class="grid2">
        ${fieldHtml({ label: 'גיל', id: 'p-age', value: p.age ?? '', placeholder: '24', attrs: INT_ATTRS })}
        ${fieldHtml({ label: 'גובה (ס״מ)', id: 'p-h', value: p.heightCm ?? '', placeholder: '178', attrs: INT_ATTRS })}
      </div>
      <div class="grid2">
        ${fieldHtml({ label: 'משקל נוכחי (ק״ג)', id: 'p-w', value: C.currentWeight(store.get()) ?? '', placeholder: '72', attrs: NUM_ATTRS })}
        ${fieldHtml({ label: 'אימונים בשבוע', id: 'p-wk', value: p.workoutsPerWeek ?? '', placeholder: '4', attrs: INT_ATTRS })}
      </div>
      <p class="xs faint">שינוי המשקל כאן נרשם כשקילה של היום ומעדכן את כל החישובים.</p>
    </div>`;

  let sex = p.sex;
  qsa('#p-sex .seg__opt', card).forEach(b => b.addEventListener('click', () => {
    sex = b.dataset.v;
    qsa('#p-sex .seg__opt', card).forEach(x => x.classList.toggle('is-on', x.dataset.v === sex));
  }));

  const save = elm('button', 'btn btn--primary btn--block', 'שמור פרופיל');
  save.type = 'button';
  save.style.marginBlockStart = '14px';
  save.addEventListener('click', () => {
    const age = num(qs('#p-age', card).value);
    const heightCm = num(qs('#p-h', card).value);
    const weightKg = num(qs('#p-w', card).value);
    const workoutsPerWeek = num(qs('#p-wk', card).value);
    let logged = false;
    store.update(s => {
      Object.assign(s.profile, { sex, age, heightCm, workoutsPerWeek });
      // the field IS a weigh-in — see setWeight() for why writing profile.weightKg
      // alone silently did nothing
      if (weightKg) logged = setWeight(s, weightKg);
    });
    toast(logged ? `הפרופיל נשמר · נרשמה שקילה ${C.fmtKg(C.round(weightKg, 1))} ק״ג` : 'הפרופיל נשמר');
  });
  card.appendChild(save);
  host.appendChild(card);
}

/* ----------------------------- calculations ------------------------------ */

function kpi(label, value, note, color) {
  const n = elm('div', 'kpi');
  n.innerHTML = `<div class="kpi__label">${esc(label)}</div>
    <div class="kpi__value" dir="ltr"${color ? ` style="color:${color}"` : ''}>${value}</div>
    <div class="kpi__note">${note}</div>`;
  return n;
}

function calcCard(host) {
  const state = store.get();
  const p = state.profile;
  const kg = C.currentWeight(state);

  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">החישובים שלך</span></div>`;

  if (!C.profileComplete(state)) {
    card.appendChild(emptyState({
      icon: '📊', title: 'מלא את הפרופיל',
      text: 'מין, גיל, גובה ומשקל — ואז אחשב BMI, BMR, TDEE ואת יעד הקלוריות והחלבון היומי.',
    }));
    host.appendChild(card);
    return;
  }

  const bmiV = C.bmi(kg, p.heightCm);
  const cat = C.bmiCategory(bmiV);
  const bmrV = C.bmr({ ...p, weightKg: kg });
  const tdeeV = C.tdee({ ...p, weightKg: kg });
  const ct = C.calorieTarget({ profile: p, currentKg: kg });
  const prot = C.proteinTarget(kg);

  const grid = elm('div', 'stack');

  /* BMI + colour scale */
  const bmiBox = elm('div', 'kpi');
  const pos = C.clamp(((bmiV - 15) / 20) * 100, 0, 100);
  bmiBox.innerHTML = `
    <div class="row row--between">
      <div>
        <div class="kpi__label">BMI</div>
        <div class="kpi__value" dir="ltr">${bmiV.toFixed(1)}</div>
      </div>
      <span class="tag tag--${cat.tone}">${esc(cat.label)}</span>
    </div>
    <div style="direction:ltr;position:relative;margin:12px 0 4px">
      <div style="height:7px;border-radius:99px;background:linear-gradient(90deg,#FBBF24 0%,#34D399 17.5%,#34D399 50%,#FBBF24 62.5%,#F87171 100%)"></div>
      <div style="position:absolute;top:-3px;left:${pos}%;width:3px;height:13px;border-radius:2px;background:var(--text);transform:translateX(-50%);box-shadow:0 0 0 2px var(--surface-2)"></div>
      <div style="display:flex;justify-content:space-between;font-size:9.5px;color:var(--faint);margin-top:4px">
        <span>15</span><span>18.5</span><span>25</span><span>30</span><span>35</span>
      </div>
    </div>
    <div class="kpi__note">משקל חלקי הגובה בריבוע. מדד גס — הוא לא מבחין בין שריר לשומן.</div>`;
  grid.appendChild(bmiBox);

  grid.appendChild(kpi('BMR — חילוף חומרים במנוחה', `${C.fmtInt(bmrV)} <span style="font-size:14px;color:var(--muted)">קק״ל</span>`,
    'נוסחת Mifflin-St Jeor. כמה הגוף שורף אם תשכב במיטה כל היום.'));

  grid.appendChild(kpi('TDEE — הוצאה יומית כוללת', `${C.fmtInt(tdeeV)} <span style="font-size:14px;color:var(--muted)">קק״ל</span>`,
    `BMR כפול מקדם פעילות ${C.activityFactor(p.workoutsPerWeek)} (${esc(C.activityLabel(p.workoutsPerWeek))}, ${p.workoutsPerWeek || 0} אימונים בשבוע). זו נקודת האיזון.`));

  const kcalOverridden = Number.isFinite(p.calorieOverride) && p.calorieOverride;
  const kcalBox = kpi('יעד קלורי יומי',
    `${C.fmtInt(kcalOverridden ? p.calorieOverride : ct.target)} <span style="font-size:14px;color:var(--muted)">קק״ל</span>`,
    ct.endDate
      ? `${C.fmtInt(tdeeV)} ${ct.deltaPerDay >= 0 ? '+' : '−'} ${C.fmtInt(Math.abs(ct.deltaPerDay))} ליום — כדי להגיע ל-${C.fmtKg(p.goalWeightKg)} ק״ג עד ${C.fmtDM(ct.endDate)} (${C.fmtKg(Math.abs(ct.kgPerWeek))} ק״ג בשבוע).`
      : 'הגדר יעד משקל ותקופה כדי לקבל דלתא יומית.',
    ct.deltaPerDay > 0 ? MASS : (ct.deltaPerDay < 0 ? '#FBBF24' : null));
  if (kcalOverridden) {
    const t = elm('span', 'tag tag--warn', 'נדרס ידנית');
    t.style.marginBlockStart = '6px';
    kcalBox.appendChild(t);
  }
  grid.appendChild(kcalBox);

  grid.appendChild(kpi('יעד חלבון יומי',
    `${C.fmtInt(Number.isFinite(p.proteinOverride) && p.proteinOverride ? p.proteinOverride : prot)} <span style="font-size:14px;color:var(--muted)">גרם</span>`,
    '2.0 גרם לכל ק״ג משקל גוף — הקצה העליון של הטווח לבניית שריר.'));

  card.appendChild(grid);

  if (ct.aggressive) {
    const note = elm('div', 'note');
    note.innerHTML = `<span class="note__icon">⚠️</span><span>זה קצב אגרסיבי (<span dir="ltr">${C.fmtInt(Math.abs(ct.deltaPerDay))}</span> קק״ל ליום). בעלייה במסה, מעל <span dir="ltr">~0.5</span> ק״ג בשבוע רוב התוספת היא שומן. שקול להאריך את התקופה.</span>`;
    note.style.marginBlockStart = '12px';
    card.appendChild(note);
  }

  const edit = elm('button', 'btn btn--ghost btn--block btn--sm', 'דריסת יעדים ידנית');
  edit.type = 'button';
  edit.style.marginBlockStart = '12px';
  edit.addEventListener('click', overrideSheet);
  card.appendChild(edit);

  host.appendChild(card);
}

async function overrideSheet() {
  const p = store.get().profile;
  await sheet({
    title: 'דריסת יעדים',
    text: 'השאר ריק כדי לחזור לערך המחושב.',
    build: (body, close) => {
      body.innerHTML =
        fieldHtml({ label: 'יעד קלוריות (קק״ל)', id: 'o-k', value: p.calorieOverride ?? '', attrs: INT_ATTRS }) +
        fieldHtml({ label: 'יעד חלבון (גרם)', id: 'o-p', value: p.proteinOverride ?? '', attrs: INT_ATTRS });
      const save = elm('button', 'btn btn--primary btn--block', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const k = num(qs('#o-k', body).value);
        const pr = num(qs('#o-p', body).value);
        store.update(s => { s.profile.calorieOverride = k || null; s.profile.proteinOverride = pr || null; });
        close();
      });
      body.appendChild(save);
    },
  });
}

/* -------------------------------- goal ----------------------------------- */

async function goalSheet() {
  const st = store.get();
  const p = st.profile;
  await sheet({
    title: 'יעד המסה',
    text: 'לאן אתה הולך ובכמה זמן. מכאן נגזרים יעד הקלוריות וקו המטרה בגרף.',
    build: (body, close) => {
      body.innerHTML = `
        <div class="grid2">
          ${fieldHtml({ label: 'משקל יעד (ק״ג)', id: 'g-w', value: p.goalWeightKg ?? '', placeholder: '78', attrs: NUM_ATTRS })}
          ${fieldHtml({ label: 'תקופה (שבועות)', id: 'g-wk', value: p.goalWeeks ?? 12, attrs: INT_ATTRS })}
        </div>
        ${fieldHtml({ label: 'תאריך התחלה', id: 'g-d', type: 'date', value: p.goalStartDate || C.today() })}
        ${fieldHtml({ label: 'משקל בתחילת התקופה (ק״ג)', id: 'g-sw', value: C.goalStartWeight(st) ?? '', attrs: NUM_ATTRS })}`;
      const save = elm('button', 'btn btn--primary btn--block', 'שמור יעד');
      save.type = 'button';
      save.addEventListener('click', () => {
        const goalWeightKg = num(qs('#g-w', body).value);
        const goalWeeks = num(qs('#g-wk', body).value);
        const goalStartDate = qs('#g-d', body).value || C.today();
        const goalStartWeightKg = num(qs('#g-sw', body).value);
        if (!goalWeightKg || !goalWeeks) { toast('צריך משקל יעד ותקופה'); return; }
        store.update(s => {
          Object.assign(s.profile, { goalWeightKg, goalWeeks, goalStartDate, goalStartWeightKg });
        });
        close();
      });
      body.appendChild(save);
    },
  });
}

async function weighSheet() {
  await sheet({
    title: 'שקילה חדשה',
    text: 'הכי מדויק: בבוקר, אחרי השירותים, לפני שאתה אוכל או שותה.',
    build: (body, close) => {
      body.innerHTML =
        fieldHtml({ label: 'משקל (ק״ג)', id: 'wg-kg', placeholder: '72.4', attrs: NUM_ATTRS }) +
        fieldHtml({ label: 'תאריך', id: 'wg-d', type: 'date', value: C.today() });
      const save = elm('button', 'btn btn--primary btn--block', 'שמור שקילה');
      save.type = 'button';
      save.addEventListener('click', () => {
        const kg = num(qs('#wg-kg', body).value);
        const date = qs('#wg-d', body).value || C.today();
        if (!kg || kg <= 0) { toast('הזן משקל'); return; }
        // force: an explicit weigh-in is recorded even if the number is unchanged
        store.update(s => { setWeight(s, kg, { date, force: true }); });
        haptic(14);
        close();
        toast('נרשם');
      });
      body.appendChild(save);
    },
  });
}

/* --------------------------- weight tracking ----------------------------- */

function weightCard(host) {
  const state = store.get();
  const p = state.profile;
  const log = state.weightLog || [];

  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">מעקב משקל</span>
    <button class="btn btn--sm btn--ghost" data-goal>${p.goalWeightKg ? 'ערוך יעד' : 'הגדר יעד'}</button></div>`;

  const addBtn = elm('button', 'btn btn--primary btn--block', '＋ שקילה');
  addBtn.type = 'button';
  addBtn.addEventListener('click', weighSheet);

  if (!log.length) {
    card.appendChild(emptyState({
      icon: '⚖️', title: 'אין עדיין שקילות',
      text: 'שקול את עצמך פעם ביום, באותה שעה. משתי מדידות ומעלה אצייר את קו המגמה.',
    }));
    card.appendChild(addBtn);
    qs('[data-goal]', card).addEventListener('click', goalSheet);
    host.appendChild(card);
    return;
  }

  /* --- domain --- */
  const goalStart = p.goalStartDate || log[0].date;
  const goalEnd = p.goalWeeks ? C.addDays(goalStart, Math.round(p.goalWeeks * 7)) : null;
  const startWeight = C.goalStartWeight(state);
  const chartStart = [goalStart, log[0].date].sort()[0];
  const chartEnd = [goalEnd || '', log[log.length - 1].date, C.today()].filter(Boolean).sort().pop();
  const X = k => C.daysBetween(chartStart, k);

  const actual = log.map(w => ({ x: X(w.date), y: w.kg, date: w.date }));
  const fit = C.leastSquares(actual);

  const series = [];
  if (goalEnd && p.goalWeightKg && startWeight) {
    series.push({
      points: [{ x: X(goalStart), y: startWeight }, { x: X(goalEnd), y: p.goalWeightKg }],
      color: GOALC, dashed: true, width: 1.6, opacity: .8,
    });
  }
  if (fit) {
    const x0 = actual[0].x;
    const x1 = X(chartEnd);
    series.push({
      points: [{ x: x0, y: fit.at(x0) }, { x: x1, y: fit.at(x1) }],
      color: TREND, dashed: true, width: 2,
    });
  }
  series.push({ points: actual, color: MASS, dots: true, width: 2.4 });

  const ticks = [];
  const span = X(chartEnd) || 1;
  for (let i = 0; i <= 3; i++) {
    const d = C.addDays(chartStart, Math.round((span * i) / 3));
    ticks.push({ x: X(d), label: C.fmtDM(d) });
  }

  card.appendChild(chartSlot(w => lineChart({
    series, width: w, height: 200,
    xDomain: [0, span],
    xTicks: ticks,
    fmtY: v => v.toFixed(1),
    tip: pt => `${C.fmtKg(pt.y)} ק״ג · ${pt.date ? C.fmtDM(pt.date) : ''}`,
  }), { height: 200 }));

  /* --- legend --- */
  const legend = elm('div', 'row xs faint');
  legend.style.gap = '14px';
  legend.style.justifyContent = 'center';
  legend.style.marginBlockStart = '4px';
  legend.innerHTML = `
    <span><span style="display:inline-block;width:12px;height:2px;background:${MASS};vertical-align:middle;margin-inline-end:5px"></span>בפועל</span>
    <span><span style="display:inline-block;width:12px;height:2px;background:${TREND};vertical-align:middle;margin-inline-end:5px"></span>מגמה</span>
    ${goalEnd ? `<span><span style="display:inline-block;width:12px;height:2px;background:${GOALC};vertical-align:middle;margin-inline-end:5px"></span>מטרה</span>` : ''}`;
  card.appendChild(legend);

  /* --- the verdict line --- */
  const verdict = elm('p', 'verdict');
  if (!fit) {
    verdict.className = 'verdict none';
    verdict.textContent = 'צריך לפחות 2 שקילות כדי לחשב קצב.';
  } else if (!goalEnd || !p.goalWeightKg) {
    const perWeek = fit.slope * 7;
    verdict.className = 'verdict none';
    verdict.innerHTML = `הקצב שלך: <span dir="ltr">${perWeek >= 0 ? '+' : '−'}${C.fmtKg(Math.abs(perWeek))}</span> ק״ג בשבוע. הגדר יעד כדי לדעת אם אתה בקצב.`;
  } else {
    const proj = fit.at(X(goalEnd));
    const diff = proj - p.goalWeightKg;
    const abs = Math.abs(diff);
    const tone = abs <= 0.5 ? 'ok' : abs <= 1.5 ? 'warn' : 'bad';
    verdict.className = `verdict ${tone}`;
    const tail = abs <= 0.15
      ? 'בול על היעד'
      : `<span dir="ltr">${C.fmtKg(abs)}</span> ק״ג ${diff < 0 ? 'מתחת ליעד' : 'מעל היעד'}`;
    verdict.innerHTML = `בקצב הזה תגיע ל-<span dir="ltr">${C.fmtKg(proj)}</span> ק״ג ב-<span dir="ltr">${C.fmtDM(goalEnd)}</span> — ${tail}`;
  }
  card.appendChild(verdict);

  /* --- summary row --- */
  const last = log[log.length - 1];
  const first = log[0];
  const delta = last.kg - first.kg;
  const row = elm('div', 'grid3');
  row.style.marginBlockStart = '14px';
  row.innerHTML = `
    <div class="kpi"><div class="kpi__label">נוכחי</div><div class="kpi__value" dir="ltr">${C.fmtKg(last.kg)}</div></div>
    <div class="kpi"><div class="kpi__label">שינוי</div><div class="kpi__value" dir="ltr" style="color:${delta >= 0 ? MASS : '#FBBF24'}">${delta >= 0 ? '+' : '−'}${C.fmtKg(Math.abs(delta))}</div></div>
    <div class="kpi"><div class="kpi__label">ליעד</div><div class="kpi__value" dir="ltr">${p.goalWeightKg ? (p.goalWeightKg - last.kg >= 0 ? '+' : '−') + C.fmtKg(Math.abs(p.goalWeightKg - last.kg)) : '—'}</div></div>`;
  card.appendChild(row);

  card.appendChild(elm('hr', 'sep'));
  const list = elm('div', 'list');
  for (const w of [...log].reverse().slice(0, 12)) {
    const r = elm('div', 'list__item');
    const idx = log.findIndex(x => x.date === w.date);
    const prev = idx > 0 ? log[idx - 1] : null;
    const d = prev ? w.kg - prev.kg : null;
    r.innerHTML = `
      <div class="list__main">
        <div class="list__name"><span dir="ltr">${C.fmtKg(w.kg)}</span> ק״ג</div>
        <div class="list__meta" dir="ltr">${C.fmtDMY(w.date)}</div>
      </div>
      ${d != null ? `<span class="tag ${d >= 0 ? 'tag--ok' : 'tag--warn'}" dir="ltr">${d >= 0 ? '+' : '−'}${C.fmtKg(Math.abs(d))}</span>` : ''}`;
    // visible delete + undo; profile.weightKg must follow the log, never outlive it
    list.appendChild(deletableRow(r, () => {
      const removed = { ...w };
      store.update(s => {
        s.weightLog = s.weightLog.filter(x => x.date !== w.date);
        syncWeightFromLog(s);
      });
      haptic(16);
      toast(`נמחקה השקילה ${C.fmtKg(removed.kg)} ק״ג`, {
        action: {
          label: 'בטל',
          fn: () => store.update(s => {
            if (s.weightLog.some(x => x.date === removed.date)) return;
            s.weightLog.push(removed);
            s.weightLog.sort((a, b) => a.date.localeCompare(b.date));
            syncWeightFromLog(s);
          }),
        },
      });
    }, { label: `מחק את השקילה מ-${C.fmtDMY(w.date)}` }));
  }
  card.appendChild(list);
  card.appendChild(addBtn);
  addBtn.style.marginBlockStart = '14px';

  qs('[data-goal]', card).addEventListener('click', goalSheet);
  host.appendChild(card);
}

/* ------------------------------ settings --------------------------------- */

function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function renderSettings(host, ctx) {
  const state = store.get();
  const st = state.settings;

  /* cloud */
  const cloud = elm('div', 'card');
  cloud.innerHTML = `
    <div class="card__head"><span class="card__title">סנכרון ענן (אופציונלי)</span></div>
    <p class="xs faint" style="margin-block-end:12px;line-height:1.6">
      האפליקציה עובדת במלואה בלי זה. אם תזין פרטי Supabase, המצב ייגובה לשורה אחת בענן.
      המפתחות נשמרים במכשיר בלבד.</p>
    <div class="stack">
      ${fieldHtml({ label: 'Supabase URL', id: 's-url', value: st.supabaseUrl || '', placeholder: 'https://xxx.supabase.co', attrs: 'dir="ltr" autocapitalize="off" autocorrect="off" spellcheck="false"' })}
      ${fieldHtml({ label: 'anon key', id: 's-key', value: st.supabaseKey || '', placeholder: 'eyJhbGci…', attrs: 'dir="ltr" autocapitalize="off" autocorrect="off" spellcheck="false"' })}
    </div>
    <div class="row" style="gap:8px;margin-block-start:14px">
      <button class="btn btn--ghost grow" type="button" data-test>בדוק חיבור</button>
      <button class="btn btn--primary grow" type="button" data-save>שמור</button>
    </div>
    <p class="xs faint" id="s-status" style="margin-block-start:10px"></p>`;
  // append BEFORE wiring: the status painter checks isConnected, and an
  // unattached card would make the very first paint bail out silently.
  host.appendChild(cloud);

  const statusEl = qs('#s-status', cloud);
  let off = () => {};
  const paintStatus = () => {
    // the screen is thrown away on every repaint — unsubscribe instead of leaking
    if (!statusEl.isConnected) { off(); return; }
    const s = sync.getStatus();
    if (!s.configured) { statusEl.textContent = 'לא מוגדר — האפליקציה פועלת מקומית בלבד.'; return; }
    if (s.state === 'error') { statusEl.innerHTML = `<span style="color:var(--bad)">${esc(s.error || 'שגיאה')}</span>`; return; }
    if (s.state === 'syncing') { statusEl.textContent = 'מסנכרן…'; return; }
    statusEl.textContent = sync.relativeSync(s.lastSyncAt || st.lastSyncAt);
  };
  paintStatus();
  off = sync.onStatus(paintStatus);

  qs('[data-test]', cloud).addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = 'בודק…';
    const r = await sync.testConnection(qs('#s-url', cloud).value, qs('#s-key', cloud).value);
    btn.disabled = false; btn.textContent = 'בדוק חיבור';
    toast(r.message);
  });
  qs('[data-save]', cloud).addEventListener('click', async () => {
    const url = qs('#s-url', cloud).value.trim() || null;
    const key = qs('#s-key', cloud).value.trim() || null;
    store.update(s => { s.settings.supabaseUrl = url; s.settings.supabaseKey = key; });
    await sync.reconfigure();
    toast(url && key ? 'נשמר — מסנכרן' : 'הסנכרון כובה');
  });

  if (st.supabaseUrl && st.supabaseKey) {
    const now = elm('button', 'btn btn--ghost btn--block btn--sm', 'סנכרן עכשיו');
    now.type = 'button';
    now.style.marginBlockStart = '10px';
    now.addEventListener('click', async () => {
      now.disabled = true;
      const r = await sync.syncNow();
      now.disabled = false;
      toast(r.message);
    });
    cloud.appendChild(now);
  }

  /* backup */
  const backup = elm('div', 'card');
  backup.innerHTML = `
    <div class="card__head"><span class="card__title">גיבוי מקומי</span></div>
    <p class="xs faint" style="margin-block-end:12px;line-height:1.6">קובץ JSON אחד שמכיל את כל המצב. תמיד זמין, גם בלי ענן.</p>
    <div class="row" style="gap:8px">
      <button class="btn btn--ghost grow" type="button" data-export>ייצא JSON</button>
      <button class="btn btn--ghost grow" type="button" data-import>ייבא JSON</button>
    </div>`;
  qs('[data-export]', backup).addEventListener('click', async () => {
    await store.flush();
    const json = store.exportJson();
    download(`mass-backup-${C.today()}.json`, json);
    try { await navigator.clipboard?.writeText(json); toast('הקובץ ירד (וגם הועתק ללוח)'); }
    catch { toast('הקובץ ירד'); }
  });
  qs('[data-import]', backup).addEventListener('click', () => importSheet());
  host.appendChild(backup);

  /* preferences */
  const prefs = elm('div', 'card');
  const curHour = state.profile.dayStartHour ?? C.DEFAULT_DAY_START_HOUR;
  const hourOpts = [];
  for (let hh = 0; hh <= C.MAX_DAY_START_HOUR; hh++) {
    hourOpts.push(`<option value="${hh}"${hh === curHour ? ' selected' : ''}>${C.fmtHour(hh)}</option>`);
  }
  prefs.innerHTML = `
    <div class="card__head"><span class="card__title">העדפות</span></div>
    ${fieldHtml({ label: 'טיימר מנוחה (שניות)', id: 'p-rest', value: state.profile.restSeconds ?? 90, attrs: INT_ATTRS })}
    <label class="field" style="margin-block-start:14px">
      <span class="field__label">תחילת יום</span>
      <select class="input" id="p-daystart" dir="ltr">${hourOpts.join('')}</select>
    </label>
    <p class="xs faint" style="line-height:1.6">
      היום באפליקציה מתחיל בשעה הזו, לא בחצות. כל מה שתרשום לפניה נכנס ליום הקודם —
      כדי שארוחה בשתיים בלילה תיספר ליום שעדיין לא נגמר בשבילך.
      <b>00:00</b> = לפי הלוח, בלי גבול. משנה את התצוגה בלבד: שום רישום קיים לא נמחק.</p>`;
  const saveP = elm('button', 'btn btn--ghost btn--block btn--sm', 'שמור');
  saveP.type = 'button';
  saveP.style.marginBlockStart = '12px';
  saveP.addEventListener('click', () => {
    const v = num(qs('#p-rest', prefs).value);
    const hour = Math.round(num(qs('#p-daystart', prefs).value) ?? C.DEFAULT_DAY_START_HOUR);
    store.update(s => {
      if (v && v > 0) s.profile.restSeconds = Math.round(v);
      s.profile.dayStartHour = hour;
    });
    toast(hour > 0 ? `נשמר · היום מתחיל ב-${C.fmtHour(hour)}` : 'נשמר · היום מתחיל בחצות');
  });
  prefs.appendChild(saveP);
  host.appendChild(prefs);

  /* danger */
  const danger = elm('div', 'card');
  danger.innerHTML = `<div class="card__head"><span class="card__title">אזור מסוכן</span></div>`;
  const wipe = elm('button', 'btn btn--danger btn--block', 'מחק את כל הנתונים');
  wipe.type = 'button';
  wipe.addEventListener('click', async () => {
    if (!await confirmSheet({
      title: 'למחוק הכול?',
      text: 'כל המים, האוכל, השקילות, התבניות והאימונים יימחקו מהמכשיר. ייצא גיבוי קודם.',
      ok: 'מחק הכול', danger: true,
    })) return;
    await store.wipe();
    toast('הכול נמחק');
    ctx.navigate('#/home');
  });
  danger.appendChild(wipe);
  host.appendChild(danger);

  const about = elm('p', 'xs faint center');
  about.style.marginBlockStart = '18px';
  about.innerHTML = `MASS · גרסה <span dir="ltr">1.0</span> · כל הנתונים על המכשיר`;
  host.appendChild(about);

  return { title: 'הגדרות', back: '#/data' };
}

async function importSheet() {
  await sheet({
    title: 'ייבוא גיבוי',
    text: 'בחר קובץ JSON או הדבק את תוכנו. הייבוא מחליף את כל המצב הנוכחי.',
    build: (body, close) => {
      const file = elm('input');
      file.type = 'file';
      file.accept = 'application/json,.json';
      file.className = 'input';
      body.appendChild(file);
      const ta = elm('textarea', 'input');
      ta.placeholder = 'או הדבק כאן…';
      ta.dir = 'ltr';
      body.appendChild(ta);

      const doImport = text => {
        try {
          store.importJson(text);
          close();
          toast('הגיבוי יובא');
        } catch (e) { toast(e.message || 'ייבוא נכשל'); }
      };
      file.addEventListener('change', () => {
        const f = file.files?.[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => doImport(String(r.result));
        r.onerror = () => toast('לא הצלחתי לקרוא את הקובץ');
        r.readAsText(f);
      });
      const btn = elm('button', 'btn btn--primary btn--block', 'ייבא מהטקסט');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (!ta.value.trim()) { toast('אין מה לייבא'); return; }
        doImport(ta.value);
      });
      body.appendChild(btn);
    },
  });
}

/* --------------------------------- tab ----------------------------------- */

export default {
  id: 'data',
  render(host, route, ctx) {
    if (route.parts[0] === 'settings') return renderSettings(host, ctx);

    profileCard(host);
    calcCard(host);
    weightCard(host);

    return {
      title: 'נתונים',
      sub: C.profileComplete(store.get()) ? null : 'מלא את הפרופיל כדי להתחיל',
      actions: [{
        label: 'הגדרות',
        html: '<svg viewBox="0 0 24 24" width="20" height="20"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 3.5v2M12 18.5v2M20.5 12h-2M5.5 12h-2M17.9 6.1l-1.4 1.4M7.5 16.5l-1.4 1.4M17.9 17.9l-1.4-1.4M7.5 7.5 6.1 6.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
        fn: () => ctx.navigate('#/data/settings'),
      }],
    };
  },
};
