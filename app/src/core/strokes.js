/* =============== SKETCH INK: STROKES AND TEXT ==================
   Ink from the Sketch window: freehand strokes (pen, marker) and text.
   Everything is vector, in world units (mm), so it scales with zoom like
   ink on paper and survives export, undo and reload exactly.

   Ink is free: the solver, dimensions, snapping and the Fill tool all
   ignore it. It belongs to a layer like geometry does (visible, opacity,
   order, delete) and is drawn on top of that layer's shapes.

   Saved form (one list, `sketch.strokes`, in drawing order):
     stroke { id, layerId, kind: 'pen' | 'marker', color, opacity, width, dash?, traces?, pts: [x0, y0, x1, y1, …] }
            (traces: a point's traced path, app/locus.js)
     text   { id, layerId, kind: 'text', color, opacity, size, text, bold?, box?, angle?, pts: [x, y] }
     arrow  { id, layerId, kind: 'arrow', color, opacity, width, tips?, head?, dash?, at?, pts: [tail, tip] }
            (core/arrows.js)
     image  { id, layerId, kind: 'image', image, opacity, pts: [topLeft, topRight, bottomLeft] }
            (core/images.js; the picture's data is in project.images)
     shape  { id, layerId, kind: 'shape', shape, color, opacity, width, fill?, dash?,
              pts: [topLeft, topRight, bottomLeft] }  (core/shapes.js)
   plus, on any item:
     group  'g12'          items with the same group select and move together
     link   { to, t?, f }  follows a point / line / circle / arc (core/ink-links.js)
   `width` and `size` are in world units; `pts` is a flat list of
   coordinates. A text's point is the top-left corner of its first line;
   `size` is the letter height (font size), lines are 1.25 × size apart.
   `angle` (radians, counter-clockwise) turns a text about that corner.

   Text box: `box: { color, border? }` draws an opaque rounded box behind
   the text (padding 0.35 × size), so a label stays readable over lines
   and fills. `color` is a hex colour or 'paper' (the canvas colour: white
   on the light theme, dark on the dark one, or the background colour set
   with the Fill tool), so the default box masks what's behind it in both
   themes. `border` outlines the box in the text colour.
   ============================================================ */

import { ARROW_HEADS, ARROW_TIPS, cleanAttach } from './arrows.js';
import { imageCorners, imageHit, isImage } from './images.js';
import { OPEN_SHAPES, SHAPE_FILLS, SHAPE_IDS, isShape, shapeCorners, shapeHit } from './shapes.js';

export const STROKE_KINDS = ['pen', 'marker'];
export const INK_KINDS = ['pen', 'marker', 'arrow', 'text', 'image', 'shape'];

/** Font used for text, on the canvas and in the inline editor. */
export const TEXT_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const TEXT_LINE = 1.25;
export const TEXT_MAX = 2000;
/** Box padding around a text, in multiples of its size. */
export const BOX_PAD = 0.35;
export const PAPER = 'paper';
/** Box colours offered in the UI: paper, then light tints. */
export const BOX_COLORS = [PAPER, '#fff3b0', '#dbeafe', '#dcfce7', '#fde2e4', '#ede9fe'];

const round = (v) => Math.round(v * 1000) / 1000;
const isHex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

export const isText = (item) => !!item && item.kind === 'text';

/** CSS font for a text item at `px` pixels. */
export function textFont(px, bold) {
  return `${bold ? '600 ' : ''}${px}px ${TEXT_FONT}`;
}

/** Saved form of a stroke or a text. */
export function strokeToJSON(s) {
  const o = {
    id: s.id, layerId: s.layerId, kind: s.kind, color: s.color, opacity: s.opacity,
  };
  if (isText(s)) {
    o.size = s.size;
    o.text = s.text;
    if (s.bold) o.bold = true;
    if (s.angle) o.angle = s.angle;
    if (s.box) o.box = s.box.border ? { color: s.box.color, border: true } : { color: s.box.color };
  } else if (isImage(s)) o.image = s.image;
  else o.width = s.width;
  if (isShape(s)) {
    o.shape = s.shape;
    if (s.fill && s.fill !== 'none') o.fill = s.fill;
    if (s.dash) o.dash = true;
  }
  if (s.kind === 'arrow') {
    if (s.tips && s.tips !== 'end') o.tips = s.tips;
    if (s.head && s.head !== 'filled') o.head = s.head;
    if (s.dash) o.dash = true;
    // Attached ends are saved at full precision: they sit exactly on the shape.
    if (s.at && (s.at[0] || s.at[1])) o.at = [cleanAttach(s.at[0]), cleanAttach(s.at[1])];
  }
  // Attached arrow ends and pictures (whose corners must stay square
  // through many turns) are saved at full precision.
  o.pts = s.points.flatMap(p => (s.at || isImage(s) || isShape(s) ? [p.x, p.y] : [round(p.x), round(p.y)]));
  if (s.group) o.group = s.group;
  if (s.link) o.link = linkToJSON(s.link);
  if (STROKE_KINDS.includes(s.kind)) {
    if (s.dash) o.dash = true;
    if (s.traces) o.traces = tracesToJSON(s.traces);
  }
  return o;
}

/* A traced path (app/locus.js): the point it traces and the state it
   was traced from. */
function tracesToJSON(t) {
  const o = { point: t.point, fp: t.fp };
  if (t.tol > 0) o.tol = t.tol;
  if (t.closed) o.closed = true;
  if (Array.isArray(t.ends) && t.ends.length) o.ends = t.ends.slice(0, 2);
  if (t.sweep) o.sweep = { ...t.sweep };            // a path swept by a variable (core/trace.js)
  return o;
}
function reviveTraces(t) {
  if (!t || typeof t !== 'object' || typeof t.point !== 'string') return null;
  const o = { point: t.point, fp: typeof t.fp === 'string' ? t.fp : '', closed: !!t.closed };
  const tol = Number(t.tol);
  if (Number.isFinite(tol) && tol > 0) o.tol = tol;
  if (Array.isArray(t.ends)) o.ends = t.ends.filter(e => typeof e === 'string').slice(0, 2);
  const sw = t.sweep;
  if (sw && typeof sw === 'object' && typeof sw.variable === 'string' && Number.isFinite(+sw.from) && Number.isFinite(+sw.to)) {
    o.sweep = { variable: sw.variable, from: +sw.from, to: +sw.to, steps: Number.isInteger(+sw.steps) && +sw.steps > 1 ? +sw.steps : 60 };
  }
  return o;
}

function linkToJSON(l) {
  // Full precision: the frame must match the anchor exactly after a reload,
  // or the ink would creep on every undo.
  const o = { to: l.to, f: l.f.slice() };
  if (Number.isFinite(l.t)) o.t = l.t;
  return o;
}

function reviveLink(l) {
  if (!l || typeof l !== 'object' || typeof l.to !== 'string' || !Array.isArray(l.f) || l.f.length !== 5) return null;
  const f = l.f.map(Number);
  if (!f.every(Number.isFinite) || !(f[4] > 0)) return null;
  const o = { to: l.to, f };
  if (Number.isFinite(Number(l.t))) o.t = Math.min(1, Math.max(0, Number(l.t)));
  return o;
}

/** Stroke or text from a file, or null when it isn't usable. */
export function reviveStroke(o) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.pts) || o.pts.length < 2) return null;
  const points = [];
  for (let i = 0; i + 1 < o.pts.length; i += 2) {
    const x = Number(o.pts[i]), y = Number(o.pts[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
  }
  if (!points.length) return null;
  const opacity = Number(o.opacity);
  const base = {
    id: typeof o.id === 'string' ? o.id : null,
    layerId: typeof o.layerId === 'string' ? o.layerId : null,
    color: isHex(o.color) ? o.color : '#111418',
    opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0.02, opacity)) : 1,
  };
  if (typeof o.group === 'string' && o.group) base.group = o.group;
  const link = reviveLink(o.link);
  if (link) base.link = link;
  if (o.kind === 'text') {
    const text = typeof o.text === 'string' ? o.text.slice(0, TEXT_MAX) : '';
    const size = Number(o.size);
    if (!text.trim()) return null;
    const t = { ...base, kind: 'text', text, size: Number.isFinite(size) && size > 0 ? size : 5, bold: !!o.bold, points: [points[0]] };
    const box = cleanBox(o.box);
    if (box) t.box = box;
    const angle = Number(o.angle);
    if (Number.isFinite(angle) && angle) t.angle = angle;
    return t;
  }
  if (o.kind === 'image') {
    if (points.length < 3 || typeof o.image !== 'string' || !/^im[a-z0-9]+$/.test(o.image)) return null;
    return { ...base, kind: 'image', image: o.image, points: points.slice(0, 3) };
  }
  const width = Number(o.width);
  if (o.kind === 'shape') {
    if (points.length < 3) return null;
    const sh = {
      ...base, kind: 'shape', shape: SHAPE_IDS.includes(o.shape) ? o.shape : 'rect',
      width: Number.isFinite(width) && width > 0 ? width : 1, points: points.slice(0, 3),
    };
    if (SHAPE_FILLS.includes(o.fill) && o.fill !== 'none') sh.fill = o.fill;
    if (width === 0 && sh.fill && !OPEN_SHAPES.has(sh.shape)) sh.width = 0;     // filled, no outline
    if (o.dash) sh.dash = true;
    return sh;
  }
  if (o.kind === 'arrow') {
    if (points.length < 2) return null;
    const a = {
      ...base, kind: 'arrow', width: Number.isFinite(width) && width > 0 ? width : 1,
      points: [points[0], points[points.length - 1]],
    };
    if (ARROW_TIPS.includes(o.tips) && o.tips !== 'end') a.tips = o.tips;
    if (ARROW_HEADS.includes(o.head) && o.head !== 'filled') a.head = o.head;
    if (o.dash) a.dash = true;
    if (Array.isArray(o.at)) {
      const at = [cleanAttach(o.at[0]), cleanAttach(o.at[1])];
      if (at[0] || at[1]) a.at = at;
    }
    return a;
  }
  const st = {
    ...base,
    kind: STROKE_KINDS.includes(o.kind) ? o.kind : 'pen',
    width: Number.isFinite(width) && width > 0 ? width : 1,
    points,
  };
  if (o.dash) st.dash = true;
  const traces = reviveTraces(o.traces);
  if (traces) st.traces = traces;
  return st;
}

/** A usable text box, or null. */
export function cleanBox(b) {
  if (!b || typeof b !== 'object') return null;
  const color = b.color === PAPER || isHex(b.color) ? b.color : PAPER;
  return b.border ? { color, border: true } : { color };
}

/** Ramer–Douglas–Peucker: drops points closer than `tol` to the line
 *  through their neighbours. Keeps the first and last point. */
export function simplifyPoints(points, tol) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = points[a], B = points[b];
    const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
    let worst = -1, worstD = tol;
    for (let i = a + 1; i < b; i++) {
      const P = points[i];
      let d;
      if (L2 < 1e-18) d = Math.hypot(P.x - A.x, P.y - A.y);
      else {
        const t = Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2));
        d = Math.hypot(P.x - A.x - t * dx, P.y - A.y - t * dy);
      }
      if (d > worstD) { worst = i; worstD = d; }
    }
    if (worst >= 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** Distance from p to the stroke's centre line. */
export function distanceToStroke(stroke, p) {
  const pts = stroke.points;
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const A = pts[i - 1], B = pts[i];
    const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
    const t = L2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - A.x) * dx + (p.y - A.y) * dy) / L2));
    const d = Math.hypot(p.x - A.x - t * dx, p.y - A.y - t * dy);
    if (d < best) best = d;
  }
  return best;
}

/** True when a circle of radius r at p touches the stroke's ink. */
export function strokeHit(stroke, p, r) {
  if (isImage(stroke)) return imageHit(stroke, p, r);
  if (isShape(stroke)) return shapeHit(stroke, p, r);
  // An arrow's head is wider than its line.
  const reach = stroke.kind === 'arrow' ? stroke.width * 1.8 : stroke.width / 2;
  return distanceToStroke(stroke, p) <= r + reach;
}

/* ---- Text measuring ----
   Widths are measured once per line and font weight at 100 px with a
   canvas context (the browser), in "em" (multiples of the font size), so
   bounds don't depend on zoom. Without a canvas (unit tests) an average
   glyph width is used. */
let measureCtx;
const widthCache = new Map();
function measureEm(line, bold) {
  const key = (bold ? 'b' : 'r') + line;
  let w = widthCache.get(key);
  if (w != null) return w;
  if (measureCtx === undefined) {
    measureCtx = null;
    try {
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4)
        : (typeof document !== 'undefined' ? document.createElement('canvas') : null);
      measureCtx = c ? c.getContext('2d') : null;
    } catch { measureCtx = null; }
  }
  if (measureCtx) {
    measureCtx.font = textFont(100, bold);
    w = measureCtx.measureText(line).width / 100;
  } else w = line.length * (bold ? 0.6 : 0.56);
  if (widthCache.size > 4000) widthCache.clear();
  widthCache.set(key, w);
  return w;
}

/* ---- Formulas in text (core/text-fields.js) ----
   The editor (App) installs a resolver that turns {D3} into its value;
   textLines() returns what is shown, so drawing, bounds, hit tests and
   exports all use the shown text. `_raw` on an item (the inline editor
   measuring what is typed) skips it. */
let textResolver = null;
export function setTextResolver(fn) { textResolver = typeof fn === 'function' ? fn : null; }
export function getTextResolver() { return textResolver; }

/** The lines a text shows (formulas replaced by their values). */
export function textLines(item) {
  let t = String(item.text ?? '');
  if (textResolver && !item._raw && t.includes('{')) t = textResolver(t);
  return t.split('\n');
}

/** Width and height of a text, in world units. */
export function textBox(item) {
  const lines = textLines(item);
  const w = Math.max(0.3, ...lines.map(l => measureEm(l, item.bold))) * item.size;
  return { w, h: lines.length * item.size * TEXT_LINE };
}

/* ---- Text frame ----
   A text may be turned by `angle` (radians, counter-clockwise, about its
   top-left point). In its own frame x runs along the first line and y
   runs down the lines; `u` and `d` are those directions in world units. */
export function textAxes(item) {
  const a = item.angle || 0, c = Math.cos(a), s = Math.sin(a);
  return { u: { x: c, y: s }, d: { x: s, y: -c } };
}

/** The four world corners of a text's box (with its box padding when
 *  `withBox` and it has a box), clockwise from the top-left. */
export function textCorners(item, withBox = true) {
  const p = item.points[0], b = textBox(item), { u, d } = textAxes(item);
  const m = withBox && item.box ? item.size * BOX_PAD : 0;
  const at = (x, y) => ({ x: p.x + u.x * x + d.x * y, y: p.y + u.y * x + d.y * y });
  return [at(-m, -m), at(b.w + m, -m), at(b.w + m, b.h + m), at(-m, b.h + m)];
}

/** Middle of a text's letters, in world units. */
export function textCenter(item) {
  const p = item.points[0], b = textBox(item), { u, d } = textAxes(item);
  return { x: p.x + u.x * b.w / 2 + d.x * b.h / 2, y: p.y + u.y * b.w / 2 + d.y * b.h / 2 };
}

/** Moves a text so the middle of its letters is at c. */
export function placeTextCenter(item, c) {
  const b = textBox(item), { u, d } = textAxes(item);
  item.points = [{ x: c.x - u.x * b.w / 2 - d.x * b.h / 2, y: c.y - u.y * b.w / 2 - d.y * b.h / 2 }];
}

const aabb = (pts) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
};

/** World box of a text's letters (without its box). */
export function textBounds(item) { return aabb(textCorners(item, false)); }

/** World bounding box of a stroke (with its width) or a text (with its
 *  box, when it has one). */
export function inkBounds(item) {
  if (isText(item)) return aabb(textCorners(item, true));
  if (isImage(item)) return aabb(imageCorners(item));
  if (isShape(item)) {
    const b = aabb(shapeCorners(item)), h = (item.width || 0) / 2;
    return { minX: b.minX - h, minY: b.minY - h, maxX: b.maxX + h, maxY: b.maxY + h };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of item.points) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  const h = (item.width || 0) * (item.kind === 'arrow' ? 1.8 : 0.5);
  return { minX: minX - h, minY: minY - h, maxX: maxX + h, maxY: maxY + h };
}

/** Bounding box of several ink items, or null. */
export function unionBounds(items) {
  let b = null;
  for (const it of items) {
    const k = inkBounds(it);
    if (!b) b = { ...k };
    else { b.minX = Math.min(b.minX, k.minX); b.minY = Math.min(b.minY, k.minY); b.maxX = Math.max(b.maxX, k.maxX); b.maxY = Math.max(b.maxY, k.maxY); }
  }
  return b;
}

/** True when a circle of radius r at p touches the item: a stroke's ink,
 *  or anywhere in a text's box. */
export function inkHit(item, p, r) {
  if (!isText(item)) return strokeHit(item, p, r);
  // In the text's own frame, so a turned text is hit on its letters only.
  const o = item.points[0], b = textBox(item), { u, d } = textAxes(item);
  const m = (item.box ? item.size * BOX_PAD : 0) + r;
  const qx = p.x - o.x, qy = p.y - o.y;
  const x = qx * u.x + qy * u.y, y = qx * d.x + qy * d.y;
  return x >= -m && x <= b.w + m && y >= -m && y <= b.h + m;
}

/** True when the item lies entirely inside the world box. */
export function inkInBox(item, x0, y0, x1, y1) {
  if (isText(item)) return textCorners(item).every(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
  if (isShape(item)) return shapeCorners(item).every(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
  if (isImage(item)) return imageCorners(item).every(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
  return item.points.every(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
}
