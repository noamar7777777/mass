/* ==========================================================================
   main.js — bootstrap + hash router.
   ========================================================================== */

import * as store from './store.js';
import * as sync from './sync.js';
import * as score from './score.js';
import * as calc from './calc.js';
import * as ui from './ui.js';
const { toast, qsa } = ui;

import home from './tabs/home.js';
import water from './tabs/water.js';
import food from './tabs/food.js';
import workout from './tabs/workout.js';
import data from './tabs/data.js';

const TABS = { home, water, food, workout, data };
const DEFAULT_TAB = 'home';

const screen = document.getElementById('screen');
const barTitle = document.getElementById('appbar-title');
const barSub = document.getElementById('appbar-sub');
const barBack = document.getElementById('appbar-back');
const barActions = document.getElementById('appbar-actions');

let lastRouteHash = null;
let pendingRepaint = false;

/* ------------------------------ scrolling -------------------------------- */

/**
 * The UA must not put us back where we were: the document scroller is SHARED by
 * all five tabs (the screen's content is swapped inside it), so an offset
 * restored from one tab lands you halfway down another.
 *
 * scrollRestoration is a property of the CURRENT session-history entry, not of
 * the page — every hash navigation mints a fresh entry that starts out 'auto'.
 * Setting it once at boot only protects the first entry, so we re-pin it on
 * every route change.
 */
function pinScrollRestoration() {
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; }
  catch { /* not supported — the re-assert loop below still covers us */ }
}
pinScrollRestoration();

/**
 * Send the (single, shared) document scroller back to the top on a route change.
 *
 * Bug reported 2026-08-07: "sometimes I land on the workout tab already scrolled
 * to the middle". Root cause: iOS runs momentum scrolling off the main thread.
 * A single synchronous scrollTo(0) issued while a fling is still coasting is
 * overwritten when that fling lands — and since every tab shares one scroller,
 * the old offset survives into the new screen (clamped to its height, i.e.
 * "the middle"). One scrollTo is not a reset; holding the top for a few frames
 * is. We stop the moment Noam actually touches the screen, so we never fight a
 * deliberate scroll.
 */
const HOLD_FRAMES = 12;   // ~200ms at 60fps — longer than an iOS fling settle
function resetScroll() {
  pinScrollRestoration();
  let frames = 0;
  let cancelled = false;
  const release = () => { cancelled = true; };
  window.addEventListener('touchstart', release, { passive: true });
  window.addEventListener('wheel', release, { passive: true });
  const done = () => {
    window.removeEventListener('touchstart', release);
    window.removeEventListener('wheel', release);
  };
  const step = () => {
    if (cancelled) { done(); return; }
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    if (++frames < HOLD_FRAMES) requestAnimationFrame(step);
    else done();
  };
  window.scrollTo(0, 0);
  requestAnimationFrame(step);
}

/* ------------------------------- routing --------------------------------- */

export function parseRoute(hash = location.hash) {
  const raw = (hash || '').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const tab = TABS[parts[0]] ? parts[0] : DEFAULT_TAB;
  return { tab, parts: parts.slice(1), hash: `#/${[tab, ...parts.slice(1)].join('/')}` };
}

export function navigate(hash) {
  if (location.hash === hash) paint();
  else location.hash = hash;
}

const ctx = { navigate, repaint: () => paint() };

/* -------------------------------- paint ---------------------------------- */

function setAppbar(meta, route) {
  barTitle.textContent = meta.title || 'MASS';
  barSub.textContent = meta.sub || '';
  barSub.hidden = !meta.sub;

  if (meta.back) {
    barBack.hidden = false;
    barBack.onclick = () => navigate(meta.back);
  } else {
    barBack.hidden = true;
    barBack.onclick = null;
  }

  barActions.innerHTML = '';
  for (const a of meta.actions || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = a.cls || 'iconbtn';
    btn.setAttribute('aria-label', a.label);
    btn.innerHTML = a.html || a.label;
    btn.addEventListener('click', a.fn);
    barActions.appendChild(btn);
  }
}

function setActiveTab(tab) {
  for (const item of qsa('.tabbar__item')) {
    item.classList.toggle('is-active', item.dataset.tab === tab);
  }
  // --accent follows the active tab, so shared components (btn--primary,
  // empty-state CTAs, focus rings, progress bars) inherit the domain color
  // instead of always rendering in the mass green.
  document.body.dataset.accent = tab;
}

function paint() {
  const route = parseRoute();
  const mod = TABS[route.tab] || TABS[DEFAULT_TAB];
  // A repaint triggered by a store change is NOT a navigation. Keying the scroll
  // reset off the tab alone used to yank any sub-route (the food library, the
  // workout history) back to the top on every unrelated save.
  const changedRoute = route.hash !== lastRouteHash;

  screen.dataset.self = '0';
  screen.innerHTML = '';

  let meta = {};
  try {
    meta = mod.render(screen, route, ctx) || {};
  } catch (err) {
    screen.innerHTML = `<div class="empty"><div class="empty__icon">⚠️</div>
      <div class="empty__title">משהו נשבר במסך הזה</div>
      <p class="empty__text">${String(err && err.message || err)}</p></div>`;
    console.error(err);
  }

  setAppbar(meta, route);
  setActiveTab(route.tab);
  // a floating action button must not sit on top of the last list row
  document.body.classList.toggle('has-fab', Boolean(screen.querySelector('.fab')));

  screen.classList.remove('is-swap');
  void screen.offsetWidth;
  screen.classList.add('is-swap');

  if (changedRoute) resetScroll();
  lastRouteHash = route.hash;
  pendingRepaint = false;
}

/* --------------------------- store → repaint ----------------------------- */

function onStoreChange() {
  // Screens that own live inputs (a running workout) redraw themselves.
  if (screen.dataset.self === '1') return;
  const ae = document.activeElement;
  if (ae && screen.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
    pendingRepaint = true;
    return;
  }
  paint();
}

screen.addEventListener('focusout', () => {
  setTimeout(() => {
    const ae = document.activeElement;
    const stillEditing = ae && screen.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    if (pendingRepaint && !stillEditing) paint();
  }, 60);
});

/* --------------------------------- boot ---------------------------------- */

async function boot() {
  store.onError(e => toast('שגיאת אחסון: ' + (e?.message || 'לא ידוע')));

  await store.init();
  store.subscribe(onStoreChange);

  if (!location.hash) location.replace(`#/${DEFAULT_TAB}`);
  window.addEventListener('hashchange', paint);
  paint();

  // iOS convention: tapping the tab you are already on returns you to the top
  // (no hashchange fires for an identical href, so paint() never runs).
  document.getElementById('tabbar').addEventListener('click', e => {
    const item = e.target.closest('.tabbar__item');
    if (!item) return;
    if (item.getAttribute('href') === location.hash) { e.preventDefault(); resetScroll(); }
  });

  // charts are sized in pixels — re-measure on rotation
  let rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (screen.dataset.self !== '1') paint(); }, 220);
  });

  // WebAudio: ui.js now primes on EVERY touch and every return to the
  // foreground. One priming at boot was exactly the bug — it wore off the
  // first time Noam locked his screen mid-workout. Nothing to do here.

  // Cloud sync is entirely optional and silent when unconfigured.
  sync.init();

  // NOTE: boot() is async, so the window 'load' event has usually already
  // fired by the time we get here — registering on 'load' would never run.
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .catch(() => { /* offline install is a bonus, never a failure */ });
  }
}

boot();

/* Expose a tiny read-only surface for manual verification in the console. */
window.__mass = { store, sync, score, calc, ui, navigate, paint, parseRoute };
