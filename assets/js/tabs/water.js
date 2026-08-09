/* ==========================================================================
   tabs/water.js — 💧 water tab
   ========================================================================== */

import * as store from '../store.js';
import * as C from '../calc.js';
import { ringGauge, barChart } from '../chart.js';
import { entryRow, renderJournal } from '../entries.js';
import {
  esc, elm, h, qs, qsa, toast, sheet, confirmSheet, deletableRow, emptyState,
  chartSlot, haptic, num, fieldHtml, INT_ATTRS, dayNote,
} from '../ui.js';

const WATER = '#38BDF8';
const OVER = '#34D399';
const EMOJI = ['🥛', '🍶', '💧', '🧴', '☕', '🫖', '🥤', '🍵', '🧃', '🍺', '🏺', '🚰'];

/* ------------------------------- actions --------------------------------- */

function addWater(ml, label = '') {
  const id = C.uid();
  const key = C.today();
  store.update(s => {
    if (!s.water[key]) s.water[key] = [];
    s.water[key].push({ id, ml, at: new Date().toISOString(), label });
  });
  haptic(14);
  // The toast is a shortcut, not the escape hatch — every row in "היום" and in
  // the journal carries a permanent delete button (entries.js).
  toast(`נוסף ${C.fmtInt(ml)} מ״ל`, {
    action: {
      label: 'בטל',
      fn: () => store.update(s => {
        s.water[key] = (s.water[key] || []).filter(e => e.id !== id);
        if (!s.water[key].length) delete s.water[key];
      }),
    },
  });
}

async function customAmount() {
  await sheet({
    title: 'כמות אחרת',
    build: (body, close) => {
      body.innerHTML = fieldHtml({ label: 'כמות במ״ל', id: 'w-ml', type: 'text', placeholder: '500', attrs: INT_ATTRS });
      const row = elm('div', 'grid3');
      for (const v of [250, 330, 500, 750, 1000, 1500]) {
        const b = elm('button', 'btn btn--sm', `<span dir="ltr">${v}</span>`);
        b.type = 'button';
        b.addEventListener('click', () => { close(); addWater(v); });
        row.appendChild(b);
      }
      body.appendChild(row);
      const save = elm('button', 'btn btn--water btn--block', 'הוסף');
      save.type = 'button';
      save.addEventListener('click', () => {
        const v = num(qs('#w-ml', body)?.value);
        if (!v || v <= 0) return;
        close();
        addWater(Math.round(v));
      });
      body.appendChild(save);
    },
  });
}

async function shortcutSheet(existing = null) {
  let icon = existing?.icon || '💧';
  await sheet({
    title: existing ? 'עריכת קיצור' : 'קיצור חדש',
    build: (body, close) => {
      body.innerHTML =
        fieldHtml({ label: 'שם', id: 'sc-label', value: existing?.label || '', placeholder: 'בקבוק גדול' }) +
        fieldHtml({ label: 'כמות במ״ל', id: 'sc-ml', value: existing?.ml ?? '', placeholder: '500', attrs: INT_ATTRS }) +
        `<div class="field"><span class="field__label">אייקון</span><div class="emoji-grid" id="sc-emoji"></div></div>`;
      const grid = qs('#sc-emoji', body);
      for (const e of EMOJI) {
        const b = elm('button', 'emoji-grid-item' + (e === icon ? ' is-on' : ''), e);
        b.type = 'button';
        b.className = e === icon ? 'is-on' : '';
        b.addEventListener('click', () => {
          icon = e;
          qsa('button', grid).forEach(x => x.classList.toggle('is-on', x.textContent === icon));
        });
        grid.appendChild(b);
      }
      const save = elm('button', 'btn btn--water btn--block', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const label = qs('#sc-label', body).value.trim();
        const ml = Math.round(num(qs('#sc-ml', body).value) || 0);
        if (!label || ml <= 0) { toast('צריך שם וכמות'); return; }
        store.update(s => {
          if (existing) {
            const t = s.waterShortcuts.find(x => x.id === existing.id);
            if (t) Object.assign(t, { label, ml, icon });
          } else {
            s.waterShortcuts.push({ id: C.uid(), label, ml, icon });
          }
        });
        close();
      });
      body.appendChild(save);
    },
  });
}

async function goalSheet() {
  const cur = store.get().profile.waterGoalMl;
  await sheet({
    title: 'יעד המים היומי',
    text: 'הכלל המקובל: 30–40 מ״ל לכל ק״ג משקל גוף. בימי אימון — יותר.',
    build: (body, close) => {
      body.innerHTML = fieldHtml({ label: 'יעד במ״ל', id: 'g-ml', value: cur ?? '', attrs: INT_ATTRS });
      const kg = C.currentWeight(store.get());
      if (kg) {
        const rec = elm('p', 'xs faint', `לפי המשקל שלך (<span dir="ltr">${C.fmtKg(kg)}</span> ק״ג) — <span dir="ltr">${C.fmtInt(kg * 35)}</span> מ״ל בערך.`);
        body.appendChild(rec);
      }
      const save = elm('button', 'btn btn--water btn--block', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const v = Math.round(num(qs('#g-ml', body).value) || 0);
        if (v <= 0) return;
        store.update(s => { s.profile.waterGoalMl = v; });
        close();
      });
      body.appendChild(save);
    },
  });
}

/* ------------------------------- screens --------------------------------- */

function renderMain(host, ctx) {
  const state = store.get();
  const key = C.today();
  const goal = state.profile.waterGoalMl || 0;
  const total = C.waterTotal(state, key);
  const left = Math.max(0, goal - total);
  const pct = goal ? Math.round((total / goal) * 100) : 0;

  /* --- day boundary (A1) --- */
  const note = dayNote(C.dayBoundary(), `יום ${C.dowHe(key)}`, C.fmtDM(key));
  if (note) host.appendChild(note);

  /* --- gauge --- */
  const gaugeCard = elm('div', 'card');
  gaugeCard.appendChild(chartSlot(w => {
    const size = Math.min(248, w);
    const wrap = elm('div', 'ring-wrap');
    wrap.style.width = size + 'px';
    wrap.style.margin = '0 auto';
    wrap.appendChild(ringGauge({ value: total, max: goal, size, thickness: Math.round(size * 0.082), color: WATER, overColor: OVER }));
    const center = elm('div', 'ring-wrap__center');
    center.innerHTML = `
      <div class="gauge__value" dir="ltr" style="color:${total >= goal && goal ? OVER : 'var(--text)'}">${C.fmtInt(total)}</div>
      <div class="gauge__unit">מתוך <span dir="ltr">${C.fmtInt(goal)}</span> מ״ל</div>`;
    wrap.appendChild(center);
    const box = elm('div');
    box.appendChild(wrap);
    const sub = elm('p', 'gauge__sub center', goal
      ? (total >= goal
        ? `עברת את היעד ב-<span dir="ltr">${C.fmtInt(total - goal)}</span> מ״ל 🎉`
        : `נשארו <span dir="ltr">${C.fmtInt(left)}</span> מ״ל · <span dir="ltr">${pct}%</span>`)
      : 'לא הוגדר יעד');
    sub.style.marginBlockStart = '10px';
    box.appendChild(sub);
    return box;
  }, { height: 270 }));
  host.appendChild(gaugeCard);

  /* --- shortcuts --- */
  const scCard = elm('div', 'card');
  scCard.innerHTML = `<div class="card__head"><span class="card__title">הוספה מהירה</span>
    <button class="btn btn--sm btn--quiet" data-manage>נהל</button></div>`;
  const grid = elm('div', 'shortcuts');
  for (const sc of state.waterShortcuts) {
    const btn = elm('button', 'shortcut');
    btn.type = 'button';
    btn.innerHTML = `
      <span class="shortcut__icon">${esc(sc.icon || '💧')}</span>
      <span class="shortcut__label">${esc(sc.label)}</span>
      <span class="shortcut__ml"><span dir="ltr">+${C.fmtInt(sc.ml)}</span> מ״ל</span>`;
    let lp = null, longFired = false;
    const startLP = () => {
      longFired = false;
      lp = setTimeout(async () => {
        longFired = true;
        haptic(20);
        const act = await sheet({
          title: sc.label,
          text: `${C.fmtInt(sc.ml)} מ״ל`,
          actions: [
            { label: 'מחק', cls: 'btn--danger', value: 'del' },
            { label: 'ערוך', cls: 'btn--primary', value: 'edit' },
          ],
        });
        if (act === 'edit') shortcutSheet(sc);
        if (act === 'del') {
          if (await confirmSheet({ title: 'למחוק את הקיצור?', text: sc.label, ok: 'מחק', danger: true })) {
            store.update(s => { s.waterShortcuts = s.waterShortcuts.filter(x => x.id !== sc.id); });
          }
        }
      }, 520);
    };
    const cancelLP = () => clearTimeout(lp);
    btn.addEventListener('pointerdown', startLP);
    btn.addEventListener('pointerup', cancelLP);
    btn.addEventListener('pointerleave', cancelLP);
    btn.addEventListener('pointercancel', cancelLP);
    btn.addEventListener('click', () => { if (!longFired) addWater(sc.ml, sc.label); });
    grid.appendChild(btn);
  }
  const addBtn = elm('button', 'shortcut shortcut--add');
  addBtn.type = 'button';
  addBtn.innerHTML = `<span class="shortcut__icon">＋</span><span class="shortcut__label">כמות אחרת</span>`;
  addBtn.addEventListener('click', customAmount);
  grid.appendChild(addBtn);
  scCard.appendChild(grid);
  qs('[data-manage]', scCard).addEventListener('click', () => ctx.navigate('#/water/shortcuts'));
  host.appendChild(scCard);

  /* --- today's log --- */
  const todayEntries = state.water[key] || [];
  const logCard = elm('div', 'card');
  // The date next to "היום" is the quiet, always-on version of the boundary:
  // whatever hour it is, Noam can see which day he is writing into.
  logCard.innerHTML = `<div class="card__head"><span class="card__title">היום
      <span class="card__title--sub" dir="ltr">${C.fmtDM(key)}</span></span>
    <span class="row" style="gap:8px;align-items:center">
      <span class="xs faint"><span dir="ltr">${todayEntries.length}</span> רשומות</span>
      <button class="btn btn--sm btn--quiet" type="button" data-journal>כל הימים ›</button>
    </span></div>`;
  qs('[data-journal]', logCard).addEventListener('click', () => ctx.navigate('#/water/log'));
  if (!todayEntries.length) {
    logCard.appendChild(emptyState({
      icon: '💧', title: 'עוד לא שתית היום',
      text: 'הקש על אחד הקיצורים למעלה — כל הקשה נרשמת מיד, ואפשר למחוק אותה כאן בכל רגע.',
    }));
  } else {
    const list = elm('div', 'list');
    // newest first; every row carries a visible delete (entries.js)
    for (const e of [...todayEntries].reverse()) list.appendChild(entryRow('water', key, e));
    logCard.appendChild(list);
  }
  host.appendChild(logCard);

  /* --- last 7 days --- */
  const days = C.lastNDays(7);
  const anyData = days.some(d => C.waterTotal(state, d) > 0);
  if (anyData) {
    const card = elm('div', 'card');
    card.innerHTML = `<div class="card__head"><span class="card__title">7 הימים האחרונים</span></div>`;
    card.appendChild(chartSlot(w => barChart({
      bars: days.map(d => ({
        label: C.dowHe(d),
        total: C.waterTotal(state, d),
        color: WATER,
        muted: C.waterTotal(state, d) < goal * 0.6,
      })),
      goal,
      width: w,
      height: 132,
      color: WATER,
      fmt: n => (n >= 1000 ? (n / 1000).toFixed(1) : String(Math.round(n))),
      goalLabel: 'יעד',
    }), { height: 132 }));
    const avg = days.reduce((s, d) => s + C.waterTotal(state, d), 0) / 7;
    card.appendChild(elm('p', 'xs faint center', `ממוצע: <span dir="ltr">${C.fmtInt(avg)}</span> מ״ל ליום`));
    host.appendChild(card);
  }

  return {
    title: 'מים',
    sub: goal ? `יעד יומי ${C.fmtInt(goal)} מ״ל` : 'ללא יעד',
    actions: [{
      label: 'ערוך יעד',
      html: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
      fn: goalSheet,
    }],
  };
}

function renderShortcuts(host, ctx) {
  const state = store.get();
  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">הקיצורים שלך</span></div>`;
  if (!state.waterShortcuts.length) {
    card.appendChild(emptyState({ icon: '💧', title: 'אין קיצורים', text: 'הוסף קיצור כדי לרשום שתייה בהקשה אחת.' }));
  } else {
    const list = elm('div', 'list');
    for (const sc of state.waterShortcuts) {
      const row = elm('div', 'list__item');
      row.innerHTML = `
        <span style="font-size:22px">${esc(sc.icon || '💧')}</span>
        <div class="list__main">
          <div class="list__name">${esc(sc.label)}</div>
          <div class="list__meta"><span dir="ltr">${C.fmtInt(sc.ml)}</span> מ״ל</div>
        </div>
        <button class="btn btn--sm btn--ghost" data-edit>ערוך</button>`;
      qs('[data-edit]', row).addEventListener('click', () => shortcutSheet(sc));
      list.appendChild(deletableRow(row, async () => {
        if (await confirmSheet({ title: 'למחוק?', text: sc.label, ok: 'מחק', danger: true })) {
          store.update(s => { s.waterShortcuts = s.waterShortcuts.filter(x => x.id !== sc.id); });
        }
      }, { label: `מחק את הקיצור ${sc.label}` }));
    }
    card.appendChild(list);
  }
  const add = elm('button', 'btn btn--water btn--block', '＋ קיצור חדש');
  add.type = 'button';
  add.style.marginBlockStart = '14px';
  add.addEventListener('click', () => shortcutSheet(null));
  card.appendChild(add);
  host.appendChild(card);

  return { title: 'ניהול קיצורים', back: '#/water' };
}

export { addWater };

export default {
  id: 'water',
  render(host, route, ctx) {
    if (route.parts[0] === 'shortcuts') return renderShortcuts(host, ctx);
    if (route.parts[0] === 'log') return renderJournal(host, 'water', ctx);
    return renderMain(host, ctx);
  },
};
