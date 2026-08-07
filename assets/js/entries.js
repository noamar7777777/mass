/* ==========================================================================
   entries.js — the ONE place that adds, removes and renders a dated log entry
   (water + food).

   Why this file exists (bug reported 2026-08-07): water and food rows could
   only be deleted by an invisible swipe, only on today, and the undo toast was
   the only visible escape hatch — it lived 5 seconds and then the entry was
   permanent. Noam demoed the app to his father, logged cups of water and a
   בורקס he never touched, and had no way to take them out.

   The contract now:
     • every entry, on ANY day, is deletable from a visible control;
     • one delete path — today's row, the journal row and the undo toast all
       call deleteEntry()/restoreEntry() here;
     • deleting is a *data* deletion, not a display trick. Every number in the
       app (score, streak, rings, charts, achievements, targets) is recomputed
       from state.water / state.food on each render — see score.js and calc.js —
       so a removed entry cannot leave a trail anywhere.
   ========================================================================== */

import * as store from './store.js';
import * as C from './calc.js';
import { esc, elm, toast, haptic, emptyState, deletableRow } from './ui.js';

const WATER = '#38BDF8';
const FOOD = '#FBBF24';

/**
 * Everything that differs between the two logs, in one table. Adding a third
 * kind of dated log later means adding a row here, not a third screen.
 */
const KIND = {
  water: {
    bucket: 'water',
    color: WATER,
    journalTitle: 'יומן המים',
    back: '#/water',
    name: e => e.label || 'מים',
    value: e => `<span dir="ltr">${C.fmtInt(e.ml)}</span> מ״ל`,
    dayTotal: list => `<span dir="ltr">${C.fmtInt(list.reduce((s, e) => s + (Number(e.ml) || 0), 0))}</span> מ״ל`,
    removedMsg: e => `נמחק — ${C.fmtInt(e.ml)} מ״ל`,
    empty: {
      icon: '💧',
      title: 'אין רישומי מים',
      text: 'כל הקשה על קיצור בטאב מים נרשמת כאן, ואפשר למחוק אותה בכל רגע.',
    },
  },
  food: {
    bucket: 'food',
    color: FOOD,
    journalTitle: 'יומן האוכל',
    back: '#/food',
    name: e => e.name || 'מאכל',
    value: e => `<span dir="ltr">${C.fmtInt(e.kcal)}</span> קק״ל`,
    dayTotal: list => `<span dir="ltr">${C.fmtInt(list.reduce((s, e) => s + (Number(e.kcal) || 0), 0))}</span> קק״ל`,
    removedMsg: e => `${e.name} נמחק`,
    empty: {
      icon: '🍽️',
      title: 'אין רישומי אוכל',
      text: 'כל מאכל שתוסיף בטאב אוכל נרשם כאן, ואפשר למחוק אותו בכל רגע.',
    },
  },
};

export function kindMeta(kind) { return KIND[kind]; }

/* ------------------------------- mutations -------------------------------- */

/**
 * A deleted food entry must also stop inflating the library's "used N times"
 * counter — that counter drives the order of the quick-add list, which is a
 * summary of behaviour that never happened.
 */
function adjustLibraryUses(draft, entry, delta) {
  const key = String(entry.name || '').trim().toLowerCase();
  if (!key) return;
  const hit = (draft.foodLibrary || []).find(x => String(x.name).trim().toLowerCase() === key);
  if (hit) hit.uses = Math.max(0, (hit.uses || 0) + delta);
}

/**
 * Remove one entry from one day.
 * @returns {{entry:object,index:number}|null} what was removed, for undo
 */
export function removeEntry(kind, date, id) {
  const k = KIND[kind];
  if (!k) throw new Error('unknown log kind: ' + kind);
  let removed = null;
  let index = -1;
  store.update(s => {
    const list = s[k.bucket][date] || [];
    index = list.findIndex(e => e.id === id);
    if (index < 0) return;
    removed = list[index];
    const next = list.slice(0, index).concat(list.slice(index + 1));
    if (next.length) s[k.bucket][date] = next;
    else delete s[k.bucket][date];      // an empty day must not count as "tracked"
    if (kind === 'food') adjustLibraryUses(s, removed, -1);
  });
  return removed ? { entry: removed, index } : null;
}

/** Put a removed entry back exactly where it was. Idempotent. */
export function restoreEntry(kind, date, entry, index = -1) {
  const k = KIND[kind];
  store.update(s => {
    const list = s[k.bucket][date] ? [...s[k.bucket][date]] : [];
    if (list.some(e => e.id === entry.id)) return;
    const at = index < 0 ? list.length : Math.min(index, list.length);
    list.splice(at, 0, entry);
    s[k.bucket][date] = list;
    if (kind === 'food') adjustLibraryUses(s, entry, +1);
  });
}

/** Delete + a real undo. The row stays deletable afterwards — the toast is a
 *  convenience, never the only way back. */
export function deleteEntry(kind, date, id) {
  const hit = removeEntry(kind, date, id);
  if (!hit) return null;
  haptic(16);
  toast(KIND[kind].removedMsg(hit.entry), {
    action: { label: 'בטל', fn: () => restoreEntry(kind, date, hit.entry, hit.index) },
  });
  return hit;
}

/* -------------------------------- reading --------------------------------- */

/** Dates that actually carry entries, newest first. */
export function loggedDates(state, kind) {
  const bucket = state[KIND[kind].bucket] || {};
  return Object.keys(bucket).filter(d => (bucket[d] || []).length).sort().reverse();
}

export function entriesOn(state, kind, date) {
  return (state[KIND[kind].bucket] || {})[date] || [];
}

export function totalEntries(state, kind) {
  return loggedDates(state, kind).reduce((n, d) => n + entriesOn(state, kind, d).length, 0);
}

/* -------------------------------- rendering -------------------------------- */

function hourOf(entry) {
  if (!entry.at) return '';
  const d = new Date(entry.at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}

/**
 * One log row with a VISIBLE delete button (plus swipe).
 * @param {object} [o.extraMeta] appended after the time, e.g. protein grams
 * @param {(entry:object)=>void} [o.onEdit] makes the row itself tappable
 */
export function entryRow(kind, date, entry, { onEdit = null, extraMeta = '' } = {}) {
  const k = KIND[kind];
  const row = elm('div', 'list__item');
  const time = hourOf(entry);
  const meta = [time ? `<span dir="ltr">${esc(time)}</span>` : '', extraMeta].filter(Boolean).join(' · ');
  row.innerHTML = `
    <div class="list__main">
      <div class="list__name">${esc(k.name(entry))}</div>
      <div class="list__meta">${meta || '&nbsp;'}</div>
    </div>
    <div class="list__value" style="color:${k.color}">${k.value(entry)}</div>`;
  if (onEdit) {
    row.style.cursor = 'pointer';
    row.addEventListener('click', ev => {
      if (ev.target.closest('button')) return;
      onEdit(entry);
    });
  }
  return deletableRow(row, () => deleteEntry(kind, date, entry.id), {
    label: `מחק ${k.name(entry)}`,
  });
}

function dayLabel(date) {
  const today = C.today();
  if (date === today) return 'היום';
  if (date === C.addDays(today, -1)) return 'אתמול';
  return `יום ${C.dowHe(date)} · ${C.fmtDMY(date)}`;
}

/**
 * The journal screen: every day that has entries, newest first, each row
 * deletable. This is the answer to "I logged it days ago and it is stuck".
 */
export function renderJournal(host, kind, ctx, { onEdit = null, metaFor = null } = {}) {
  const k = KIND[kind];
  const state = store.get();
  const dates = loggedDates(state, kind);

  if (!dates.length) {
    const card = elm('div', 'card');
    card.appendChild(emptyState(k.empty));
    host.appendChild(card);
    return { title: k.journalTitle, back: k.back };
  }

  const card = elm('div', 'card');
  for (const date of dates) {
    const list = entriesOn(state, kind, date);
    const group = elm('div', 'daygroup' + (date === C.today() ? ' is-today' : ''));
    const head = elm('div', 'daygroup__head');
    head.innerHTML = `
      <span class="daygroup__date">${esc(dayLabel(date))}</span>
      <span class="daygroup__total" style="color:${k.color}">${k.dayTotal(list)}</span>`;
    group.appendChild(head);

    const rows = elm('div', 'list');
    // newest entry of the day on top, like the tab screens
    for (const e of [...list].reverse()) {
      rows.appendChild(entryRow(kind, date, e, {
        onEdit: date === C.today() && onEdit ? onEdit : null,   // editing is a today-only flow
        extraMeta: metaFor ? metaFor(e) : '',
      }));
    }
    group.appendChild(rows);
    card.appendChild(group);
  }
  host.appendChild(card);

  const note = elm('p', 'xs faint center');
  note.style.marginBlockStart = '14px';
  note.innerHTML = `<span dir="ltr">${totalEntries(state, kind)}</span> רישומים ב-<span dir="ltr">${dates.length}</span> ימים · מחיקה מעדכנת מיד את הניקוד והגרפים`;
  host.appendChild(note);

  return { title: k.journalTitle, back: k.back };
}
