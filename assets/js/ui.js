/* ==========================================================================
   ui.js — shared DOM primitives: markup helpers, toasts, bottom sheets,
   swipe-to-delete, haptics and the offline beep.
   (Not in the spec's file list; extracted because five tabs needed the same
   twelve helpers and duplicating them would have been worse.)
   ========================================================================== */

/* ------------------------------- markup ---------------------------------- */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);
}

/** html string → first element */
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
/** html string → DocumentFragment (multiple roots) */
export function frag(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content;
}
export function elm(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}
export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];

export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

/* ------------------------------- feedback -------------------------------- */

/** iOS Safari does not implement navigator.vibrate — guarded, never assumed. */
export function haptic(pattern = 12) {
  try { navigator.vibrate?.(pattern); } catch { /* ignore */ }
}

/* ------------------------------- audio -----------------------------------
   Bug reported 2026-08-09: "after I turned the screen off the beep stopped for
   the whole workout — even when I turned the screen back on."

   Two separate iOS behaviours, both real:
   1. Backgrounding a PWA SUSPENDS the AudioContext. Coming back to the
      foreground does NOT resume it — the context stays suspended until
      resume() is called, and on iOS resume() only takes from inside a user
      gesture. So we retry on visibilitychange AND on every touch, forever
      (not once: one gesture at boot is exactly what used to wear off).
   2. The physical mute switch silences Web Audio (but not <audio> tags).
      navigator.audioSession — WebKit-only, Safari 16.4+ — is the one lever a
      web app has: type 'transient' asks iOS for a short sound that plays over
      the ringer switch and ducks (rather than kills) whatever music is on.
      Guarded; on any other browser it simply does not exist.
   Neither is a full fix for audio while backgrounded — that is not solvable in
   a PWA on iOS. The real fix is C2's wake lock: the screen never sleeps.
   -------------------------------------------------------------------------- */

let audioCtx = null;

/** Ask iOS to let short sounds through the ringer switch. Safari-only, silent
 *  no-op everywhere else. Call with 'auto' to hand the session back. */
export function audioSessionType(type = 'transient') {
  try {
    if ('audioSession' in navigator) navigator.audioSession.type = type;
  } catch { /* not supported — the beep just obeys the mute switch */ }
}

/** Two-tone chime generated with WebAudio — no asset file, works offline. */
export function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    [880, 1320].forEach((f, i) => {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.22, now + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.16 + 0.28);
      osc.connect(g).connect(audioCtx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.3);
    });
  } catch { /* audio is a nicety, never a failure */ }
}
/**
 * Unlock (or RE-unlock) WebAudio. iOS requires a user gesture, and it re-locks
 * the context every time the app is backgrounded — so this is wired to run on
 * every touch and every return to the foreground, not once at boot.
 *
 * @param {boolean} [create] build the context if it does not exist yet. Only
 *   true from a real gesture: constructing an AudioContext without one is
 *   refused by the browser and logs a warning on every cold load.
 */
export function primeAudio(create = true) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) {
      if (!create) return;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* ignore */ }
}
export function audioState() { return audioCtx ? audioCtx.state : 'none'; }

if (typeof document !== 'undefined') {
  const fromGesture = () => primeAudio(true);
  // passive + capture: never competes with a tap, never misses one
  document.addEventListener('pointerdown', fromGesture, { passive: true, capture: true });
  document.addEventListener('touchstart', fromGesture, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => {
    // Returning to the foreground is not a gesture — only revive what exists.
    if (document.visibilityState === 'visible') primeAudio(false);
  });
}

/* --------------------------- screen wake lock -----------------------------
   The honest fix for "the timer went quiet": keep the screen on while a
   workout is live, so iOS never freezes our timers in the first place.
   Safari 16.4+ / Chrome. The lock is released by the OS whenever the page
   hides, so we re-acquire on every return to the foreground.
   -------------------------------------------------------------------------- */

let wakeLock = null;
let wakeWanted = false;

async function acquireWakeLock() {
  if (!wakeWanted || wakeLock) return;
  try {
    if (!('wakeLock' in navigator)) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener?.('release', () => { wakeLock = null; });
  } catch { wakeLock = null; /* denied (low battery, no support) — never fatal */ }
}

/** Hold the screen awake until releaseWake() is called. Safe to call twice. */
export function requestWake() {
  wakeWanted = true;
  acquireWakeLock();
}
export function releaseWake() {
  wakeWanted = false;
  try { wakeLock?.release?.(); } catch { /* ignore */ }
  wakeLock = null;
}
/** Did the OS actually grant it? (Headless browsers and low battery say no.) */
export function wakeActive() { return Boolean(wakeLock); }
/** Are we currently ASKING for it? This is the part the app controls. */
export function wakeRequested() { return wakeWanted; }

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquireWakeLock();
    else wakeLock = null;   // iOS already released it; drop our stale handle
  });
}

/* -------------------------------- toast ---------------------------------- */

export function toast(message, { action = null, ms = 5000 } = {}) {
  const layer = document.getElementById('layer-toast');
  const node = elm('div', 'toast');
  node.appendChild(elm('span', 'grow', esc(message)));
  let timer;
  const close = () => {
    clearTimeout(timer);
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 200);
  };
  if (action) {
    const btn = elm('button', 'toast__action', esc(action.label));
    btn.type = 'button';
    btn.addEventListener('click', () => { action.fn(); close(); });
    node.appendChild(btn);
  }
  layer.appendChild(node);
  timer = setTimeout(close, ms);
  return close;
}

/* ----------------------------- bottom sheet ------------------------------ */

let openSheets = 0;

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string} [o.text]
 * @param {(body:HTMLElement, close:(v?:any)=>void)=>void} [o.build]
 * @param {Array<{label:string, cls?:string, value?:any, onClick?:(close)=>void}>} [o.actions]
 * @returns {Promise<any>} resolves with the value of the action used (or undefined)
 */
export function sheet({ title, text = '', build = null, actions = [], dismissible = true }) {
  return new Promise(resolve => {
    const back = elm('div', 'backdrop');
    const panel = elm('div', 'sheet');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.innerHTML = `
      <div class="sheet__grab"></div>
      <h2 class="sheet__title">${esc(title)}</h2>
      ${text ? `<p class="sheet__text">${esc(text)}</p>` : ''}
      <div class="sheet__body"></div>`;
    const body = qs('.sheet__body', panel);

    let done = false;
    const close = value => {
      if (done) return;
      done = true;
      openSheets--;
      if (openSheets <= 0) document.body.style.overflow = '';
      back.style.animation = 'fade .16s reverse';
      panel.style.animation = 'sheet-in .2s reverse';
      setTimeout(() => back.remove(), 170);
      resolve(value);
    };

    if (build) build(body, close);

    if (actions.length) {
      const row = elm('div', 'sheet__actions');
      for (const a of actions) {
        const btn = elm('button', `btn ${a.cls || 'btn--ghost'}`, esc(a.label));
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (a.onClick) a.onClick(close);
          else close(a.value);
        });
        row.appendChild(btn);
      }
      panel.appendChild(row);
    }

    back.appendChild(panel);
    back.addEventListener('pointerdown', e => { if (e.target === back && dismissible) close(undefined); });
    document.getElementById('layer-sheet').appendChild(back);
    openSheets++;
    document.body.style.overflow = 'hidden';

    // focus the first field so the keyboard opens straight away
    const first = qs('input,textarea,select', body);
    if (first) setTimeout(() => first.focus({ preventScroll: false }), 260);
  });
}

export function confirmSheet({ title, text, ok = 'אישור', cancel = 'ביטול', danger = false }) {
  return sheet({
    title, text,
    actions: [
      { label: cancel, cls: 'btn--ghost', value: false },
      { label: ok, cls: danger ? 'btn--danger' : 'btn--primary', value: true },
    ],
  }).then(v => v === true);
}

/* --------------------------- swipe to delete ----------------------------- */

/**
 * Wraps a row in a swipe container. In RTL the row slides to the LEFT
 * (physically: positive X in an RTL flow) to reveal a delete affordance.
 */
export function swipeRow(contentEl, onDelete, label = 'מחק') {
  const wrap = elm('div', 'swipe');
  const del = elm('button', 'swipe__del', esc(label));
  del.type = 'button';
  const bodyWrap = elm('div', 'swipe__body');
  bodyWrap.appendChild(contentEl);
  wrap.appendChild(del);
  wrap.appendChild(bodyWrap);

  let x0 = null, dx = 0, dragging = false;
  const THRESHOLD = 44;

  bodyWrap.addEventListener('pointerdown', e => {
    if (e.target.closest('button,input,select,textarea,a')) return;
    x0 = e.clientX; dx = 0; dragging = true;
    bodyWrap.style.transition = 'none';
  });
  bodyWrap.addEventListener('pointermove', e => {
    if (!dragging) return;
    dx = e.clientX - x0;
    // RTL: revealing the action means dragging towards the start edge (left→ +x)
    const v = Math.max(0, Math.min(88, dx));
    bodyWrap.style.transform = `translateX(${v}px)`;
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    bodyWrap.style.transition = '';
    bodyWrap.style.transform = '';
    if (dx > THRESHOLD) wrap.classList.add('is-open');
    else wrap.classList.remove('is-open');
  };
  bodyWrap.addEventListener('pointerup', end);
  bodyWrap.addEventListener('pointercancel', end);
  bodyWrap.addEventListener('pointerleave', end);

  del.addEventListener('click', () => { wrap.classList.remove('is-open'); onDelete(); });
  return wrap;
}

export const TRASH_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M4.5 7h15M10 7V5.5A1.5 1.5 0 0 1 11.5 4h1A1.5 1.5 0 0 1 14 5.5V7m3 0v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7m3.5 4v6m3-6v6"
        fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * A row that can ALWAYS be deleted: a VISIBLE 44px trash button appended to the
 * row, plus swipeRow's gesture as a shortcut for whoever discovers it.
 *
 * Why the visible button exists (bug reported 2026-08-07): the log rows were
 * swipe-only. Noam demoed the app to his father, logged water and food he never
 * consumed, and concluded — correctly — that there was no way to remove them.
 * An affordance nobody can see is an affordance that does not exist. Every list
 * of records in this app goes through here; nothing gets a hidden-only delete.
 */
export function deletableRow(contentEl, onDelete, { label = 'מחק' } = {}) {
  const btn = elm('button', 'rowdel', TRASH_SVG);
  btn.type = 'button';
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', ev => {
    ev.stopPropagation();          // rows can also be tappable (food = edit)
    ev.preventDefault();
    onDelete();
  });
  contentEl.appendChild(btn);
  return swipeRow(contentEl, onDelete, 'מחק');
}

/* --------------------------- day-boundary note ---------------------------
   A1: the boundary must never be magic. It is invisible for nineteen hours a
   day and speaks up in exactly the window where the logical day and the wall
   calendar disagree — which is the window Noam actually eats in.
   -------------------------------------------------------------------------- */

/**
 * Bidi note: an LTR run ("09.08", "05:00") followed by neutral punctuation in
 * an RTL paragraph makes the punctuation jump to the wrong side — the first
 * draft rendered ".05:00-היום מתחלף ב". So every LTR run here ENDS its line,
 * and no sentence ends with a period after one.
 *
 * @param {object} b the object returned by calc.dayBoundary()
 * @param {string} dayName e.g. "יום ראשון"
 * @param {string} dateLabel e.g. "09.08"
 * @returns {HTMLElement|null} null outside the after-midnight window
 */
export function dayNote(b, dayName, dateLabel) {
  if (!b || !b.inExtension) return null;
  const n = elm('div', 'daynote');
  n.innerHTML = `<span class="daynote__icon">🌙</span>
    <span>אחרי חצות — מה שתרשום עכשיו נרשם ל<b>${esc(dayName)}</b>,
      <b dir="ltr">${esc(dateLabel)}</b><br>
      היום מתחלף בשעה <span dir="ltr">${esc(b.startLabel)}</span></span>`;
  return n;
}

/* ------------------------------ small bits ------------------------------- */

export function emptyState({ icon = '·', title, text, action = null }) {
  const node = elm('div', 'empty');
  node.innerHTML = `
    <div class="empty__icon">${esc(icon)}</div>
    <div class="empty__title">${esc(title)}</div>
    <p class="empty__text">${esc(text)}</p>`;
  if (action) {
    const btn = elm('button', 'btn btn--primary', esc(action.label));
    btn.type = 'button';
    btn.addEventListener('click', action.fn);
    node.appendChild(btn);
  }
  return node;
}

export function fieldHtml({ label, id, type = 'text', value = '', placeholder = '', attrs = '' }) {
  return `<label class="field">
    <span class="field__label">${esc(label)}</span>
    <input class="input" id="${esc(id)}" type="${esc(type)}" value="${esc(value)}"
           placeholder="${esc(placeholder)}" ${attrs}>
  </label>`;
}

/** numeric keypad on iOS without losing decimal support */
export const NUM_ATTRS = 'inputmode="decimal" enterkeyhint="done" autocomplete="off"';
export const INT_ATTRS = 'inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" autocomplete="off"';

export function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/**
 * Charts are sized in pixels, so they must be built AFTER the container is
 * laid out. Returns a placeholder that fills itself on the next frame.
 */
export function chartSlot(builder, { height = 140 } = {}) {
  const box = elm('div', 'chart-slot');
  box.style.minHeight = height + 'px';
  requestAnimationFrame(() => {
    if (!box.isConnected) return;
    const w = Math.round(box.clientWidth || box.parentElement?.clientWidth || 320);
    if (w < 40) return;
    clear(box);
    try { box.appendChild(builder(w)); } catch (e) { console.error(e); }
  });
  return box;
}

/** attach the same handler to click for a list of [selector, fn] pairs */
export function on(root, selector, event, fn) {
  root.addEventListener(event, e => {
    const t = e.target.closest(selector);
    if (t && root.contains(t)) fn(e, t);
  });
}
