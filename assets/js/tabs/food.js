/* ==========================================================================
   tabs/food.js — 🍽️ calories, protein and the food library
   ========================================================================== */

import * as store from '../store.js';
import * as C from '../calc.js';
import { ringGauge, barChart } from '../chart.js';
import { entryRow, renderJournal } from '../entries.js';
import {
  esc, elm, qs, qsa, clear, toast, sheet, confirmSheet, deletableRow, emptyState,
  chartSlot, num, fieldHtml, NUM_ATTRS, INT_ATTRS, haptic,
} from '../ui.js';

const FOOD = '#FBBF24';
const PROTEIN = '#A78BFA';
const OVER = '#FB7185';

/* ------------------------------- library --------------------------------- */

function libSearch(state, q) {
  const query = String(q || '').trim().toLowerCase();
  const lib = [...(state.foodLibrary || [])];
  const scored = lib
    .filter(x => !query || x.name.toLowerCase().includes(query))
    .sort((a, b) => {
      if (query) {
        const as = a.name.toLowerCase().startsWith(query) ? 0 : 1;
        const bs = b.name.toLowerCase().startsWith(query) ? 0 : 1;
        if (as !== bs) return as - bs;
      }
      return (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name, 'he');
    });
  return scored;
}

function rememberFood(draft, { name, kcal, protein }) {
  const key = name.trim().toLowerCase();
  const hit = (draft.foodLibrary || []).find(x => x.name.trim().toLowerCase() === key);
  if (hit) {
    hit.kcal = kcal;
    hit.protein = protein;
    hit.uses = (hit.uses || 0) + 1;
  } else {
    draft.foodLibrary.push({ id: C.uid(), name: name.trim(), kcal, protein, uses: 1 });
  }
}

function addFood({ name, kcal, protein }) {
  const key = C.today();
  const id = C.uid();
  store.update(s => {
    if (!s.food[key]) s.food[key] = [];
    s.food[key].push({ id, name: name.trim(), kcal, protein, at: new Date().toISOString() });
    rememberFood(s, { name, kcal, protein });
  });
  haptic(12);
  // The toast is a shortcut, not the escape hatch — every row in "מה אכלת היום"
  // and in the journal carries a permanent delete button (entries.js).
  toast(`${name} נוסף`, {
    action: {
      label: 'בטל',
      fn: () => store.update(s => {
        s.food[key] = (s.food[key] || []).filter(e => e.id !== id);
        if (!s.food[key].length) delete s.food[key];
      }),
    },
  });
}

/* ------------------------------- add sheet ------------------------------- */

async function foodSheet(existing = null) {
  await sheet({
    title: existing ? 'עריכת מאכל' : 'הוספת אוכל',
    build: (body, close) => {
      body.innerHTML = `
        ${fieldHtml({ label: 'שם', id: 'f-name', value: existing?.name || '', placeholder: 'בורקס תפו״א', attrs: 'autocomplete="off" enterkeyhint="next"' })}
        <div class="suggest" id="f-suggest" hidden></div>
        <div class="grid2">
          ${fieldHtml({ label: 'קלוריות', id: 'f-kcal', value: existing?.kcal ?? '', placeholder: '300', attrs: INT_ATTRS })}
          ${fieldHtml({ label: 'חלבון (גרם)', id: 'f-prot', value: existing?.protein ?? '', placeholder: '6', attrs: NUM_ATTRS })}
        </div>`;

      const nameEl = qs('#f-name', body);
      const kcalEl = qs('#f-kcal', body);
      const protEl = qs('#f-prot', body);
      const sug = qs('#f-suggest', body);

      const commit = ({ name, kcal, protein }) => {
        if (existing) {
          const key = C.today();
          store.update(s => {
            const row = (s.food[key] || []).find(e => e.id === existing.id);
            if (row) Object.assign(row, { name: name.trim(), kcal, protein });
            rememberFood(s, { name, kcal, protein });
          });
          toast('עודכן');
        } else {
          addFood({ name, kcal, protein });
        }
        close();
      };

      const paintSuggest = () => {
        if (existing) { sug.hidden = true; return; }
        const q = nameEl.value.trim();
        const hits = libSearch(store.get(), q).slice(0, 6);
        clear(sug);
        if (!hits.length) { sug.hidden = true; return; }
        sug.hidden = false;
        for (const f of hits) {
          const row = elm('div', 'suggest__item');
          row.innerHTML = `
            <span class="suggest__name">${esc(f.name)}</span>
            <span class="suggest__vals"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל · <span dir="ltr">${C.fmtInt(f.protein)}</span>ג׳</span>`;
          const fill = elm('button', 'btn btn--sm btn--quiet', '✎');
          fill.type = 'button';
          fill.title = 'מלא בטופס';
          fill.addEventListener('click', ev => {
            ev.stopPropagation();
            nameEl.value = f.name; kcalEl.value = f.kcal; protEl.value = f.protein;
            sug.hidden = true;
          });
          row.appendChild(fill);
          row.addEventListener('click', () => commit({ name: f.name, kcal: f.kcal, protein: f.protein }));
          sug.appendChild(row);
        }
      };

      nameEl.addEventListener('input', paintSuggest);
      nameEl.addEventListener('focus', paintSuggest);
      paintSuggest();

      const save = elm('button', 'btn btn--food btn--block', existing ? 'שמור' : 'הוסף');
      save.type = 'button';
      save.addEventListener('click', () => {
        const name = nameEl.value.trim();
        const kcal = Math.round(num(kcalEl.value) || 0);
        const protein = C.round(num(protEl.value) || 0, 1);
        if (!name) { toast('צריך שם'); return; }
        if (kcal <= 0) { toast('צריך קלוריות'); return; }
        commit({ name, kcal, protein });
      });
      body.appendChild(save);
    },
  });
}

async function kcalOverrideSheet() {
  const p = store.get().profile;
  await sheet({
    title: 'יעד הקלוריות',
    text: 'הערך המחושב מגיע מטאב נתונים. דריסה כאן גוברת עליו עד שתנקה אותה.',
    build: (body, close) => {
      body.innerHTML = fieldHtml({ label: 'יעד קלוריות', id: 'k-v', value: p.calorieOverride ?? '', placeholder: String(C.targets(store.get()).kcal ?? ''), attrs: INT_ATTRS });
      const row = elm('div', 'row');
      row.style.gap = '8px';
      const clr = elm('button', 'btn btn--ghost grow', 'חזור למחושב');
      clr.type = 'button';
      clr.addEventListener('click', () => { store.update(s => { s.profile.calorieOverride = null; }); close(); });
      const save = elm('button', 'btn btn--food grow', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const v = Math.round(num(qs('#k-v', body).value) || 0);
        store.update(s => { s.profile.calorieOverride = v > 0 ? v : null; });
        close();
      });
      row.appendChild(clr); row.appendChild(save);
      body.appendChild(row);
    },
  });
}

/* -------------------------------- screens -------------------------------- */

function renderMain(host, ctx) {
  const state = store.get();
  const key = C.today();
  const t = C.targets(state);
  const totals = C.foodTotals(state, key);
  const entries = state.food[key] || [];

  /* gauges */
  const gauge = elm('div', 'card');
  gauge.appendChild(chartSlot(w => {
    const size = Math.min(236, w);
    const box = elm('div');
    const wrap = elm('div', 'ring-wrap');
    wrap.style.width = size + 'px';
    wrap.style.margin = '0 auto';
    wrap.appendChild(ringGauge({
      value: totals.kcal, max: t.kcal || 0, size,
      thickness: Math.round(size * 0.085), color: FOOD, overColor: OVER,
    }));
    const center = elm('div', 'ring-wrap__center');
    center.innerHTML = `
      <div class="gauge__value" dir="ltr">${C.fmtInt(totals.kcal)}</div>
      <div class="gauge__unit">מתוך <span dir="ltr">${t.kcal ? C.fmtInt(t.kcal) : '—'}</span> קק״ל</div>`;
    wrap.appendChild(center);
    box.appendChild(wrap);
    return box;
  }, { height: 250 }));

  const editK = elm('button', 'btn btn--sm btn--quiet', '✎ ערוך יעד קלוריות');
  editK.type = 'button';
  editK.style.display = 'block';
  editK.style.marginInline = 'auto';
  editK.addEventListener('click', kcalOverrideSheet);
  gauge.appendChild(editK);

  /* protein bar */
  const pPct = t.protein ? Math.min(100, (totals.protein / t.protein) * 100) : 0;
  const pBox = elm('div');
  pBox.style.marginBlockStart = '16px';
  pBox.innerHTML = `
    <div class="row row--between" style="margin-block-end:6px">
      <span class="card__title" style="color:${PROTEIN}">חלבון</span>
      <span class="list__value" style="font-size:15px"><span dir="ltr">${C.fmtInt(totals.protein)}</span>
        <span class="faint" style="font-weight:600">מתוך <span dir="ltr">${t.protein ? C.fmtInt(t.protein) : '—'}</span> ג׳</span></span>
    </div>
    <div class="bar"><div class="bar__fill" style="width:${pPct}%;background:${PROTEIN}"></div></div>`;
  gauge.appendChild(pBox);

  /* summary line */
  const leftK = t.kcal ? t.kcal - totals.kcal : null;
  const leftP = t.protein ? t.protein - totals.protein : null;
  const sum = elm('p', 'small center');
  sum.style.marginBlockStart = '14px';
  sum.style.color = 'var(--muted)';
  const parts = [];
  if (leftK != null) parts.push(leftK >= 0
    ? `נשארו <b style="color:${FOOD}" dir="ltr">${C.fmtInt(leftK)}</b> קק״ל`
    : `חרגת ב-<b style="color:${OVER}" dir="ltr">${C.fmtInt(-leftK)}</b> קק״ל`);
  if (leftP != null) parts.push(leftP > 0
    ? `חסרים <b style="color:${PROTEIN}" dir="ltr">${C.fmtInt(leftP)}</b>ג׳ חלבון`
    : `יעד החלבון הושלם ✓`);
  sum.innerHTML = parts.join(' · ') || 'הגדר יעדים בטאב נתונים';
  gauge.appendChild(sum);
  host.appendChild(gauge);

  /* quick add from library */
  const top = libSearch(state, '').slice(0, 6);
  if (top.length) {
    const quick = elm('div', 'card');
    quick.innerHTML = `<div class="card__head"><span class="card__title">מהספרייה</span>
      <button class="btn btn--sm btn--quiet" data-lib>נהל</button></div>`;
    const list = elm('div', 'suggest');
    for (const f of top) {
      const row = elm('div', 'suggest__item');
      row.innerHTML = `
        <span class="suggest__name">${esc(f.name)}</span>
        <span class="suggest__vals"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל · <span dir="ltr">${C.fmtInt(f.protein)}</span>ג׳</span>`;
      row.addEventListener('click', () => addFood({ name: f.name, kcal: f.kcal, protein: f.protein }));
      list.appendChild(row);
    }
    quick.appendChild(list);
    qs('[data-lib]', quick).addEventListener('click', () => ctx.navigate('#/food/library'));
    host.appendChild(quick);
  }

  /* today's log */
  const logCard = elm('div', 'card');
  logCard.innerHTML = `<div class="card__head"><span class="card__title">מה אכלת היום</span>
    <span class="row" style="gap:8px;align-items:center">
      <span class="xs faint"><span dir="ltr">${entries.length}</span> רשומות</span>
      <button class="btn btn--sm btn--quiet" type="button" data-journal>כל הימים ›</button>
    </span></div>`;
  qs('[data-journal]', logCard).addEventListener('click', () => ctx.navigate('#/food/log'));
  if (!entries.length) {
    logCard.appendChild(emptyState({
      icon: '🍽️', title: 'עוד לא רשמת אוכל',
      text: 'הקש על הכפתור הצהוב למטה. כל מאכל שתוסיף נשמר בספרייה — בפעם הבאה זו הקשה אחת.',
    }));
  } else {
    const list = elm('div', 'list');
    // newest first; tap the row to edit, tap the trash to delete (entries.js)
    for (const e of [...entries].reverse()) {
      list.appendChild(entryRow('food', key, e, {
        onEdit: foodSheet,
        extraMeta: `<span dir="ltr">${C.fmtInt(e.protein)}</span>ג׳ חלבון`,
      }));
    }
    logCard.appendChild(list);
  }
  host.appendChild(logCard);

  /* 7 days */
  const days = C.lastNDays(7);
  if (days.some(d => (state.food[d] || []).length)) {
    const card = elm('div', 'card');
    card.innerHTML = `<div class="card__head"><span class="card__title">7 הימים האחרונים</span></div>`;
    card.appendChild(chartSlot(w => barChart({
      bars: days.map(d => {
        const list = state.food[d] || [];
        return {
          label: C.dowHe(d),
          total: list.reduce((s, e) => s + (e.kcal || 0), 0),
          segments: list.map((e, i) => ({ value: e.kcal || 0, color: FOOD })),
        };
      }),
      goal: t.kcal || null,
      width: w, height: 138, color: FOOD,
      fmt: n => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n))),
    }), { height: 138 }));
    host.appendChild(card);
  }

  /* FAB */
  const fab = elm('button', 'fab', '＋');
  fab.type = 'button';
  fab.setAttribute('aria-label', 'הוסף אוכל');
  fab.addEventListener('click', () => foodSheet(null));
  host.appendChild(fab);

  return {
    title: 'אוכל',
    sub: t.kcal ? `יעד ${C.fmtInt(t.kcal)} קק״ל · ${C.fmtInt(t.protein || 0)}ג׳ חלבון` : 'ללא יעד',
    actions: [{
      label: 'ספריית מאכלים',
      html: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 5h16M4 12h16M4 19h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      fn: () => ctx.navigate('#/food/library'),
    }],
  };
}

function renderLibrary(host, ctx) {
  const state = store.get();
  const card = elm('div', 'card');
  card.innerHTML = `
    <div class="card__head"><span class="card__title">ספריית המאכלים</span>
      <span class="card__title" dir="ltr">${state.foodLibrary.length}</span></div>
    <input class="input" id="lib-q" placeholder="חיפוש…" autocomplete="off">
    <div id="lib-list" style="margin-block-start:12px"></div>`;

  const listBox = qs('#lib-list', card);
  const paint = () => {
    const q = qs('#lib-q', card).value;
    const hits = libSearch(state, q);
    clear(listBox);
    if (!hits.length) {
      listBox.appendChild(emptyState({
        icon: '📖', title: state.foodLibrary.length ? 'אין התאמה' : 'הספרייה ריקה',
        text: state.foodLibrary.length ? 'נסה מילה אחרת.' : 'כל מאכל שתוסיף בטאב אוכל נשמר כאן אוטומטית.',
      }));
      return;
    }
    const list = elm('div', 'list');
    for (const f of hits) {
      const row = elm('div', 'list__item');
      row.innerHTML = `
        <div class="list__main">
          <div class="list__name">${esc(f.name)}</div>
          <div class="list__meta"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל · <span dir="ltr">${C.fmtInt(f.protein)}</span>ג׳ · ${f.uses || 0} פעמים</div>
        </div>
        <button class="btn btn--sm btn--ghost" data-edit>ערוך</button>`;
      qs('[data-edit]', row).addEventListener('click', () => libEditSheet(f));
      list.appendChild(deletableRow(row, async () => {
        if (await confirmSheet({ title: 'למחוק מהספרייה?', text: f.name, ok: 'מחק', danger: true })) {
          store.update(s => { s.foodLibrary = s.foodLibrary.filter(x => x.id !== f.id); });
        }
      }, { label: `מחק את ${f.name} מהספרייה` }));
    }
    listBox.appendChild(list);
  };
  qs('#lib-q', card).addEventListener('input', paint);
  paint();
  host.appendChild(card);

  return { title: 'ספריית מאכלים', back: '#/food' };
}

async function libEditSheet(item) {
  await sheet({
    title: 'עריכת פריט',
    build: (body, close) => {
      body.innerHTML = `
        ${fieldHtml({ label: 'שם', id: 'l-n', value: item.name })}
        <div class="grid2">
          ${fieldHtml({ label: 'קלוריות', id: 'l-k', value: item.kcal, attrs: INT_ATTRS })}
          ${fieldHtml({ label: 'חלבון (גרם)', id: 'l-p', value: item.protein, attrs: NUM_ATTRS })}
        </div>`;
      const save = elm('button', 'btn btn--food btn--block', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const name = qs('#l-n', body).value.trim();
        const kcal = Math.round(num(qs('#l-k', body).value) || 0);
        const protein = C.round(num(qs('#l-p', body).value) || 0, 1);
        if (!name) { toast('צריך שם'); return; }
        store.update(s => {
          const t = s.foodLibrary.find(x => x.id === item.id);
          if (t) Object.assign(t, { name, kcal, protein });
        });
        close();
      });
      body.appendChild(save);
    },
  });
}

export { foodSheet, addFood };

export default {
  id: 'food',
  render(host, route, ctx) {
    if (route.parts[0] === 'library') return renderLibrary(host, ctx);
    if (route.parts[0] === 'log') {
      return renderJournal(host, 'food', ctx, {
        onEdit: foodSheet,
        metaFor: e => `<span dir="ltr">${C.fmtInt(e.protein)}</span>ג׳ חלבון`,
      });
    }
    return renderMain(host, ctx);
  },
};
