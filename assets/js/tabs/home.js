/* ==========================================================================
   tabs/home.js — 🏠 "where do I stand today?" in one screen + the score board
   ========================================================================== */

import * as store from '../store.js';
import * as C from '../calc.js';
import * as score from '../score.js';
import { multiRing, sparkline } from '../chart.js';
import { esc, elm, qs, chartSlot, emptyState, toast, dayNote } from '../ui.js';
import { addWater } from './water.js';
import { foodSheet } from './food.js';
import { startSession, draftSession } from './workout.js';

const WATER = '#38BDF8';
const FOOD = '#FBBF24';
const PROTEIN = '#A78BFA';
const WK = '#FB7185';
const MASS = '#34D399';

const DOW_LONG = ['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'יום שישי', 'שבת'];

/** "יום שבת · 09.08" for a LOGICAL day key — never read off the wall clock. */
function longDayLabel(key) {
  return `${DOW_LONG[C.parseKey(key).getDay()]} · ${C.fmtDM(key)}`;
}

/* ------------------------------ onboarding ------------------------------- */

function hasAnyData(state) {
  return Boolean(
    Object.keys(state.water).length || Object.keys(state.food).length ||
    state.weightLog.length || state.templates.length || state.sessions.length
  );
}

function onboarding(host, ctx) {
  const card = elm('div', 'card');
  card.innerHTML = `
    <div class="center" style="padding-block:8px 18px">
      <div style="font-size:38px;font-weight:900;letter-spacing:-.04em">MASS</div>
      <p class="small muted" style="margin-block-start:6px">מים · תזונה · מסה · אימונים</p>
    </div>
    <div class="section-title">שלושה צעדים כדי להתחיל</div>
    <div class="list" id="ob-list"></div>`;
  const list = qs('#ob-list', card);
  const state = store.get();
  const steps = [
    { n: 1, title: 'מלא את הפרופיל', text: 'מין, גיל, גובה, משקל — כדי לחשב BMR, TDEE ויעד קלורי.', done: C.profileComplete(state), go: '#/data' },
    { n: 2, title: 'הגדר יעד מסה', text: 'לאיזה משקל אתה הולך ובכמה שבועות.', done: Boolean(state.profile.goalWeightKg), go: '#/data' },
    { n: 3, title: 'בנה תבנית אימון', text: 'יום אימון קבוע עם התרגילים שלו. משם כל אימון מתחיל בהקשה אחת.', done: state.templates.length > 0, go: '#/workout/template/new' },
  ];
  for (const s of steps) {
    const row = elm('div', 'list__item');
    row.style.cursor = 'pointer';
    row.innerHTML = `
      <span style="width:26px;height:26px;flex:none;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:800;
        background:${s.done ? MASS : 'var(--surface-3)'};color:${s.done ? '#07130D' : 'var(--faint)'}">${s.done ? '✓' : s.n}</span>
      <div class="list__main">
        <div class="list__name">${esc(s.title)}</div>
        <div class="list__meta">${esc(s.text)}</div>
      </div>
      <span class="faint">‹</span>`;
    row.addEventListener('click', () => ctx.navigate(s.go));
    list.appendChild(row);
  }
  host.appendChild(card);
}

/* --------------------------------- home ---------------------------------- */

function renderHome(host, ctx) {
  const state = store.get();
  const key = C.today();
  const t = C.targets(state);
  const water = C.waterTotal(state, key);
  const food = C.foodTotals(state, key);
  const day = score.dayScore(state, key);
  const total = score.totalPoints(state);
  const rk = score.rankFor(total);
  const st = score.streak(state);

  if (!hasAnyData(state) && !C.profileComplete(state)) {
    onboarding(host, ctx);
    return { title: 'MASS', sub: 'ברוך הבא' };
  }

  /* --- day boundary (A1) --- */
  const note = dayNote(C.dayBoundary(), DOW_LONG[C.parseKey(key).getDay()], C.fmtDM(key));
  if (note) host.appendChild(note);

  /* --- rings --- */
  const ringCard = elm('div', 'card');
  ringCard.appendChild(chartSlot(w => {
    const size = Math.min(216, w);
    const box = elm('div');
    const wrap = elm('div', 'ring-wrap');
    wrap.style.width = size + 'px';
    wrap.style.margin = '0 auto';
    wrap.appendChild(multiRing({
      size, thickness: Math.round(size * 0.062), gap: 5,
      rings: [
        { value: water, max: t.water || 1, color: WATER },
        { value: food.kcal, max: t.kcal || 1, color: FOOD },
        { value: food.protein, max: t.protein || 1, color: PROTEIN },
      ],
    }));
    const center = elm('div', 'ring-wrap__center');
    center.innerHTML = `
      <div class="gauge__value" dir="ltr" style="font-size:34px;color:${day.points > 0 ? MASS : 'var(--text)'}">${day.points}</div>
      <div class="gauge__unit">${day.points === 1 ? 'נקודה היום' : 'נקודות היום'}</div>`;
    wrap.appendChild(center);
    box.appendChild(wrap);
    return box;
  }, { height: 230 }));

  const legend = elm('div', 'grid3');
  legend.style.marginBlockStart = '10px';
  const cell = (label, cur, goal, unit, color) => `
    <div class="center">
      <div class="xs" style="color:${color};font-weight:800">${esc(label)}</div>
      <div class="list__value" dir="ltr" style="font-size:16px;margin-block-start:2px">${C.fmtInt(cur)}</div>
      <div class="xs faint">${goal ? `מתוך <span dir="ltr">${C.fmtInt(goal)}</span> ${unit}` : unit}</div>
    </div>`;
  legend.innerHTML =
    cell('מים', water, t.water, 'מ״ל', WATER) +
    cell('קלוריות', food.kcal, t.kcal, 'קק״ל', FOOD) +
    cell('חלבון', food.protein, t.protein, 'ג׳', PROTEIN);
  ringCard.appendChild(legend);
  host.appendChild(ringCard);

  /* --- quick actions --- */
  const quick = elm('div', 'quick');
  const firstShortcut = state.waterShortcuts[0];
  const mk = (icon, label, fn) => {
    const b = elm('button', 'quick__btn');
    b.type = 'button';
    b.innerHTML = `<span>${icon}</span><span>${esc(label)}</span>`;
    b.addEventListener('click', fn);
    return b;
  };
  quick.appendChild(mk(firstShortcut?.icon || '🥛', firstShortcut ? `${firstShortcut.label}` : 'מים', () => {
    addWater(firstShortcut ? firstShortcut.ml : 250, firstShortcut?.label || '');
  }));
  quick.appendChild(mk('🍽️', 'הוסף אוכל', () => foodSheet(null)));
  quick.appendChild(mk('🏋️', 'התחל אימון', () => ctx.navigate('#/workout')));
  host.appendChild(quick);

  /* --- streak + rank --- */
  const rankCard = elm('div', 'card');
  rankCard.style.cursor = 'pointer';
  rankCard.innerHTML = `
    <div class="row row--between">
      <div class="streak">
        <span style="font-size:24px">🔥</span>
        <span class="streak__n" dir="ltr">${st}</span>
        <span class="small muted">${st === 1 ? 'יום ברצף' : 'ימים ברצף'}</span>
      </div>
      <div style="text-align:end">
        <div class="rank__name">${esc(rk.rank.name)}</div>
        <div class="xs faint"><span dir="ltr">${C.fmtInt(total)}</span> נק׳</div>
      </div>
    </div>
    <div class="bar" style="margin-block-start:12px"><div class="bar__fill" style="width:${Math.round(rk.progress * 100)}%"></div></div>
    <div class="xs faint" style="margin-block-start:6px">${rk.next
      ? `עוד <span dir="ltr">${C.fmtInt(rk.toNext)}</span> נקודות ל<b>${esc(rk.next.name)}</b>`
      : 'הדרגה הגבוהה ביותר 👑'}</div>`;
  rankCard.addEventListener('click', () => ctx.navigate('#/home/score'));
  host.appendChild(rankCard);

  /* --- weight --- */
  const log = state.weightLog || [];
  const wCard = elm('div', 'card');
  wCard.style.cursor = 'pointer';
  if (!log.length) {
    wCard.innerHTML = `<div class="card__head"><span class="card__title">מסה</span></div>`;
    wCard.appendChild(emptyState({ icon: '⚖️', title: 'אין שקילות', text: 'הוסף שקילה ראשונה בטאב נתונים.' }));
  } else {
    const last = log[log.length - 1];
    const goal = state.profile.goalWeightKg;
    const diff = goal ? goal - last.kg : null;
    wCard.innerHTML = `
      <div class="row row--between">
        <div>
          <div class="card__title">משקל אחרון</div>
          <div class="gauge__value" style="font-size:30px;margin-block-start:2px;white-space:nowrap"><span dir="ltr">${C.fmtKg(last.kg)}</span><span style="font-size:14px;color:var(--muted)"> ק״ג</span></div>
          <div class="xs faint" dir="ltr">${C.fmtDMY(last.date)}</div>
        </div>
        <div id="h-spark" style="text-align:end"></div>
      </div>
      ${diff != null ? `<div class="small" style="margin-block-start:10px;color:var(--muted)">
        ${diff === 0 ? 'הגעת ליעד 🎯' : `נשארו <b dir="ltr" style="color:${MASS}">${C.fmtKg(Math.abs(diff))}</b> ק״ג ${diff > 0 ? 'לעלות' : 'לרדת'} עד <span dir="ltr">${C.fmtKg(goal)}</span> ק״ג`}</div>` : ''}`;
    const spark = qs('#h-spark', wCard);
    const pts = log.slice(-14).map(w => ({ x: C.daysBetween(log[0].date, w.date), y: w.kg }));
    if (pts.length >= 2) spark.appendChild(sparkline({ points: pts, width: 108, height: 34, color: MASS }));
  }
  wCard.addEventListener('click', () => ctx.navigate('#/data'));
  host.appendChild(wCard);

  /* --- next workout --- */
  const draft = draftSession(state);
  if (state.templates.length) {
    const nCard = elm('div', 'card');
    if (draft) {
      nCard.innerHTML = `<div class="card__head"><span class="card__title" style="color:${WK}">אימון פתוח</span></div>
        <div class="list__name" style="font-size:17px;margin-block-end:12px">${esc(draft.templateName)}</div>`;
      const go = elm('button', 'btn btn--workout btn--block', 'המשך אימון');
      go.type = 'button';
      go.addEventListener('click', () => ctx.navigate(`#/workout/session/${draft.id}`));
      nCard.appendChild(go);
    } else {
      const done = C.completedSessions(state);
      const withLast = state.templates.map(tp => ({
        tp, last: done.find(s => s.templateId === tp.id)?.date || '0000-00-00',
      })).sort((a, b) => a.last.localeCompare(b.last));
      const next = withLast[0];
      const daysAgo = next.last === '0000-00-00' ? null : C.daysBetween(next.last, C.today());
      nCard.innerHTML = `<div class="card__head"><span class="card__title">האימון הבא</span>
        <span class="xs faint">${daysAgo == null ? 'עוד לא בוצע' : (daysAgo === 0 ? 'בוצע היום' : `לפני ${daysAgo} ימים`)}</span></div>
        <div class="list__name" style="font-size:17px;margin-block-end:12px">${esc(next.tp.name)}</div>`;
      const go = elm('button', 'btn btn--workout btn--block', 'התחל אימון');
      go.type = 'button';
      go.addEventListener('click', () => {
        const id = startSession(next.tp);
        ctx.navigate(`#/workout/session/${id}`);
      });
      nCard.appendChild(go);
    }
    host.appendChild(nCard);
  }

  // The header names the LOGICAL day, derived from `key`. It used to read
  // new Date().getDay() straight off the wall clock — at 00:30 that printed
  // tomorrow's weekday above today's numbers. Exactly the split this wave
  // exists to kill: one source (dayKeyAt), every screen.
  return {
    title: 'MASS',
    sub: longDayLabel(key),
    actions: [{
      label: 'לוח נקודות',
      html: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 3l2.4 5.6 6 .5-4.6 4 1.4 5.9L12 15.9 6.8 19l1.4-5.9-4.6-4 6-.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
      fn: () => ctx.navigate('#/home/score'),
    }],
  };
}

/* ------------------------------ score board ------------------------------ */

function renderScore(host, route, ctx) {
  const state = store.get();
  const total = score.totalPoints(state);
  const rk = score.rankFor(total);
  const st = score.streak(state);
  const range = score.scoreRange(state);

  const head = elm('div', 'card');
  head.innerHTML = `
    <div class="center">
      <div class="xs faint">סך הכול</div>
      <div class="gauge__value" dir="ltr" style="font-size:52px;color:${MASS}">${C.fmtInt(total)}</div>
      <div class="rank__name" style="margin-block-start:4px">${esc(rk.rank.name)}</div>
    </div>
    <div class="bar" style="margin-block-start:14px"><div class="bar__fill" style="width:${Math.round(rk.progress * 100)}%"></div></div>
    <div class="row row--between xs faint" style="margin-block-start:6px">
      <span>${esc(rk.rank.name)}</span>
      <span>${rk.next ? esc(rk.next.name) : '👑'}</span>
    </div>
    <div class="grid2" style="margin-block-start:16px">
      <div class="kpi center"><div class="kpi__label">רצף</div><div class="kpi__value" dir="ltr">🔥 ${st}</div></div>
      <div class="kpi center"><div class="kpi__label">היום</div><div class="kpi__value" dir="ltr">${score.dayScore(state, C.today()).points}</div></div>
    </div>`;
  host.appendChild(head);

  /* calendar of the current month — anchored on the LOGICAL day, so that at
     00:30 on the 1st the grid still shows the month Noam is living in. */
  const now = C.parseKey(C.today());
  const monthOffset = Number(route.parts[1] || 0);
  const cur = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const monthName = cur.toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(cur.getFullYear(), cur.getMonth() + 1, 0).getDate();
  const firstDow = cur.getDay();

  const cal = elm('div', 'card');
  cal.innerHTML = `<div class="card__head">
      <!-- RTL: "back" points RIGHT and "forward" points LEFT — chevrons are not bidi-mirrored -->
      <button class="btn btn--sm btn--quiet" data-prev>› קודם</button>
      <span class="card__title">${esc(monthName)}</span>
      <button class="btn btn--sm btn--quiet" data-next ${monthOffset >= 0 ? 'disabled' : ''}>הבא ‹</button>
    </div>
    <div class="cal" id="cal-grid"></div>`;
  const grid = qs('#cal-grid', cal);
  for (const d of ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש']) grid.appendChild(elm('div', 'cal__dow', d));
  for (let i = 0; i < firstDow; i++) grid.appendChild(elm('div', 'cal__day is-blank'));
  for (let d = 1; d <= daysInMonth; d++) {
    // calendarKey, NOT dayKeyAt: `d` is already an explicit calendar date at
    // midnight. Running it through the boundary would shift every cell a day.
    const key = C.calendarKey(new Date(cur.getFullYear(), cur.getMonth(), d));
    const pts = range[key];
    let cls = 'cal__day';
    if (pts != null) {
      if (pts < 0) cls += ' neg';
      else if (pts >= 12) cls += ' lv3';
      else if (pts >= 6) cls += ' lv2';
      else if (pts > 0) cls += ' lv1';
    }
    if (key === C.today()) cls += ' is-today';
    const cell = elm('div', cls, String(d));
    cell.title = pts != null ? `${pts} נקודות` : '';
    grid.appendChild(cell);
  }
  qs('[data-prev]', cal).addEventListener('click', () => ctx.navigate(`#/home/score/${monthOffset - 1}`));
  qs('[data-next]', cal).addEventListener('click', () => { if (monthOffset < 0) ctx.navigate(`#/home/score/${monthOffset + 1}`); });
  host.appendChild(cal);

  /* rules */
  const rules = elm('div', 'card');
  rules.innerHTML = `<div class="card__head"><span class="card__title">איך צוברים</span></div>`;
  const rl = elm('div', 'list');
  const todayB = score.dayScore(state, C.today()).breakdown;
  for (const r of score.RULES) {
    const row = elm('div', 'list__item');
    const active = todayB[r.id] != null;
    row.innerHTML = `
      <div class="list__main"><div class="list__name" style="font-weight:${active ? 700 : 500};color:${active ? 'var(--text)' : 'var(--muted)'}">${esc(r.label)}</div></div>
      <span class="tag ${r.points > 0 ? (active ? 'tag--ok' : '') : 'tag--bad'}" dir="ltr">${r.points > 0 ? '+' : '−'}${Math.abs(r.points)}</span>`;
    rl.appendChild(row);
  }
  rules.appendChild(rl);
  host.appendChild(rules);

  /* achievements */
  const ach = elm('div', 'card');
  ach.innerHTML = `<div class="card__head"><span class="card__title">הישגים</span></div>`;
  for (const a of score.achievements(state)) {
    const row = elm('div', 'ach' + (a.done ? ' is-on' : ''));
    row.innerHTML = `
      <span class="ach__icon">${a.icon}</span>
      <div class="list__main">
        <div class="ach__name">${esc(a.name)}</div>
        <div class="list__meta">${esc(a.desc)}</div>
      </div>
      ${a.done ? '<span class="tag tag--ok">הושג</span>' : (a.progress ? `<span class="tag" dir="ltr">${esc(a.progress)}</span>` : '')}`;
    ach.appendChild(row);
  }
  host.appendChild(ach);

  return { title: 'לוח נקודות', back: '#/home' };
}

export default {
  id: 'home',
  render(host, route, ctx) {
    if (route.parts[0] === 'score') return renderScore(host, route, ctx);
    return renderHome(host, ctx);
  },
};
