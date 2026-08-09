/* ==========================================================================
   tabs/workout.js — 🏋️ templates · live session · history · progress

   The live-session screen is SELF-MANAGED (screen.dataset.self = '1'):
   it writes to the store but never gets repainted from the outside, so an
   input Noam is typing into can never be blown away mid-set.
   ========================================================================== */

import * as store from '../store.js';
import * as C from '../calc.js';
import * as score from '../score.js';
import { lineChart } from '../chart.js';
import {
  esc, elm, qs, qsa, clear, toast, sheet, confirmSheet, emptyState,
  chartSlot, num, fieldHtml, NUM_ATTRS, INT_ATTRS, haptic, beep, primeAudio,
  requestWake, releaseWake, audioSessionType,
} from '../ui.js';

const WK = '#FB7185';
const CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const NOTE_SVG = '<svg viewBox="0 0 24 24"><path d="M5 5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5v9.6L14.1 20H6.5A1.5 1.5 0 0 1 5 18.5zM8.5 9h7M8.5 12.5h4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Cap so a "small bubble" can never become a second end-of-workout notes box. */
const EX_NOTE_MAX = 140;

/* ============================== rest timer =============================== */

/* ==========================================================================
   The rest timer is DEADLINE-based, never count-based.

   Bug reported 2026-08-09: "after I turned the screen off the beep stopped for
   the whole workout." iOS freezes a backgrounded PWA — setInterval stops, the
   AudioContext suspends. A timer that counts down by ticking would come back
   showing the time it was frozen at.

   So: we store `end` (an absolute instant) and DERIVE the display from
   Date.now() on every paint. A frozen thread cannot corrupt it — it only
   delays the paint. And the moment the app comes back to the foreground we
   repaint immediately and, if the deadline already passed while we were away,
   we say so at once with how long ago it was, instead of pretending.
   ========================================================================== */

const timerLayer = () => document.getElementById('layer-timer');
let timer = null;

function stopRest() {
  if (!timer) return;
  clearInterval(timer.tick);
  document.removeEventListener('visibilitychange', timer.onVisible);
  timer.node.remove();
  timer = null;
  document.body.classList.remove('has-timer');
}

function startRest(seconds) {
  stopRest();
  primeAudio();
  const node = elm('div', 'timer');
  node.innerHTML = `
    <div class="timer__count" id="t-count">0:00</div>
    <div class="grow"><div class="timer__label">מנוחה</div></div>
    <button class="btn btn--sm btn--ghost" type="button" data-m>−15</button>
    <button class="btn btn--sm btn--ghost" type="button" data-p>+15</button>
    <button class="btn btn--sm btn--quiet" type="button" data-x>דלג</button>`;
  timerLayer().appendChild(node);
  // the timer floats over the page — give the scroll container room so it can
  // never sit on top of "סיים אימון" or the last set of an exercise
  document.body.classList.add('has-timer');

  const state = { end: Date.now() + seconds * 1000, node, fired: false, tick: null };
  timer = state;

  const count = qs('#t-count', node);
  const label = qs('.timer__label', node);
  const paint = () => {
    const ms = state.end - Date.now();
    const s = Math.max(0, Math.ceil(ms / 1000));
    count.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (ms <= 0 && !state.fired) {
      state.fired = true;
      node.classList.add('is-done');
      // If the thread was frozen we may be arriving LATE. Say by how much —
      // a silent "0:00" would leave Noam guessing whether it just ended.
      const lateS = Math.round(-ms / 1000);
      label.textContent = lateS >= 5 ? `המנוחה נגמרה לפני ${lateS} שנ׳` : 'סיימת מנוחה';
      haptic([80, 60, 80]);
      beep();
      state.doneAt = setTimeout(() => { if (timer === state) stopRest(); }, 6000);
    }
  };
  // Coming back to the foreground: repaint NOW, do not wait for the next tick,
  // and re-prime the audio context that iOS suspended while we were away.
  state.onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    primeAudio(false);   // returning to the foreground is not a user gesture
    paint();
  };
  document.addEventListener('visibilitychange', state.onVisible);

  paint();
  state.tick = setInterval(() => {
    if (!node.isConnected) { clearInterval(state.tick); return; }
    paint();
  }, 250);

  qs('[data-m]', node).addEventListener('click', () => { state.end -= 15000; state.fired = false; node.classList.remove('is-done'); paint(); });
  qs('[data-p]', node).addEventListener('click', () => { state.end += 15000; state.fired = false; node.classList.remove('is-done'); qs('.timer__label', node).textContent = 'מנוחה'; paint(); });
  qs('[data-x]', node).addEventListener('click', stopRest);
}

/* ========================= per-exercise note (C1) =========================
   "A small bubble that opens if I press the button on each exercise — 'nobody
    spotted me this time so the weight is low', 'the rack was taken, I used
    another one'."

   Deliberately small. Noam drew the line himself: this is NOT a second
   end-of-workout notes section (he likes that one — it is untouched). One
   line of context, attached to THIS exercise in THIS session, so that next
   week's "last time: 60×8" can be read with the reason attached.

   Stored on session.exercises[i].note — the SESSION, never the template. A
   template is a plan; "the rack was taken" is a fact about one evening.
   ========================================================================== */

/** @returns {Promise<void>} */
async function exerciseNoteSheet(sessionId, exIdx, onSaved) {
  const s = store.get().sessions.find(x => x.id === sessionId);
  const ex = s?.exercises?.[exIdx];
  if (!ex) return;

  await sheet({
    title: ex.name,
    text: 'הערה קצרה לתרגיל הזה, באימון הזה. נשמרת בהיסטוריה.',
    build: (body, close) => {
      const ta = elm('textarea', 'input exnote__input');
      ta.rows = 2;
      ta.maxLength = EX_NOTE_MAX;
      ta.placeholder = 'לא הייתה שמירה · המתקן היה תפוס · כאב בכתף…';
      ta.value = ex.note || '';
      body.appendChild(ta);

      const counter = elm('p', 'xs faint');
      counter.style.textAlign = 'end';
      const paintCount = () => { counter.textContent = `${ta.value.length}/${EX_NOTE_MAX}`; };
      ta.addEventListener('input', paintCount);
      paintCount();
      body.appendChild(counter);

      const row = elm('div', 'row');
      row.style.gap = '8px';
      if (ex.note) {
        const del = elm('button', 'btn btn--ghost grow', 'מחק הערה');
        del.type = 'button';
        del.addEventListener('click', () => {
          store.update(st => {
            const t = st.sessions.find(x => x.id === sessionId)?.exercises?.[exIdx];
            if (t) t.note = '';
          });
          close();
          onSaved?.();
          toast('ההערה נמחקה');
        });
        row.appendChild(del);
      }
      const save = elm('button', 'btn btn--workout grow', 'שמור');
      save.type = 'button';
      save.addEventListener('click', () => {
        const v = ta.value.trim().slice(0, EX_NOTE_MAX);
        store.update(st => {
          const t = st.sessions.find(x => x.id === sessionId)?.exercises?.[exIdx];
          if (t) t.note = v;
        });
        haptic(12);
        close();
        onSaved?.();
      });
      row.appendChild(save);
      body.appendChild(row);
    },
  });
}

/** Last session's note for this exercise, shown next to last session's weights. */
function prevNoteHtml(prev) {
  return prev && prev.note
    ? `<div class="exnote exnote--prev">📌 ${esc(prev.note)}</div>`
    : '';
}

/* ============================== templates ================================ */

function draftSession(state) {
  return (state.sessions || []).find(s => !s.endedAt) || null;
}

function startSession(template) {
  const state = store.get();
  const id = C.uid();
  const exercises = (template.exercises || []).map(te => {
    const prev = C.lastSetsFor(state, te.name);
    const count = Math.max(1, Math.round(Number(te.targetSets) || 3));
    const sets = [];
    for (let i = 0; i < count; i++) {
      const p = prev ? (prev.sets[i] || prev.sets[prev.sets.length - 1]) : null;
      sets.push({ kg: p ? p.kg : null, reps: p ? p.reps : null, done: false, prefill: Boolean(p) });
    }
    return { exerciseId: te.id, name: te.name, targetReps: te.targetReps || '', sets };
  });
  store.update(s => {
    s.sessions.push({
      id, templateId: template.id, templateName: template.name,
      date: C.today(), startedAt: new Date().toISOString(), endedAt: null,
      notes: '', exercises,
    });
  });
  return id;
}

function renderTemplates(host, ctx) {
  const state = store.get();
  const draft = draftSession(state);

  if (draft) {
    const card = elm('div', 'card');
    card.style.borderColor = WK;
    card.innerHTML = `<div class="card__head"><span class="card__title" style="color:${WK}">אימון פתוח</span>
      <span class="card__title" dir="ltr">${C.fmtDM(draft.date)}</span></div>
      <div class="list__name" style="font-size:17px;margin-block-end:12px">${esc(draft.templateName)}</div>`;
    const go = elm('button', 'btn btn--workout btn--block', 'המשך אימון');
    go.type = 'button';
    go.addEventListener('click', () => ctx.navigate(`#/workout/session/${draft.id}`));
    card.appendChild(go);
    host.appendChild(card);
  }

  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">התבניות שלך</span></div>`;
  if (!state.templates.length) {
    card.appendChild(emptyState({
      icon: '🏋️', title: 'עוד אין תבניות',
      text: 'תבנית = יום אימון קבוע. בנה אחת (למשל "חזה · כתפיים · יד אחורית") ומשם כל אימון מתחיל בהקשה אחת — עם המשקלים מהפעם הקודמת כבר בפנים.',
      action: { label: '＋ תבנית ראשונה', fn: () => ctx.navigate('#/workout/template/new') },
    }));
  } else {
    const list = elm('div', 'stack');
    for (const t of state.templates) {
      const last = C.completedSessions(state).find(s => s.templateId === t.id);
      const btn = elm('button', 'template-card');
      btn.type = 'button';
      btn.innerHTML = `
        <span class="template-card__bar"></span>
        <span class="grow">
          <span class="list__name" style="display:block;font-size:16px">${esc(t.name)}</span>
          <span class="list__meta">${t.exercises.length} תרגילים${last ? ` · אחרון ${C.fmtDM(last.date)}` : ' · עוד לא בוצע'}</span>
        </span>
        <span class="tag">התחל</span>`;
      btn.addEventListener('click', async () => {
        if (draft) {
          const ok = await confirmSheet({
            title: 'יש אימון פתוח', text: `"${draft.templateName}" עדיין פתוח. להתחיל חדש בכל זאת? האימון הפתוח יימחק.`,
            ok: 'התחל חדש', danger: true,
          });
          if (!ok) return;
          store.update(s => { s.sessions = s.sessions.filter(x => x.id !== draft.id); });
        }
        const id = startSession(t);
        ctx.navigate(`#/workout/session/${id}`);
      });
      const edit = elm('button', 'iconbtn');
      edit.type = 'button';
      edit.setAttribute('aria-label', 'ערוך תבנית');
      edit.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
      edit.addEventListener('click', e => { e.stopPropagation(); ctx.navigate(`#/workout/template/${t.id}`); });
      const row = elm('div', 'row');
      row.style.gap = '4px';
      btn.style.flex = '1';
      row.appendChild(btn);
      row.appendChild(edit);
      list.appendChild(row);
    }
    card.appendChild(list);
    const add = elm('button', 'btn btn--ghost btn--block', '＋ תבנית חדשה');
    add.type = 'button';
    add.style.marginBlockStart = '14px';
    add.addEventListener('click', () => ctx.navigate('#/workout/template/new'));
    card.appendChild(add);
  }
  host.appendChild(card);

  /* recent sessions */
  const done = C.completedSessions(state).slice(0, 5);
  if (done.length) {
    const rc = elm('div', 'card');
    rc.innerHTML = `<div class="card__head"><span class="card__title">אימונים אחרונים</span>
      <button class="btn btn--sm btn--quiet" data-all>הכול</button></div>`;
    const list = elm('div', 'list');
    for (const s of done) list.appendChild(sessionRow(s, ctx));
    rc.appendChild(list);
    qs('[data-all]', rc).addEventListener('click', () => ctx.navigate('#/workout/history'));
    host.appendChild(rc);
  }

  /* weekly heat */
  if (C.completedSessions(state).length) {
    host.appendChild(weeklyCard(state));
    const prog = elm('button', 'btn btn--ghost btn--block', '📈 התקדמות לפי תרגיל');
    prog.type = 'button';
    prog.addEventListener('click', () => ctx.navigate('#/workout/progress'));
    host.appendChild(prog);
  }

  return {
    title: 'אימונים',
    sub: state.templates.length ? `${state.templates.length} תבניות · ${C.completedSessions(state).length} אימונים` : null,
  };
}

function sessionRow(s, ctx) {
  const row = elm('div', 'list__item');
  const mins = s.endedAt ? Math.max(1, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 60000)) : 0;
  row.innerHTML = `
    <div class="list__main">
      <div class="list__name">${esc(s.templateName)}</div>
      <div class="list__meta"><span dir="ltr">${C.fmtDMY(s.date)}</span> · ${C.sessionSetCount(s)} סטים · ${mins} דק׳</div>
    </div>
    <div class="list__value" style="color:${WK}"><span dir="ltr">${C.fmtInt(C.sessionVolume(s))}</span> <span style="font-size:11px;color:var(--muted)">ק״ג</span></div>`;
  row.style.cursor = 'pointer';
  row.addEventListener('click', () => sessionDetail(s));
  return row;
}

async function sessionDetail(s) {
  await sheet({
    title: s.templateName,
    text: `${C.fmtDMY(s.date)}`,
    build: body => {
      for (const ex of s.exercises || []) {
        const done = (ex.sets || []).filter(x => x.done);
        if (!done.length) continue;
        const box = elm('div');
        box.innerHTML = `<div class="list__name" style="margin-block-end:3px">${esc(ex.name)}</div>
          <div class="list__meta" dir="ltr">${done.map(x => `${C.fmtKg(x.kg)}×${x.reps}`).join(' · ')}</div>
          ${ex.note ? `<div class="exnote exnote--prev">📌 ${esc(ex.note)}</div>` : ''}`;
        body.appendChild(box);
      }
      if (s.notes) {
        const n = elm('p', 'small muted');
        n.textContent = s.notes;
        body.appendChild(n);
      }
      const stats = elm('div', 'grid3');
      stats.innerHTML = `
        <div class="kpi"><div class="kpi__label">נפח</div><div class="kpi__value" dir="ltr" style="font-size:20px">${C.fmtInt(C.sessionVolume(s))}</div></div>
        <div class="kpi"><div class="kpi__label">סטים</div><div class="kpi__value" dir="ltr" style="font-size:20px">${C.sessionSetCount(s)}</div></div>
        <div class="kpi"><div class="kpi__label">דקות</div><div class="kpi__value" dir="ltr" style="font-size:20px">${s.endedAt ? Math.max(1, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 60000)) : '—'}</div></div>`;
      body.appendChild(stats);
    },
    actions: [{ label: 'סגור', cls: 'btn--ghost', value: null }],
  });
}

/* =========================== template builder ============================ */

function renderBuilder(host, route, ctx) {
  const state = store.get();
  const isNew = route.parts[1] === 'new';
  const existing = isNew ? null : state.templates.find(t => t.id === route.parts[1]);
  if (!isNew && !existing) {
    host.appendChild(emptyState({ icon: '⚠️', title: 'התבנית לא נמצאה', text: 'ייתכן שנמחקה.' }));
    return { title: 'תבנית', back: '#/workout' };
  }

  const draft = {
    name: existing?.name || '',
    exercises: (existing?.exercises || []).map(e => ({ ...e })),
  };

  host.dataset.self = '1'; // local draft — never repaint from the store
  document.getElementById('screen').dataset.self = '1';

  const card = elm('div', 'card');
  card.innerHTML = `
    ${fieldHtml({ label: 'שם התבנית', id: 'tp-name', value: draft.name, placeholder: 'חזה · כתפיים · יד אחורית' })}
    <div class="section-title" style="margin-block-start:18px">תרגילים</div>
    <div id="tp-list" class="stack"></div>`;
  host.appendChild(card);

  const listBox = qs('#tp-list', card);
  qs('#tp-name', card).addEventListener('input', e => { draft.name = e.target.value; });

  const known = C.allExerciseNames(state);

  const paintList = () => {
    clear(listBox);
    if (!draft.exercises.length) {
      listBox.appendChild(emptyState({
        icon: '＋', title: 'אין עדיין תרגילים',
        text: 'הוסף תרגיל אחד אחרי השני — שם, מספר סטים וטווח חזרות.',
      }));
      return;
    }
    draft.exercises.forEach((ex, i) => {
      const row = elm('div', 'exercise');
      row.innerHTML = `
        <div class="row" style="gap:6px;align-items:flex-start">
          <div class="drag-handle" data-up title="למעלה">▲</div>
          <div class="grow">
            <input class="input" data-name value="${esc(ex.name)}" placeholder="שם התרגיל" list="ex-known" autocomplete="off">
            <div class="grid2" style="margin-block-start:8px">
              <input class="input" data-sets value="${esc(ex.targetSets ?? '')}" placeholder="סטים" ${INT_ATTRS}>
              <input class="input" data-reps value="${esc(ex.targetReps ?? '')}" placeholder="חזרות (8-10)" autocomplete="off">
            </div>
          </div>
          <div class="drag-handle" data-down title="למטה">▼</div>
        </div>`;
      const del = elm('button', 'btn btn--sm btn--danger', 'הסר');
      del.type = 'button';
      del.style.marginBlockStart = '8px';
      del.addEventListener('click', () => { draft.exercises.splice(i, 1); paintList(); });
      row.appendChild(del);

      qs('[data-name]', row).addEventListener('input', e => { ex.name = e.target.value; });
      qs('[data-sets]', row).addEventListener('input', e => { ex.targetSets = num(e.target.value); });
      qs('[data-reps]', row).addEventListener('input', e => { ex.targetReps = e.target.value; });
      qs('[data-up]', row).addEventListener('click', () => {
        if (i === 0) return;
        [draft.exercises[i - 1], draft.exercises[i]] = [draft.exercises[i], draft.exercises[i - 1]];
        paintList();
      });
      qs('[data-down]', row).addEventListener('click', () => {
        if (i === draft.exercises.length - 1) return;
        [draft.exercises[i + 1], draft.exercises[i]] = [draft.exercises[i], draft.exercises[i + 1]];
        paintList();
      });
      listBox.appendChild(row);
    });
  };
  paintList();

  const dl = elm('datalist');
  dl.id = 'ex-known';
  for (const n of known) { const o = elm('option'); o.value = n; dl.appendChild(o); }
  host.appendChild(dl);

  const add = elm('button', 'btn btn--ghost btn--block', '＋ הוסף תרגיל');
  add.type = 'button';
  add.style.marginBlockStart = '12px';
  add.addEventListener('click', () => {
    draft.exercises.push({ id: C.uid(), name: '', targetSets: 3, targetReps: '8-10' });
    paintList();
    setTimeout(() => qsa('[data-name]', listBox).pop()?.focus(), 40);
  });
  card.appendChild(add);

  const save = elm('button', 'btn btn--workout btn--block', 'שמור תבנית');
  save.type = 'button';
  save.style.marginBlockStart = '16px';
  save.addEventListener('click', () => {
    const name = draft.name.trim();
    const exercises = draft.exercises
      .filter(e => e.name && e.name.trim())
      .map(e => ({ id: e.id || C.uid(), name: e.name.trim(), targetSets: Math.max(1, Math.round(e.targetSets || 3)), targetReps: String(e.targetReps || '').trim() }));
    if (!name) { toast('צריך שם לתבנית'); return; }
    if (!exercises.length) { toast('צריך לפחות תרגיל אחד'); return; }
    store.update(s => {
      if (existing) {
        const t = s.templates.find(x => x.id === existing.id);
        if (t) { t.name = name; t.exercises = exercises; }
      } else {
        s.templates.push({ id: C.uid(), name, exercises });
      }
    });
    document.getElementById('screen').dataset.self = '0';
    ctx.navigate('#/workout');
  });
  host.appendChild(save);

  if (existing) {
    const dup = elm('button', 'btn btn--ghost btn--block btn--sm', 'שכפל תבנית');
    dup.type = 'button';
    dup.style.marginBlockStart = '10px';
    dup.addEventListener('click', () => {
      store.update(s => {
        s.templates.push({
          id: C.uid(), name: `${existing.name} (עותק)`,
          exercises: existing.exercises.map(e => ({ ...e, id: C.uid() })),
        });
      });
      document.getElementById('screen').dataset.self = '0';
      ctx.navigate('#/workout');
    });
    host.appendChild(dup);

    const del = elm('button', 'btn btn--danger btn--block btn--sm', 'מחק תבנית');
    del.type = 'button';
    del.style.marginBlockStart = '10px';
    del.addEventListener('click', async () => {
      if (!await confirmSheet({ title: 'למחוק את התבנית?', text: existing.name, ok: 'מחק', danger: true })) return;
      store.update(s => { s.templates = s.templates.filter(x => x.id !== existing.id); });
      document.getElementById('screen').dataset.self = '0';
      ctx.navigate('#/workout');
    });
    host.appendChild(del);
  }

  return { title: existing ? 'עריכת תבנית' : 'תבנית חדשה', back: '#/workout' };
}

/* ============================ live session =============================== */

function renderSession(host, route, ctx) {
  const sessionId = route.parts[1];
  const state = store.get();
  const session = (state.sessions || []).find(s => s.id === sessionId);
  if (!session) {
    host.appendChild(emptyState({ icon: '⚠️', title: 'האימון לא נמצא', text: 'ייתכן שנמחק.' }));
    return { title: 'אימון', back: '#/workout' };
  }
  document.getElementById('screen').dataset.self = '1';

  const readSession = () => store.get().sessions.find(s => s.id === sessionId);
  const restSeconds = state.profile.restSeconds || 90;

  /* --- C2: the real fix — keep the screen awake for the whole workout ---
     If the screen never sleeps, iOS never freezes our timers and never
     suspends the AudioContext, so the beep simply keeps working. Everything
     else in C2 is a safety net under this. Released on finish/cancel and
     whenever this screen is torn down. */
  requestWake();
  audioSessionType('transient');   // ask iOS to let the beep past the mute switch

  /* --- header --- */
  const head = elm('div', 'card');
  head.innerHTML = `
    <div class="row row--between">
      <div>
        <div class="card__title">${esc(session.templateName)}</div>
        <div class="gauge__value" id="s-elapsed" dir="ltr" style="font-size:32px;margin-block-start:2px">0:00</div>
      </div>
      <div style="text-align:end">
        <div class="card__title">נפח</div>
        <div class="gauge__value" id="s-vol" dir="ltr" style="font-size:26px;color:${WK}">0</div>
        <div class="xs faint">ק״ג · <span id="s-sets">0</span> סטים</div>
      </div>
    </div>`;
  host.appendChild(head);

  const elapsedEl = qs('#s-elapsed', head);
  const volEl = qs('#s-vol', head);
  const setsEl = qs('#s-sets', head);
  const refreshStats = () => {
    const s = readSession();
    if (!s) return;
    volEl.textContent = C.fmtInt(C.sessionVolume(s));
    setsEl.textContent = String(C.sessionSetCount(s));
  };
  // Derived from startedAt on every paint — never accumulated. A frozen thread
  // costs us a repaint, never the truth.
  const paintElapsed = () => {
    const ms = Date.now() - new Date(session.startedAt).getTime();
    const m = Math.floor(ms / 60000), sec = Math.floor(ms / 1000) % 60;
    elapsedEl.textContent = `${m}:${String(sec).padStart(2, '0')}`;
  };
  const tick = setInterval(() => {
    // Navigating away (tab bar, back) throws this screen away without telling
    // us. Detecting it here is what guarantees the wake lock is always given
    // back — a phone left permanently awake would be a worse bug than the one
    // we are fixing.
    if (!elapsedEl.isConnected) { endLiveSession(); return; }
    paintElapsed();
  }, 1000);
  paintElapsed();

  /* Leaving the screen (tab, back, cancel) must not leave the phone awake or
     the audio session hijacked. The wake lock is a resource, not a setting. */
  const onSessionVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (!elapsedEl.isConnected) {           // screen is gone — clean up and unhook
      document.removeEventListener('visibilitychange', onSessionVisible);
      releaseWake();
      audioSessionType('auto');
      return;
    }
    requestWake();       // iOS releases the lock on hide; take it back
    paintElapsed();
  };
  document.addEventListener('visibilitychange', onSessionVisible);

  const endLiveSession = () => {
    document.removeEventListener('visibilitychange', onSessionVisible);
    clearInterval(tick);
    stopRest();
    releaseWake();
    audioSessionType('auto');
  };

  refreshStats();

  /* --- exercises --- */
  session.exercises.forEach((ex, exIdx) => {
    const prev = C.lastSetsFor(state, ex.name, sessionId);
    const best = C.bestE1RM(state, ex.name, sessionId);

    const box = elm('div', 'exercise');
    box.innerHTML = `
      <div class="exercise__head">
        <div class="grow">
          <div class="exercise__name">${esc(ex.name)}</div>
        </div>
        ${ex.targetReps ? `<span class="tag" dir="ltr">${esc(String(ex.targetSets || ex.sets.length))}×${esc(ex.targetReps)}</span>` : ''}
        <button class="iconbtn exnote__btn" type="button" data-note aria-label="הערה לתרגיל">${NOTE_SVG}</button>
      </div>
      <div class="exercise__prev">${prev
        ? `<b>קודם (${C.fmtDM(prev.date)}):</b> <span dir="ltr">${prev.sets.map(s => `${C.fmtKg(s.kg)}×${s.reps}`).join(', ')}</span>`
        : 'הפעם הראשונה — אין נתוני עבר'}</div>
      ${prevNoteHtml(prev)}
      <div class="exnote" data-note-view hidden></div>
      <div class="set-heads"><span>#</span><span>ק״ג</span><span>חזרות</span><span></span></div>
      <div class="sets"></div>`;
    const setsBox = qs('.sets', box);

    /* --- C1: the small note --- */
    const noteBtn = qs('[data-note]', box);
    const noteView = qs('[data-note-view]', box);
    // An affordance you cannot see does not exist (the same lesson entries.js
    // learned): when a note exists the button lights up AND the text is shown.
    const paintNote = () => {
      const cur = readSession()?.exercises?.[exIdx]?.note || '';
      noteBtn.classList.toggle('is-on', Boolean(cur));
      noteBtn.setAttribute('aria-label', cur ? 'ערוך את ההערה לתרגיל' : 'הוסף הערה לתרגיל');
      noteView.hidden = !cur;
      noteView.textContent = cur;
    };
    noteBtn.addEventListener('click', () => exerciseNoteSheet(sessionId, exIdx, paintNote));
    paintNote();

    const paintSets = () => {
      clear(setsBox);
      const live = readSession();
      const lex = live.exercises[exIdx];
      lex.sets.forEach((set, i) => {
        const row = elm('div', 'set' + (set.done ? ' is-done' : ''));
        row.innerHTML = `
          <span class="set__idx">${i + 1}</span>
          <input class="set__in${set.prefill && !set.done ? ' is-prefill' : ''}" data-kg value="${set.kg ?? ''}" placeholder="—" ${NUM_ATTRS}>
          <input class="set__in${set.prefill && !set.done ? ' is-prefill' : ''}" data-reps value="${set.reps ?? ''}" placeholder="${esc(ex.targetReps || '—')}" ${INT_ATTRS}>
          <button class="set__check" type="button" aria-label="סמן סט">${CHECK_SVG}</button>`;

        const kgEl = qs('[data-kg]', row);
        const repsEl = qs('[data-reps]', row);

        const clearPrefill = el => { el.classList.remove('is-prefill'); };
        const writeValues = () => {
          store.update(s => {
            const t = s.sessions.find(x => x.id === sessionId).exercises[exIdx].sets[i];
            t.kg = num(kgEl.value);
            t.reps = num(repsEl.value);
            t.prefill = false;
          });
          refreshStats();
        };
        for (const el of [kgEl, repsEl]) {
          el.addEventListener('focus', () => { clearPrefill(el); el.select?.(); });
          el.addEventListener('change', writeValues);
        }

        qs('.set__check', row).addEventListener('click', () => {
          const wasDone = readSession().exercises[exIdx].sets[i].done;
          const kg = num(kgEl.value);
          const reps = num(repsEl.value);
          if (!wasDone && (!kg || !reps)) { toast('מלא משקל וחזרות'); return; }

          store.update(s => {
            const t = s.sessions.find(x => x.id === sessionId).exercises[exIdx].sets[i];
            t.kg = kg; t.reps = reps; t.done = !wasDone; t.prefill = false;
          });
          row.classList.toggle('is-done', !wasDone);
          kgEl.classList.remove('is-prefill');
          repsEl.classList.remove('is-prefill');
          refreshStats();

          if (!wasDone) {
            haptic(16);
            startRest(restSeconds);
            const e1 = C.epley(kg, reps);
            if (best.value > 0 && e1 > best.value) {
              best.value = e1;
              const badge = elm('span', 'tag tag--pr pr-flash', '🔥 שיא אישי');
              qs('.exercise__head .grow', box).appendChild(badge);
              haptic([30, 40, 30, 40, 60]);
              toast(`🔥 שיא אישי ב${ex.name}!`);
            }
          } else {
            stopRest();
          }
        });

        setsBox.appendChild(row);
      });
    };
    paintSets();

    const addSet = elm('button', 'btn btn--sm btn--ghost btn--block', '＋ סט');
    addSet.type = 'button';
    addSet.style.marginBlockStart = '9px';
    addSet.addEventListener('click', () => {
      store.update(s => {
        const arr = s.sessions.find(x => x.id === sessionId).exercises[exIdx].sets;
        const last = arr[arr.length - 1];
        arr.push({ kg: last ? last.kg : null, reps: last ? last.reps : null, done: false, prefill: Boolean(last) });
      });
      paintSets();
    });
    box.appendChild(addSet);
    host.appendChild(box);
  });

  /* --- notes --- */
  const notes = elm('div', 'card');
  notes.innerHTML = `<div class="card__head"><span class="card__title">הערות</span></div>
    <textarea class="input" id="s-notes" placeholder="איך הרגיש? כאבים? מה לשנות בפעם הבאה?">${esc(session.notes || '')}</textarea>`;
  qs('#s-notes', notes).addEventListener('change', e => {
    const v = e.target.value;
    store.update(s => { s.sessions.find(x => x.id === sessionId).notes = v; });
  });
  host.appendChild(notes);

  /* --- finish --- */
  const finish = elm('button', 'btn btn--workout btn--block', 'סיים אימון');
  finish.type = 'button';
  finish.style.marginBlockStart = '16px';
  finish.style.minHeight = '54px';
  finish.addEventListener('click', async () => {
    const s = readSession();
    if (C.sessionSetCount(s) === 0) {
      const ok = await confirmSheet({
        title: 'לא סימנת אף סט', text: 'אימון בלי סטים לא ייספר. למחוק אותו?',
        ok: 'מחק אימון', danger: true,
      });
      if (ok) {
        store.update(st => { st.sessions = st.sessions.filter(x => x.id !== sessionId); });
        document.getElementById('screen').dataset.self = '0';
        endLiveSession();
        ctx.navigate('#/workout');
      }
      return;
    }
    endLiveSession();
    store.update(st => { st.sessions.find(x => x.id === sessionId).endedAt = new Date().toISOString(); });
    document.getElementById('screen').dataset.self = '0';
    await summarySheet(sessionId);
    ctx.navigate('#/workout');
  });
  host.appendChild(finish);

  return {
    title: session.templateName,
    sub: C.fmtDMY(session.date),
    back: '#/workout',
    actions: [{
      label: 'בטל אימון',
      html: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 7h12M9.5 7V5.5h5V7M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      fn: async () => {
        if (!await confirmSheet({ title: 'למחוק את האימון?', text: 'כל מה שרשמת באימון הזה יימחק.', ok: 'מחק', danger: true })) return;
        endLiveSession();
        store.update(st => { st.sessions = st.sessions.filter(x => x.id !== sessionId); });
        document.getElementById('screen').dataset.self = '0';
        ctx.navigate('#/workout');
      },
    }],
  };
}

async function summarySheet(sessionId) {
  const state = store.get();
  const s = state.sessions.find(x => x.id === sessionId);
  if (!s) return;
  const mins = Math.max(1, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 60000));
  const vol = C.sessionVolume(s);

  // PRs broken in this session
  const prs = [];
  for (const ex of s.exercises) {
    const before = C.bestE1RM(state, ex.name, sessionId);
    let mine = 0, meta = null;
    for (const set of ex.sets) {
      if (!set.done) continue;
      const v = C.epley(set.kg, set.reps);
      if (v > mine) { mine = v; meta = set; }
    }
    if (mine > 0 && before.value > 0 && mine > before.value) prs.push({ name: ex.name, set: meta });
  }
  const pts = score.dayScore(state, s.date).points;

  await sheet({
    title: 'האימון נסגר 💪',
    text: s.templateName,
    build: body => {
      const stats = elm('div', 'grid3');
      stats.innerHTML = `
        <div class="kpi"><div class="kpi__label">משך</div><div class="kpi__value"><span dir="ltr" style="font-size:22px">${mins}</span><span style="font-size:12px;color:var(--muted)"> דק׳</span></div></div>
        <div class="kpi"><div class="kpi__label">נפח</div><div class="kpi__value"><span dir="ltr" style="font-size:22px">${C.fmtInt(vol)}</span><span style="font-size:12px;color:var(--muted)"> ק״ג</span></div></div>
        <div class="kpi"><div class="kpi__label">סטים</div><div class="kpi__value" dir="ltr" style="font-size:22px">${C.sessionSetCount(s)}</div></div>`;
      body.appendChild(stats);

      if (prs.length) {
        const box = elm('div', 'card');
        box.style.borderColor = WK;
        box.innerHTML = `<div class="card__title" style="color:${WK};margin-block-end:8px">🔥 שיאים אישיים</div>` +
          prs.map(p => `<div class="list__name" style="font-size:14.5px">${esc(p.name)} — <span dir="ltr">${C.fmtKg(p.set.kg)}×${p.set.reps}</span></div>`).join('');
        body.appendChild(box);
      }

      const sc = elm('p', 'center small muted');
      sc.innerHTML = `הניקוד היום: <b dir="ltr" style="color:var(--mass);font-size:20px">${pts}</b> נקודות`;
      body.appendChild(sc);
    },
    actions: [{ label: 'סגור', cls: 'btn--primary', value: null }],
  });
}

/* ============================== history ================================== */

function renderHistory(host, route, ctx) {
  const state = store.get();
  const all = C.completedSessions(state);
  const filter = route.parts[1] || '';
  const shown = filter ? all.filter(s => s.templateId === filter) : all;

  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">היסטוריית אימונים</span>
    <span class="card__title" dir="ltr">${shown.length}</span></div>`;

  if (state.templates.length > 1) {
    const seg = elm('div', 'seg');
    seg.style.marginBlockEnd = '14px';
    seg.style.overflowX = 'auto';
    const mk = (label, id) => {
      const b = elm('button', 'seg__opt' + (filter === id ? ' is-on' : ''), esc(label));
      b.type = 'button';
      b.addEventListener('click', () => ctx.navigate(id ? `#/workout/history/${id}` : '#/workout/history'));
      return b;
    };
    seg.appendChild(mk('הכול', ''));
    for (const t of state.templates) seg.appendChild(mk(t.name.split('·')[0].trim(), t.id));
    card.appendChild(seg);
  }

  if (!shown.length) {
    card.appendChild(emptyState({ icon: '📜', title: 'אין אימונים', text: 'סיים אימון אחד והוא יופיע כאן.' }));
  } else {
    const list = elm('div', 'list');
    for (const s of shown) list.appendChild(sessionRow(s, ctx));
    card.appendChild(list);
  }
  host.appendChild(card);
  return { title: 'היסטוריה', back: '#/workout' };
}

/* ============================== progress ================================= */

function weeklyCard(state) {
  const card = elm('div', 'card');
  const goal = Number(state.profile.workoutsPerWeek) || 0;
  card.innerHTML = `<div class="card__head"><span class="card__title">אימונים בשבוע</span>
    ${goal ? `<span class="card__title">יעד <span dir="ltr">${goal}</span></span>` : ''}</div>`;

  const weeks = [];
  const todayK = C.today();
  const dow = C.parseKey(todayK).getDay(); // 0 = Sunday, the Israeli week start
  const thisWeekStart = C.addDays(todayK, -dow);
  for (let i = 11; i >= 0; i--) {
    const start = C.addDays(thisWeekStart, -7 * i);
    const end = C.addDays(start, 6);
    const n = C.completedSessions(state).filter(s => s.date >= start && s.date <= end).length;
    weeks.push({ start, n });
  }
  const grid = elm('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(12,1fr);gap:4px;direction:ltr';
  const max = Math.max(goal, ...weeks.map(w => w.n), 1);
  for (const w of weeks) {
    const cell = elm('div');
    const ratio = w.n / max;
    const hit = goal ? w.n >= goal : w.n > 0;
    cell.style.cssText = `aspect-ratio:1;border-radius:6px;display:grid;place-items:center;font-size:10px;font-weight:700;
      background:${w.n === 0 ? 'var(--surface-2)' : `color-mix(in srgb, ${hit ? 'var(--mass)' : WK} ${Math.round(22 + ratio * 55)}%, var(--surface-2))`};
      color:${w.n === 0 ? 'var(--faint)' : 'var(--text)'}`;
    cell.textContent = String(w.n);
    cell.title = C.fmtDM(w.start);
    grid.appendChild(cell);
  }
  card.appendChild(grid);
  card.appendChild(elm('p', 'xs faint center', '12 השבועות האחרונים · הימני = השבוע הנוכחי'));
  return card;
}

function renderProgress(host, route, ctx) {
  const state = store.get();
  const names = C.allExerciseNames(state).filter(n => C.bestE1RM(state, n).value > 0);
  if (!names.length) {
    host.appendChild(emptyState({ icon: '📈', title: 'אין עדיין נתונים', text: 'בצע אימון אחד עם סטים מסומנים, ואצייר לך גרף התקדמות לכל תרגיל.' }));
    return { title: 'התקדמות', back: '#/workout' };
  }
  const selected = route.parts[1] ? decodeURIComponent(route.parts[1]) : names[0];
  const name = names.includes(selected) ? selected : names[0];

  const card = elm('div', 'card');
  card.innerHTML = `<div class="card__head"><span class="card__title">התקדמות לפי תרגיל</span></div>`;
  const sel = elm('select', 'input');
  for (const n of names) {
    const o = elm('option');
    o.value = n; o.textContent = n; o.selected = n === name;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => ctx.navigate(`#/workout/progress/${encodeURIComponent(sel.value)}`));
  card.appendChild(sel);

  /* best e1RM per session date */
  const key = C.exKey(name);
  const points = [];
  for (const s of C.completedSessions(state).slice().reverse()) {
    let best = 0;
    for (const ex of s.exercises || []) {
      if (C.exKey(ex.name) !== key) continue;
      for (const set of ex.sets || []) {
        if (!set.done) continue;
        best = Math.max(best, C.epley(set.kg, set.reps));
      }
    }
    if (best > 0) points.push({ date: s.date, y: C.round(best, 1) });
  }

  if (points.length < 1) {
    card.appendChild(emptyState({ icon: '📈', title: 'אין מדידות', text: 'התרגיל הזה עוד לא בוצע עם סטים מסומנים.' }));
    host.appendChild(card);
    return { title: 'התקדמות', back: '#/workout' };
  }

  const start = points[0].date;
  const X = d => C.daysBetween(start, d);
  const data = points.map(p => ({ x: X(p.date), y: p.y, date: p.date }));
  const fit = C.leastSquares(data);
  const series = [];
  if (fit) {
    const x1 = Math.max(...data.map(d => d.x));
    series.push({ points: [{ x: 0, y: fit.at(0) }, { x: x1, y: fit.at(x1) }], color: '#FBBF24', dashed: true, width: 1.8 });
  }
  series.push({ points: data, color: WK, dots: true, width: 2.4 });

  const span = Math.max(1, Math.max(...data.map(d => d.x)));
  const ticks = [];
  for (let i = 0; i <= 3; i++) {
    const d = C.addDays(start, Math.round((span * i) / 3));
    ticks.push({ x: X(d), label: C.fmtDM(d) });
  }

  card.appendChild(chartSlot(w => lineChart({
    series, width: w, height: 190,
    xDomain: [0, span], xTicks: ticks,
    fmtY: v => v.toFixed(0),
    tip: pt => `${C.fmtKg(pt.y)} ק״ג · ${pt.date ? C.fmtDM(pt.date) : ''}`,
  }), { height: 190 }));

  card.appendChild(elm('p', 'xs faint center', 'e1RM משוער (Epley: ק״ג × (1 + חזרות/30)) — קו מקווקו = מגמה'));

  const best = C.bestE1RM(state, name);
  const first = data[0].y, last = data[data.length - 1].y;
  const grid = elm('div', 'grid3');
  grid.style.marginBlockStart = '12px';
  grid.innerHTML = `
    <div class="kpi"><div class="kpi__label">שיא e1RM</div><div class="kpi__value" dir="ltr" style="font-size:21px">${C.fmtKg(best.value)}</div></div>
    <div class="kpi"><div class="kpi__label">שינוי</div><div class="kpi__value" dir="ltr" style="font-size:21px;color:${last >= first ? 'var(--mass)' : '#FBBF24'}">${last >= first ? '+' : '−'}${C.fmtKg(Math.abs(last - first))}</div></div>
    <div class="kpi"><div class="kpi__label">אימונים</div><div class="kpi__value" dir="ltr" style="font-size:21px">${data.length}</div></div>`;
  card.appendChild(grid);
  host.appendChild(card);
  host.appendChild(weeklyCard(state));

  return { title: 'התקדמות', back: '#/workout' };
}

/* ================================= tab =================================== */

export default {
  id: 'workout',
  render(host, route, ctx) {
    const sub = route.parts[0];
    if (sub === 'template') return renderBuilder(host, route, ctx);
    if (sub === 'session') return renderSession(host, route, ctx);
    if (sub === 'history') return renderHistory(host, route, ctx);
    if (sub === 'progress') return renderProgress(host, route, ctx);
    return renderTemplates(host, ctx);
  },
};

export { startSession, draftSession };
