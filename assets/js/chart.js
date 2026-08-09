/* ==========================================================================
   chart.js — hand-written SVG. Zero libraries.
   Three primitives: ringGauge · barChart · lineChart (+ multiRing, sparkline).

   RTL policy for charts — two separate decisions, deliberately:
   • The Y-AXIS SCALE always sits on the RIGHT: that is where a Hebrew reader
     looks first, and it is what makes a chart "RTL correct".
   • The TIME AXIS flows LEFT → RIGHT. RULED BY NOAM, 2026-08-09, after seeing
     it flipped with real data on his phone:
       "הגרפים התהפכו, זה אמור להיות הפוך. הפונקציה אמורה ללכת משמאל לימין."
     Oldest on the LEFT, newest on the RIGHT — every chart, including weight
     and per-exercise progress.

     Recorded so nobody re-litigates it: a time axis is a NUMBER LINE, not a
     line of text. x grows to the right whichever way you read, and "up and to
     the right" is the learned signal for progress. RTL governs reading order
     (which is why the y-axis scale sits on the right); it does not govern a
     mathematical axis.

     It was briefly flipped to true on a misread of an earlier remark from Noam
     ("לדעתי הסדר הפוך… אני קצת מבולבל, שווה לתת הסתכלות") — a RESERVATION
     inviting a look, not a decision. He looked, and decided the above.

     ONE flag, so the app can never disagree with itself. Every chart accepts a
     `timeRtl` override; using it must be argued for in a comment.
   ========================================================================== */

export const TIME_RTL = false;

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, children = []) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    n.setAttribute(k, String(v));
  }
  for (const c of [].concat(children)) if (c) n.appendChild(c);
  return n;
}
function text(str, attrs = {}) {
  const t = el('text', attrs);
  t.textContent = str;
  return t;
}
function root(w, h, cls = 'chart') {
  return el('svg', {
    class: cls,
    viewBox: `0 0 ${w} ${h}`,
    width: w,
    height: h,
    role: 'img',
    focusable: 'false',
  });
}

/* ------------------------------ ring gauge ------------------------------- */

/**
 * @param {object} o
 * @param {number} o.value current
 * @param {number} o.max   goal
 * @param {number} [o.size=210]
 * @param {number} [o.thickness=18]
 * @param {string} o.color
 * @param {string} [o.overColor] colour for the >100% overflow arc
 */
export function ringGauge({ value, max, size = 210, thickness = 18, color = '#38BDF8', overColor, track = 'rgba(255,255,255,.07)' }) {
  const svg = root(size, size, 'chart gauge__svg');
  const r = (size - thickness) / 2;
  const cx = size / 2;
  const circ = 2 * Math.PI * r;
  const ratio = max > 0 ? value / max : 0;
  const first = Math.min(1, Math.max(0, ratio));
  const over = Math.min(1, Math.max(0, ratio - 1));

  const g = el('g', { transform: `rotate(-90 ${cx} ${cx})` });
  g.appendChild(el('circle', { cx, cy: cx, r, fill: 'none', stroke: track, 'stroke-width': thickness }));

  const arc = el('circle', {
    cx, cy: cx, r, fill: 'none',
    stroke: color,
    'stroke-width': thickness,
    'stroke-linecap': 'round',
    'stroke-dasharray': circ,
    'stroke-dashoffset': circ * (1 - first),
    opacity: over > 0 ? 0.45 : 1,
  });
  arc.style.transition = 'stroke-dashoffset .7s cubic-bezier(.22,1,.36,1)';
  g.appendChild(arc);

  if (over > 0) {
    const oc = overColor || color;
    const arc2 = el('circle', {
      cx, cy: cx, r, fill: 'none',
      stroke: oc,
      'stroke-width': thickness,
      'stroke-linecap': 'round',
      'stroke-dasharray': circ,
      'stroke-dashoffset': circ * (1 - over),
    });
    arc2.style.transition = 'stroke-dashoffset .7s cubic-bezier(.22,1,.36,1)';
    g.appendChild(arc2);
  }
  svg.appendChild(g);
  return svg;
}

/** Concentric rings (home screen). rings[0] is the outermost. */
export function multiRing({ rings, size = 190, thickness = 13, gap = 5, track = 'rgba(255,255,255,.07)' }) {
  const svg = root(size, size, 'chart');
  const cx = size / 2;
  const g = el('g', { transform: `rotate(-90 ${cx} ${cx})` });
  rings.forEach((ring, i) => {
    const r = (size - thickness) / 2 - i * (thickness + gap);
    if (r <= thickness) return;
    const circ = 2 * Math.PI * r;
    const ratio = ring.max > 0 ? Math.min(1.999, ring.value / ring.max) : 0;
    const first = Math.min(1, ratio);
    g.appendChild(el('circle', { cx, cy: cx, r, fill: 'none', stroke: track, 'stroke-width': thickness }));
    const arc = el('circle', {
      cx, cy: cx, r, fill: 'none',
      stroke: ring.color,
      'stroke-width': thickness,
      'stroke-linecap': 'round',
      'stroke-dasharray': circ,
      'stroke-dashoffset': circ * (1 - first),
      opacity: ratio > 1 ? 0.5 : 1,
    });
    arc.style.transition = 'stroke-dashoffset .7s cubic-bezier(.22,1,.36,1)';
    g.appendChild(arc);
    if (ratio > 1) {
      g.appendChild(el('circle', {
        cx, cy: cx, r, fill: 'none',
        stroke: ring.color,
        'stroke-width': thickness,
        'stroke-linecap': 'round',
        'stroke-dasharray': circ,
        'stroke-dashoffset': circ * (2 - ratio),
      }));
    }
  });
  svg.appendChild(g);
  return svg;
}

/* ------------------------------- bar chart ------------------------------- */

/**
 * @param {object} o
 * @param {Array<{label:string,total:number,segments?:Array<{value:number,color:string}>,color?:string,muted?:boolean}>} o.bars
 *        Given oldest-first; rendered right→left when TIME_RTL.
 * @param {number} [o.goal] draws a dashed goal line
 * @param {(n:number)=>string} [o.fmt]
 */
export function barChart({ bars, goal = null, width = 340, height = 128, color = '#38BDF8', fmt = n => String(Math.round(n)), goalLabel = 'יעד', timeRtl = TIME_RTL }) {
  const padTop = 16, padBottom = 20, padX = 6;
  const svg = root(width, height, 'chart');
  const innerH = height - padTop - padBottom;
  const n = bars.length || 1;
  const slot = (width - padX * 2) / n;
  const bw = Math.min(24, slot * 0.56);
  const rad = 5;   // squared-off bars read as an instrument, pills read as a toy

  const maxVal = Math.max(goal || 0, ...bars.map(b => b.total || 0), 1) * 1.12;
  const y = v => padTop + innerH * (1 - v / maxVal);
  const xAt = i => {
    const idx = timeRtl ? n - 1 - i : i;
    return padX + slot * idx + slot / 2;
  };

  bars.forEach((b, i) => {
    const cx = xAt(i);
    // track
    svg.appendChild(el('rect', {
      x: cx - bw / 2, y: padTop, width: bw, height: innerH,
      rx: rad, fill: 'rgba(255,255,255,.035)',
    }));
    const segs = b.segments && b.segments.length
      ? b.segments
      : [{ value: b.total || 0, color: b.color || color }];
    let acc = 0;
    const total = segs.reduce((s, x) => s + (x.value || 0), 0);
    segs.forEach((sg, si) => {
      const v = sg.value || 0;
      if (v <= 0) return;
      const y0 = y(acc + v), y1 = y(acc);
      acc += v;
      const h = Math.max(2, y1 - y0);
      const isTop = si === segs.length - 1;
      svg.appendChild(el('rect', {
        x: cx - bw / 2, y: y0, width: bw, height: h,
        rx: isTop ? Math.min(rad, h / 2) : 0,
        fill: sg.color || b.color || color,
        opacity: b.muted ? 0.4 : (0.55 + 0.45 * (si + 1) / segs.length),
      }));
    });
    if (total > 0) {
      // Put the value INSIDE the bar when there is room — above the bar it
      // collides with the dashed goal line on any day close to target.
      const barH = y(0) - y(total);
      const inside = barH > 26;
      svg.appendChild(text(fmt(total), {
        x: cx,
        y: inside ? y(total) + 13 : Math.max(11, y(total) - 5),
        'text-anchor': 'middle', 'font-size': 9.5,
        fill: inside ? 'rgba(0,0,0,.62)' : 'var(--muted)',
        'font-weight': inside ? 700 : 400,
        direction: 'ltr',
      }));
    }
    svg.appendChild(text(b.label, {
      x: cx, y: height - 6, 'text-anchor': 'middle', 'font-size': 10,
    }));
  });

  if (goal != null && goal > 0) {
    const gy = y(goal);
    svg.appendChild(el('line', {
      x1: padX, x2: width - padX, y1: gy, y2: gy,
      stroke: 'var(--faint)', 'stroke-width': 1, 'stroke-dasharray': '4 4',
    }));
    svg.appendChild(text(goalLabel, {
      x: padX + 2, y: gy - 4, 'text-anchor': 'start',
      'font-size': 9, fill: 'var(--faint)',
    }));
  }
  return svg;
}

/* ------------------------------ line chart ------------------------------- */

/**
 * @param {object} o
 * @param {Array<{points:Array<{x:number,y:number,label?:string}>,color:string,dashed?:boolean,dots?:boolean,width?:number,name?:string}>} o.series
 * @param {[number,number]} [o.xDomain]
 * @param {Array<{x:number,label:string}>} [o.xTicks]
 * @param {(n:number)=>string} [o.fmtY]
 * @param {(p:object,s:object)=>string} [o.tip] tooltip text builder
 */
export function lineChart({
  series, width = 340, height = 190, xDomain, yDomain, xTicks = [],
  fmtY = n => String(Math.round(n)), tip = null, yTickCount = 4, timeRtl = TIME_RTL,
}) {
  // the right-hand gutter is the y-axis label column (always on the right)
  const padTop = 12, padBottom = 22, padStart = 8, padEnd = 34;
  const left = padStart, right = padEnd;

  const svg = root(width, height, 'chart');
  const all = series.flatMap(s => s.points || []);
  if (!all.length) return svg;

  const xs = all.map(p => p.x), ys = all.map(p => p.y);
  const x0 = xDomain ? xDomain[0] : Math.min(...xs);
  const x1 = xDomain ? xDomain[1] : Math.max(...xs);
  let y0 = yDomain ? yDomain[0] : Math.min(...ys);
  let y1 = yDomain ? yDomain[1] : Math.max(...ys);
  if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; }
  const padY = (y1 - y0) * 0.14;
  y0 -= padY; y1 += padY;

  const innerW = width - left - right;
  const innerH = height - padTop - padBottom;
  const sx = v => {
    const t = x1 === x0 ? 0.5 : (v - x0) / (x1 - x0);
    return timeRtl ? (left + innerW * (1 - t)) : (left + innerW * t);
  };
  const sy = v => padTop + innerH * (1 - (v - y0) / (y1 - y0));

  // y grid
  for (let i = 0; i <= yTickCount; i++) {
    const v = y0 + (y1 - y0) * (i / yTickCount);
    const yy = sy(v);
    svg.appendChild(el('line', {
      x1: left, x2: left + innerW, y1: yy, y2: yy,
      stroke: 'rgba(255,255,255,.05)', 'stroke-width': 1,
    }));
    svg.appendChild(text(fmtY(v), {
      x: left + innerW + 5,
      y: yy + 3.5,
      'text-anchor': 'start',
      'font-size': 9.5, direction: 'ltr',
    }));
  }

  // x ticks
  for (const t of xTicks) {
    svg.appendChild(text(t.label, {
      x: sx(t.x), y: height - 6, 'text-anchor': 'middle', 'font-size': 9.5, direction: 'ltr',
    }));
  }

  // series
  for (const s of series) {
    const pts = (s.points || []).slice().sort((a, b) => a.x - b.x);
    if (pts.length < 1) continue;
    if (pts.length > 1) {
      const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(2)},${sy(p.y).toFixed(2)}`).join(' ');
      svg.appendChild(el('path', {
        d, fill: 'none', stroke: s.color,
        'stroke-width': s.width || 2,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        'stroke-dasharray': s.dashed ? '5 5' : null,
        opacity: s.opacity ?? 1,
      }));
    }
    if (s.dots) {
      for (const p of pts) {
        svg.appendChild(el('circle', {
          cx: sx(p.x), cy: sy(p.y), r: 3.4,
          fill: 'var(--bg)', stroke: s.color, 'stroke-width': 2,
        }));
      }
    }
  }

  /* tooltip layer */
  if (tip) {
    const tipG = el('g', { opacity: 0, 'pointer-events': 'none' });
    const tipRect = el('rect', { rx: 6, fill: 'var(--surface-3)', stroke: 'var(--line)', height: 22 });
    const tipText = text('', { 'font-size': 10.5, fill: 'var(--text)', 'text-anchor': 'middle', y: 0 });
    tipG.appendChild(tipRect); tipG.appendChild(tipText);
    svg.appendChild(tipG);

    const show = (p, s) => {
      const label = tip(p, s);
      tipText.textContent = label;
      const w = Math.max(48, label.length * 6.1 + 14);
      const cx = Math.min(width - w / 2 - 2, Math.max(w / 2 + 2, sx(p.x)));
      const cy = Math.max(14, sy(p.y) - 14);
      tipRect.setAttribute('width', w);
      tipRect.setAttribute('x', cx - w / 2);
      tipRect.setAttribute('y', cy - 17);
      tipText.setAttribute('x', cx);
      tipText.setAttribute('y', cy - 2);
      tipG.setAttribute('opacity', 1);
    };
    const hide = () => tipG.setAttribute('opacity', 0);

    for (const s of series) {
      if (!s.dots) continue;
      for (const p of s.points || []) {
        const hit = el('circle', {
          cx: sx(p.x), cy: sy(p.y), r: 14,
          fill: 'transparent', style: 'cursor:pointer',
        });
        hit.addEventListener('pointerdown', ev => { ev.stopPropagation(); show(p, s); });
        svg.appendChild(hit);
      }
    }
    svg.addEventListener('pointerleave', hide);
    document.addEventListener('pointerdown', ev => { if (!svg.contains(ev.target)) hide(); }, { passive: true });
  }

  return svg;
}

/* ------------------------------ sparkline -------------------------------- */

export function sparkline({ points, width = 96, height = 30, color = '#34D399', timeRtl = TIME_RTL }) {
  const svg = root(width, height, 'chart');
  const pts = (points || []).filter(p => Number.isFinite(p.y));
  if (pts.length < 2) return svg;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 1e-6) { y0 -= 0.5; y1 += 0.5; }
  const sx = v => {
    const t = x1 === x0 ? 0.5 : (v - x0) / (x1 - x0);
    return timeRtl ? width - 2 - (width - 4) * t : 2 + (width - 4) * t;
  };
  const sy = v => height - 3 - (height - 6) * ((v - y0) / (y1 - y0));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  svg.appendChild(el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const last = pts[pts.length - 1];
  svg.appendChild(el('circle', { cx: sx(last.x), cy: sy(last.y), r: 2.6, fill: color }));
  return svg;
}
