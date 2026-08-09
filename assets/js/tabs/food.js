/* ==========================================================================
   tabs/food.js — 🍽️ calories, protein and the food library
   ========================================================================== */

import * as store from '../store.js';
import * as C from '../calc.js';
import { ringGauge, barChart } from '../chart.js';
import { entryRow, renderJournal } from '../entries.js';
import {
  esc, elm, qs, qsa, clear, toast, sheet, confirmSheet, deletableRow, emptyState,
  chartSlot, num, fieldHtml, NUM_ATTRS, INT_ATTRS, haptic, dayNote,
} from '../ui.js';

const FOOD = '#FBBF24';
const PROTEIN = '#A78BFA';
const OVER = '#FB7185';

const ITEM = store.FOOD_UNIT.ITEM;
const PER100 = store.FOOD_UNIT.PER_100G;

/* ==========================================================================
   THE FOOD MODEL (wave B)

   Noam's own words: "I eat a plate of pasta, that's 150 calories per 100 g.
   It's worth adding an optional gram column... but in a lot of foods it isn't
   by gram, it's simply calories."

   So a library item is one of exactly two things:
     unit:'item'     "בורקס תפו״א" = 150 kcal · 2 g protein per serving
     unit:'per100g'  "פסטה"        = 150 kcal · 5 g protein per 100 g
   Serving is the DEFAULT. Weight is never forced on a food that has no weight.

   ★ The prize is the protein. Calories he can eyeball; protein is the number
   he says he suffers over. Fill it in ONCE per food and every future portion
   computes it by itself.

   And the library takes everything, silently. The earlier idea — "only save a
   food after the second time" — was withdrawn: it withholds the benefit from
   exactly the foods he already knows he will eat again. Instead nothing is
   asked at eating time, and the picker's ORDER does the work: frequent food
   rises, a one-off ("pasta and meat on a plate") sinks on its own.
   ========================================================================== */

const nameKey = n => String(n || '').trim().toLowerCase();

/** True when the protein figure has never actually been filled in (B2). */
export function proteinMissing(item) {
  return !item.proteinKnown;
}

/**
 * The picker's order: FREQUENCY first, then RECENCY, then name.
 * That is what makes a one-off sink without Noam deciding anything.
 * With a query typed, prefix matches jump the queue.
 */
function libSearch(state, q, { filter = 'all' } = {}) {
  const query = nameKey(q);
  let lib = [...(state.foodLibrary || [])];
  if (filter === 'noprotein') lib = lib.filter(proteinMissing);
  if (filter === 'once') lib = lib.filter(x => (x.uses || 0) <= 1);
  return lib
    .filter(x => !query || x.name.toLowerCase().includes(query))
    .sort((a, b) => {
      if (query) {
        const as = a.name.toLowerCase().startsWith(query) ? 0 : 1;
        const bs = b.name.toLowerCase().startsWith(query) ? 0 : 1;
        if (as !== bs) return as - bs;
      }
      const byUse = (b.uses || 0) - (a.uses || 0);
      if (byUse) return byUse;
      const byRecent = String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || ''));
      if (byRecent) return byRecent;
      return a.name.localeCompare(b.name, 'he');
    });
}

export function libFind(state, name) {
  const k = nameKey(name);
  return (state.foodLibrary || []).find(x => nameKey(x.name) === k) || null;
}

/**
 * Everything is remembered, without asking. For a per-100g item the figures
 * stored are the PER-100g figures, never the portion just eaten — otherwise
 * one 300 g plate would poison the food's definition forever.
 */
function rememberFood(draft, { name, kcal, protein, unit = ITEM, per100 = null, proteinKnown }) {
  const hit = libFind(draft, name);
  const known = proteinKnown ?? (Number(protein) > 0);
  if (hit) {
    if (unit === PER100 && per100) {
      hit.unit = PER100;
      hit.kcal = per100.kcal;
      hit.protein = per100.protein;
    } else if (hit.unit !== PER100) {
      hit.kcal = kcal;
      hit.protein = protein;
    }
    if (known) hit.proteinKnown = true;
    hit.uses = (hit.uses || 0) + 1;
    hit.lastUsedAt = new Date().toISOString();
  } else {
    draft.foodLibrary.push({
      id: C.uid(),
      name: String(name).trim(),
      unit: unit === PER100 ? PER100 : ITEM,
      kcal: unit === PER100 && per100 ? per100.kcal : kcal,
      protein: unit === PER100 && per100 ? per100.protein : protein,
      proteinKnown: known,
      uses: 1,
      lastUsedAt: new Date().toISOString(),
    });
  }
}

/**
 * @param {object} o
 * @param {number} [o.grams] the portion, when it came from a per-100g item.
 *   Stored on the entry so the journal can show "פסטה · 300 גרם" and so an
 *   edit can recompute instead of guessing.
 */
function addFood({ name, kcal, protein, grams = null, unit = ITEM, per100 = null, proteinKnown }) {
  const key = C.today();          // the wave-A boundary, like every other write
  const id = C.uid();
  store.update(s => {
    if (!s.food[key]) s.food[key] = [];
    const entry = { id, name: String(name).trim(), kcal, protein, at: new Date().toISOString() };
    if (Number(grams) > 0) entry.grams = Math.round(Number(grams));
    s.food[key].push(entry);
    rememberFood(s, { name, kcal, protein, unit, per100, proteinKnown });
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

/**
 * The one add/edit sheet.
 *
 * @param {object|null} existing a logged entry being edited
 * @param {object|null} preset   a library item to start from (the picker path)
 */
async function foodSheet(existing = null, preset = null) {
  const startLib = preset || (existing ? libFind(store.get(), existing.name) : null);

  await sheet({
    title: existing ? 'עריכת מאכל' : (preset ? preset.name : 'הוספת אוכל'),
    build: (body, close) => {
      body.innerHTML = `
        ${fieldHtml({ label: 'שם', id: 'f-name', value: existing?.name || preset?.name || '', placeholder: 'בורקס תפו״א', attrs: 'autocomplete="off" enterkeyhint="next"' })}
        <div class="suggest" id="f-suggest" hidden></div>

        <div class="field">
          <span class="field__label">איך המאכל הזה נמדד</span>
          <div class="seg" id="f-unit">
            <button class="seg__opt" type="button" data-v="${ITEM}">לפי מנה</button>
            <button class="seg__opt" type="button" data-v="${PER100}">לפי משקל</button>
          </div>
        </div>

        <div id="f-gramsbox" hidden>
          <div class="grid2">
            ${fieldHtml({ label: 'כמה גרם אכלת', id: 'f-grams', value: existing?.grams ?? '', placeholder: '300', attrs: INT_ATTRS })}
            <div class="field">
              <span class="field__label">ל-100 גרם</span>
              <div class="grid2" style="gap:6px">
                <input class="input" id="f-k100" placeholder="150" ${INT_ATTRS}>
                <input class="input" id="f-p100" placeholder="5" ${NUM_ATTRS}>
              </div>
            </div>
          </div>
          <p class="xs faint" id="f-calc" style="margin-block-start:2px"></p>
        </div>

        <div class="grid2">
          ${fieldHtml({ label: 'קלוריות', id: 'f-kcal', value: existing?.kcal ?? '', placeholder: '300', attrs: INT_ATTRS })}
          ${fieldHtml({ label: 'חלבון (גרם)', id: 'f-prot', value: existing?.protein ?? '', placeholder: '6', attrs: NUM_ATTRS })}
        </div>
        <p class="xs faint" id="f-override" hidden>נדרס ידנית — הערך שהקלדת גובר על החישוב</p>`;

      const nameEl = qs('#f-name', body);
      const kcalEl = qs('#f-kcal', body);
      const protEl = qs('#f-prot', body);
      const gramsEl = qs('#f-grams', body);
      const k100El = qs('#f-k100', body);
      const p100El = qs('#f-p100', body);
      const gramsBox = qs('#f-gramsbox', body);
      const calcNote = qs('#f-calc', body);
      const overrideNote = qs('#f-override', body);
      const sug = qs('#f-suggest', body);

      let unit = startLib?.unit === PER100 ? PER100 : ITEM;
      // Manual override is per-field and sticky: the moment Noam types into
      // kcal or protein himself, the grams math stops fighting him there.
      let overridden = { kcal: false, protein: false };

      if (startLib?.unit === PER100) {
        k100El.value = startLib.kcal ?? '';
        p100El.value = startLib.protein ?? '';
      }

      const paintUnit = () => {
        qsa('#f-unit .seg__opt', body).forEach(b => b.classList.toggle('is-on', b.dataset.v === unit));
        gramsBox.hidden = unit !== PER100;
      };

      /** grams × per-100g → kcal + protein, unless that field was overridden */
      const recompute = () => {
        if (unit !== PER100) { calcNote.textContent = ''; return; }
        const g = num(gramsEl.value);
        const per100 = { kcal: num(k100El.value) || 0, protein: num(p100El.value) || 0 };
        if (!g || g <= 0 || (!per100.kcal && !per100.protein)) { calcNote.textContent = ''; return; }
        const out = C.scalePer100g(per100, g);
        if (!overridden.kcal) kcalEl.value = out.kcal;
        if (!overridden.protein) protEl.value = out.protein;
        calcNote.innerHTML = `<span dir="ltr">${C.fmtInt(g)}</span> גרם ×
          <span dir="ltr">${C.fmtInt(per100.kcal)}</span> קק״ל /
          <span dir="ltr">${C.fmtInt(per100.protein)}</span>ג׳ ל-100 גרם =
          <b style="color:${FOOD}" dir="ltr">${C.fmtInt(out.kcal)}</b> קק״ל ·
          <b style="color:${PROTEIN}" dir="ltr">${out.protein}</b>ג׳ חלבון`;
        overrideNote.hidden = !(overridden.kcal || overridden.protein);
      };

      qsa('#f-unit .seg__opt', body).forEach(b => b.addEventListener('click', () => {
        unit = b.dataset.v;
        overridden = { kcal: false, protein: false };
        overrideNote.hidden = true;
        paintUnit();
        recompute();
        if (unit === PER100) setTimeout(() => gramsEl.focus(), 60);
      }));
      for (const el of [gramsEl, k100El, p100El]) el.addEventListener('input', recompute);
      kcalEl.addEventListener('input', () => { overridden.kcal = true; overrideNote.hidden = false; });
      protEl.addEventListener('input', () => { overridden.protein = true; overrideNote.hidden = false; });
      paintUnit();
      recompute();

      const commit = ({ name, kcal, protein, grams = null, unit: u = ITEM, per100 = null, proteinKnown }) => {
        if (existing) {
          const key = C.today();
          store.update(s => {
            const row = (s.food[key] || []).find(e => e.id === existing.id);
            if (row) {
              Object.assign(row, { name: name.trim(), kcal, protein });
              if (Number(grams) > 0) row.grams = Math.round(Number(grams));
              else delete row.grams;
            }
            rememberFood(s, { name, kcal, protein, unit: u, per100, proteinKnown });
          });
          toast('עודכן');
        } else {
          addFood({ name, kcal, protein, grams, unit: u, per100, proteinKnown });
        }
        close();
      };

      /** One tap on a suggestion. A per-100g food cannot be added blind —
       *  it needs a portion — so it fills the form instead of committing. */
      const pick = f => {
        nameEl.value = f.name;
        if (f.unit === PER100) {
          unit = PER100;
          k100El.value = f.kcal;
          p100El.value = f.protein;
          overridden = { kcal: false, protein: false };
          paintUnit();
          sug.hidden = true;
          recompute();
          setTimeout(() => gramsEl.focus(), 60);
          return;
        }
        commit({ name: f.name, kcal: f.kcal, protein: f.protein, unit: ITEM,
                 proteinKnown: f.proteinKnown });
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
            <span class="suggest__name">${esc(f.name)}${f.unit === PER100 ? ' <span class="chip__unit">/100ג׳</span>' : ''}</span>
            <span class="suggest__vals"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל · <span dir="ltr">${C.fmtInt(f.protein)}</span>ג׳${proteinMissing(f) ? ' <span class="tag tag--warn">בלי חלבון</span>' : ''}</span>`;
          const fill = elm('button', 'btn btn--sm btn--quiet', '✎');
          fill.type = 'button';
          fill.title = 'מלא בטופס';
          fill.addEventListener('click', ev => {
            ev.stopPropagation();
            nameEl.value = f.name;
            if (f.unit === PER100) { unit = PER100; k100El.value = f.kcal; p100El.value = f.protein; paintUnit(); recompute(); }
            else { unit = ITEM; kcalEl.value = f.kcal; protEl.value = f.protein; paintUnit(); }
            sug.hidden = true;
          });
          row.appendChild(fill);
          row.addEventListener('click', () => pick(f));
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
        const grams = unit === PER100 ? num(gramsEl.value) : null;
        const per100 = unit === PER100
          ? { kcal: Math.round(num(k100El.value) || 0), protein: C.round(num(p100El.value) || 0, 1) }
          : null;
        if (!name) { toast('צריך שם'); return; }
        if (unit === PER100 && (!grams || grams <= 0)) { toast('צריך כמה גרם'); return; }
        if (kcal <= 0) { toast('צריך קלוריות'); return; }
        commit({ name, kcal, protein, grams, unit, per100,
                 // typing a protein figure — even by hand — is Noam answering
                 // the question, so the food stops appearing in the catch-up list
                 proteinKnown: protEl.value.trim() !== '' });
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

  /* day boundary (A1) — the reason this wave exists: the 600 kcal Noam eats at
     01:30 must visibly belong to the day he is still finishing. */
  const note = dayNote(C.dayBoundary(), `יום ${C.dowHe(key)}`, C.fmtDM(key));
  if (note) host.appendChild(note);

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

  /* --- B4: the two-touch picker ---
     Chips, ordered by frequency then recency. A serving item is ONE tap (it
     is fully defined already); a per-100g item opens the sheet with the grams
     field focused, because a weight-based food without a weight is nothing.
     Typing filters live — the same list, the same order. */
  const allLib = libSearch(state, '');
  if (allLib.length) {
    const quick = elm('div', 'card');
    quick.innerHTML = `<div class="card__head"><span class="card__title">מהספרייה</span>
      <button class="btn btn--sm btn--quiet" data-lib>נהל</button></div>
      <input class="input" id="q-filter" placeholder="הקלד לסינון…" autocomplete="off" enterkeyhint="search">
      <div class="chips" id="q-chips"></div>`;
    const chipBox = qs('#q-chips', quick);
    const filterEl = qs('#q-filter', quick);

    const paintChips = () => {
      const hits = libSearch(state, filterEl.value).slice(0, 12);
      clear(chipBox);
      if (!hits.length) {
        chipBox.appendChild(elm('p', 'xs faint', 'אין התאמה בספרייה — הקש ＋ כדי להוסיף מאכל חדש'));
        return;
      }
      for (const f of hits) {
        const chip = elm('button', 'chip' + (f.unit === PER100 ? ' chip--weighed' : ''));
        chip.type = 'button';
        chip.innerHTML = `
          <span class="chip__name">${esc(f.name)}</span>
          <span class="chip__meta"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל${f.unit === PER100 ? ' <span class="chip__unit">/100ג׳</span>' : ''}</span>
          ${proteinMissing(f) ? '<span class="chip__flag" title="חסר חלבון">◦</span>' : ''}`;
        chip.addEventListener('click', () => {
          if (f.unit === PER100) foodSheet(null, f);
          else addFood({ name: f.name, kcal: f.kcal, protein: f.protein, unit: ITEM, proteinKnown: f.proteinKnown });
        });
        chipBox.appendChild(chip);
      }
    };
    filterEl.addEventListener('input', paintChips);
    paintChips();
    qs('[data-lib]', quick).addEventListener('click', () => ctx.navigate('#/food/library'));
    host.appendChild(quick);

    /* B2: the catch-up nudge. Noam is about to spend an evening filling in
       protein figures — this is the door to that job, and it disappears the
       moment the job is done. */
    const missing = state.foodLibrary.filter(proteinMissing).length;
    if (missing > 0) {
      const nudge = elm('button', 'btn btn--ghost btn--block btn--sm');
      nudge.type = 'button';
      nudge.style.marginBlockStart = '10px';
      nudge.innerHTML = `⚡ <span dir="ltr">${missing}</span> מאכלים בלי חלבון — השלם עכשיו`;
      nudge.addEventListener('click', () => ctx.navigate('#/food/protein'));
      quick.appendChild(nudge);
    }
  }

  /* today's log */
  const logCard = elm('div', 'card');
  logCard.innerHTML = `<div class="card__head"><span class="card__title">מה אכלת היום
      <span class="card__title--sub" dir="ltr">${C.fmtDM(key)}</span></span>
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
        extraMeta: entryMeta(e),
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
    // ONE solid bar per day — the day's total against the goal line.
    //
    // Reported 2026-08-09: "הוא מרכיב לי מוזר, אני לא מבין בכלל איך הוא עובד.
    // אני אמור לראות את השבוע האחרון מבחינת קלוריות."  The bars used to be
    // sliced into one segment per logged meal, so a day with six entries came
    // out as six stacked bands of the same colour. That encodes information
    // nobody asked for (how many times he opened the app) in the visual channel
    // reserved for the only question the chart exists to answer: how much did
    // I eat that day, versus target. Slices out; the sum stays.
    card.appendChild(chartSlot(w => barChart({
      bars: days.map(d => ({
        label: C.dowHe(d),
        total: (state.food[d] || []).reduce((s, e) => s + (e.kcal || 0), 0),
        color: FOOD,
      })),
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

function renderLibrary(host, route, ctx) {
  const state = store.get();
  const filter = route.parts[1] || 'all';
  const counts = {
    all: state.foodLibrary.length,
    noprotein: state.foodLibrary.filter(proteinMissing).length,
    once: state.foodLibrary.filter(x => (x.uses || 0) <= 1).length,
  };

  const card = elm('div', 'card');
  card.innerHTML = `
    <div class="card__head"><span class="card__title">ספריית המאכלים</span>
      <span class="card__title" dir="ltr">${state.foodLibrary.length}</span></div>
    <div class="seg" id="lib-seg" style="margin-block-end:12px"></div>
    <input class="input" id="lib-q" placeholder="חיפוש…" autocomplete="off">
    <div id="lib-list" style="margin-block-start:12px"></div>`;

  const seg = qs('#lib-seg', card);
  // "פעם אחת" is B3's quiet cleanup handle: everything Noam ate once and will
  // never eat again, in one list, deletable in seconds. Nothing is auto-purged
  // — the app never throws his data away on a guess.
  for (const [id, label] of [['all', 'הכול'], ['noprotein', 'בלי חלבון'], ['once', 'פעם אחת']]) {
    const b = elm('button', 'seg__opt' + (filter === id ? ' is-on' : ''),
      `${esc(label)} <span dir="ltr" class="seg__n">${counts[id]}</span>`);
    b.type = 'button';
    b.addEventListener('click', () => ctx.navigate(id === 'all' ? '#/food/library' : `#/food/library/${id}`));
    seg.appendChild(b);
  }

  const listBox = qs('#lib-list', card);
  const paint = () => {
    const q = qs('#lib-q', card).value;
    const hits = libSearch(state, q, { filter });
    clear(listBox);
    if (!hits.length) {
      listBox.appendChild(emptyState({
        icon: '📖',
        title: state.foodLibrary.length ? 'אין התאמה' : 'הספרייה ריקה',
        text: state.foodLibrary.length
          ? (filter === 'noprotein' ? 'כל המאכלים כוללים חלבון 🎉' : 'נסה מילה אחרת.')
          : 'כל מאכל שתוסיף בטאב אוכל נשמר כאן אוטומטית — בלי לשאול אותך כלום.',
      }));
      return;
    }
    const list = elm('div', 'list');
    for (const f of hits) {
      const row = elm('div', 'list__item');
      const once = (f.uses || 0) <= 1;
      row.innerHTML = `
        <div class="list__main">
          <div class="list__name">${esc(f.name)}
            ${f.unit === PER100 ? '<span class="chip__unit">/100ג׳</span>' : ''}
            ${once ? '<span class="tag tag--once">פעם אחת</span>' : ''}
            ${proteinMissing(f) ? '<span class="tag tag--warn">בלי חלבון</span>' : ''}</div>
          <div class="list__meta"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל · <span dir="ltr">${C.fmtInt(f.protein)}</span>ג׳ ${f.unit === PER100 ? 'ל-100 גרם' : 'למנה'} · <span dir="ltr">${f.uses || 0}</span> פעמים</div>
        </div>
        <button class="btn btn--sm btn--ghost" data-edit>ערוך</button>`;
      qs('[data-edit]', row).addEventListener('click', () => libEditSheet(f));
      list.appendChild(deletableRow(row, async () => {
        if (await confirmSheet({ title: 'למחוק מהספרייה?', text: f.name, ok: 'מחק', danger: true })) {
          // The library entry goes; the meals he actually ate stay. They are
          // history, not a reference list.
          store.update(s => { s.foodLibrary = s.foodLibrary.filter(x => x.id !== f.id); });
        }
      }, { label: `מחק את ${f.name} מהספרייה` }));
    }
    listBox.appendChild(list);
  };
  qs('#lib-q', card).addEventListener('input', paint);
  paint();
  host.appendChild(card);

  if (counts.noprotein > 0 && filter !== 'noprotein') {
    const go = elm('button', 'btn btn--ghost btn--block btn--sm',
      `⚡ השלמת חלבונים ל-<span dir="ltr">${counts.noprotein}</span> מאכלים`);
    go.type = 'button';
    go.style.marginBlockStart = '12px';
    go.addEventListener('click', () => ctx.navigate('#/food/protein'));
    host.appendChild(go);
  }

  return { title: 'ספריית מאכלים', back: '#/food' };
}

/* ==========================================================================
   B2 — the protein catch-up screen.

   Noam's whole plan rests on "I'll look it up ONCE per food and then never
   have to remember it". That only works if the protein figure is actually IN
   the library — and today a lot of his foods were logged before protein was
   something he tracked.

   So: one screen, every food that has never had a protein figure, each with an
   inline input. Type, next. No sheets, no navigation, no confirmation step —
   this is a data-entry sprint, and every tap it costs is a tap times fifty.
   "אין חלבון" answers the question with a zero, so a genuinely protein-free
   food (water, black coffee) stops being asked about forever.
   ========================================================================== */
function renderProteinCatchUp(host, ctx) {
  const state = store.get();
  const missing = libSearch(state, '', { filter: 'noprotein' });

  const card = elm('div', 'card');
  if (!missing.length) {
    card.appendChild(emptyState({
      icon: '✅', title: 'כל המאכלים בספרייה כוללים חלבון',
      text: 'אין מה להשלים. כל מאכל שתוסיף מכאן והלאה יישאל פעם אחת ואז ייזכר.',
      action: { label: 'חזרה לאוכל', fn: () => ctx.navigate('#/food') },
    }));
    host.appendChild(card);
    return { title: 'השלמת חלבונים', back: '#/food' };
  }

  card.innerHTML = `<div class="card__head">
      <span class="card__title">מאכלים בלי חלבון</span>
      <span class="card__title" dir="ltr">${missing.length}</span></div>
    <p class="xs faint" style="margin-block-end:12px;line-height:1.6">
      מלא כמה גרם חלבון בכל אחד — לפי מנה, או ל-100 גרם אם המאכל נמדד במשקל.
      נשמר מיד. אם באמת אין בו חלבון, הקש <b>אין</b> והוא לא יישאל שוב.</p>`;

  const list = elm('div', 'list');
  for (const f of missing) {
    const row = elm('div', 'list__item');
    row.innerHTML = `
      <div class="list__main">
        <div class="list__name">${esc(f.name)}</div>
        <div class="list__meta"><span dir="ltr">${C.fmtInt(f.kcal)}</span> קק״ל${f.unit === PER100 ? ' ל-100 גרם' : ' למנה'} · <span dir="ltr">${f.uses || 0}</span> פעמים</div>
      </div>
      <input class="input protein-fill" data-p placeholder="ג׳" ${NUM_ATTRS} style="width:74px;text-align:center">
      <button class="btn btn--sm btn--quiet" type="button" data-zero>אין</button>`;

    const inp = qs('[data-p]', row);
    const commit = (v, known = true) => {
      store.update(s => {
        const t = s.foodLibrary.find(x => x.id === f.id);
        if (t) { t.protein = C.round(v, 1); t.proteinKnown = known; }
      });
      haptic(12);
      ctx.repaint();
    };
    inp.addEventListener('change', () => {
      const v = num(inp.value);
      if (v == null || v < 0) return;
      commit(v);
    });
    // Enter moves on instead of dismissing the keyboard — fifty foods in a row
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') inp.blur(); });
    qs('[data-zero]', row).addEventListener('click', () => commit(0));
    list.appendChild(row);
  }
  card.appendChild(list);
  host.appendChild(card);

  return { title: 'השלמת חלבונים', back: '#/food' };
}

async function libEditSheet(item) {
  let unit = item.unit === PER100 ? PER100 : ITEM;
  await sheet({
    title: 'עריכת פריט',
    build: (body, close) => {
      body.innerHTML = `
        ${fieldHtml({ label: 'שם', id: 'l-n', value: item.name })}
        <div class="field">
          <span class="field__label">איך המאכל הזה נמדד</span>
          <div class="seg" id="l-unit">
            <button class="seg__opt" type="button" data-v="${ITEM}">לפי מנה</button>
            <button class="seg__opt" type="button" data-v="${PER100}">לפי משקל</button>
          </div>
        </div>
        <div class="grid2">
          ${fieldHtml({ label: 'קלוריות', id: 'l-k', value: item.kcal, attrs: INT_ATTRS })}
          ${fieldHtml({ label: 'חלבון (גרם)', id: 'l-p', value: item.proteinKnown ? item.protein : '', placeholder: '—', attrs: NUM_ATTRS })}
        </div>
        <p class="xs faint" id="l-basis"></p>`;

      const basis = qs('#l-basis', body);
      const paintUnit = () => {
        qsa('#l-unit .seg__opt', body).forEach(b => b.classList.toggle('is-on', b.dataset.v === unit));
        basis.textContent = unit === PER100
          ? 'הערכים למעלה הם ל-100 גרם. בהזנה תקליד כמה גרם אכלת והקלוריות והחלבון יחושבו לבד.'
          : 'הערכים למעלה הם למנה אחת שלמה.';
      };
      qsa('#l-unit .seg__opt', body).forEach(b => b.addEventListener('click', () => { unit = b.dataset.v; paintUnit(); }));
      paintUnit();

      const save = elm('button', 'btn btn--food btn--block', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const name = qs('#l-n', body).value.trim();
        const kcal = Math.round(num(qs('#l-k', body).value) || 0);
        const raw = qs('#l-p', body).value.trim();
        const protein = C.round(num(raw) || 0, 1);
        if (!name) { toast('צריך שם'); return; }
        store.update(s => {
          const t = s.foodLibrary.find(x => x.id === item.id);
          // An empty protein field is "still unknown" — it must NOT be silently
          // recorded as a confirmed zero, or the catch-up list would empty
          // itself with wrong data.
          if (t) Object.assign(t, { name, kcal, protein, unit, proteinKnown: raw !== '' });
        });
        close();
      });
      body.appendChild(save);
    },
  });
}

/** "300 גרם · 15ג׳ חלבון" — the portion is part of the record, so a past meal
 *  can be read (and re-entered) without guessing what "פסטה" meant that day. */
export function entryMeta(e) {
  const parts = [];
  if (Number(e.grams) > 0) parts.push(`<span dir="ltr">${C.fmtInt(e.grams)}</span> גרם`);
  parts.push(`<span dir="ltr">${C.fmtInt(e.protein)}</span>ג׳ חלבון`);
  return parts.join(' · ');
}

export { foodSheet, addFood };

export default {
  id: 'food',
  render(host, route, ctx) {
    if (route.parts[0] === 'library') return renderLibrary(host, route, ctx);
    if (route.parts[0] === 'protein') return renderProteinCatchUp(host, ctx);
    if (route.parts[0] === 'log') {
      return renderJournal(host, 'food', ctx, {
        onEdit: foodSheet,
        metaFor: entryMeta,
      });
    }
    return renderMain(host, ctx);
  },
};
