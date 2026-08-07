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

let audioCtx = null;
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
/** Unlock WebAudio on the first user gesture (iOS requirement). */
export function primeAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* ignore */ }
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
