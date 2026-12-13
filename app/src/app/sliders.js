/* =============== VARIABLE SLIDERS ON THE SKETCH =================
   A global variable can show a slider on the drawing: the Equations
   window's ⊸ button on its row adds (or removes) it. It sits at a spot
   of the drawing (it pans and zooms with it) at a constant screen size:

       [ h ]──────●────────[ 50 mm ]

   - drag the knob, or press on the track, to set the value: the sketch
     (and its traced paths) follow live; release = one undo step;
     the value snaps to the slider's step, Shift for a tenth of it;
   - click the value to type one (units and the range aren't enforced
     when typed: the range only bounds the slider);
   - drag the name to move the slider; click it to select it: Properties
     then shows its label, unit, length and range (min, max, step) and
     Remove slider; arrow keys nudge it by a step (Shift: a tenth,
     Home / End: min / max); Delete removes it (the variable stays).
   The unit is worked out from what the variable drives (° for an angle,
   the sketch's unit for a length, none for a plain number) unless the
   slider names one.
   A variable set by a formula (=width/2) shows its value, greyed: there
   is nothing to slide. Saved with the variable:

       variable { name, expr, slider?: { x, y, min, max, step, jump?,
                                         label?, unit?, size? } }
       unit: absent = automatic, '' = none, else the text shown;
       size: 'short' | 'long' (absent = medium).

   Exports draw it as a static bar with "name = value unit".
   ============================================================ */

const H = 30, VALUE_W = 74, PAD = 12;
export const SLIDER_SIZES = { short: 176, medium: 236, long: 340 };
const NAME_MIN = 46, NAME_MAX = 132;
const sliderWidth = (sl) => SLIDER_SIZES[sl?.size] || SLIDER_SIZES.medium;
const W = SLIDER_SIZES.medium;

/** Does expression `expr` use the name `name`? */
const uses = (expr, name) => typeof expr === 'string' && new RegExp(`(^|[^A-Za-z0-9_])${name}($|[^A-Za-z0-9_])`).test(expr);
const ANGLE_KINDS = new Set(['angle', 'directedAngle', 'axisAngle']);
const DIM_KINDS = new Set(['distance', 'pointLineDistance', 'radius', 'curveDistance', 'offsetDistance']);

/** What a variable measures, from what uses it: 'angle', 'length' or
 *  'number' (used, but by no dimension), or null (used by nothing). Follows
 *  other variables that use it (h = w / 2 makes w a length if h is one). */
export function variableKind(project, name, seen = new Set()) {
  if (seen.has(name)) return null;
  seen.add(name);
  let kind = null;
  for (const s of project.sketches || []) {
    for (const c of s.constraints || []) {
      if (c.expr && !c.driven && uses(c.expr, name)) {
        if (ANGLE_KINDS.has(c.kind)) return 'angle';
        kind = DIM_KINDS.has(c.kind) ? 'length' : (kind || 'number');
      } else if (typeof c.t === 'string' && uses(c.t, name)) kind = kind || 'number';
    }
    for (const e of s.entities || []) {
      if (['xExpr', 'yExpr', 'x', 'y'].some(k => typeof e[k] === 'string' && uses(e[k], name))) kind = kind || 'number';
    }
  }
  for (const v of project.variables || []) {
    if (v.name === name || !uses(v.expr, name)) continue;
    const k = variableKind(project, v.name, seen);
    if (k === 'angle') return 'angle';
    if (k === 'length') kind = 'length';
    else if (k && !kind) kind = k;
  }
  return kind;
}

/** The unit a slider shows: its own, else the one worked out. */
export function sliderUnit(project, v) {
  const u = v.slider?.unit;
  if (typeof u === 'string') return u;
  const k = variableKind(project, v.name);
  return k === 'angle' ? '°' : k === 'number' ? '' : (project.units || '');
}
const withUnit = (txt, unit) => !unit ? txt : unit === '°' || unit === '%' ? txt + unit : txt + ' ' + unit;
const PLAIN = /^\s*-?\d+(?:\.\d+)?(?:e-?\d+)?\s*$/i;

/** A round step near `range / 100`: 1, 2 or 5 × 10ⁿ. */
function niceStep(range) {
  const raw = Math.max(Math.abs(range) / 100, 1e-9);
  const p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  return Number(((m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p).toPrecision(3));
}
/** A round number at or above `v` (1, 2, 5 × 10ⁿ). */
function niceCeil(v) {
  if (!(v > 0)) return 10;
  const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
/** Default range for a value: 0 .. 2×, rounded (symmetric for negatives). */
export function defaultRange(v) {
  if (!Number.isFinite(v) || v === 0) return { min: 0, max: 10, step: 0.1 };
  const top = niceCeil(Math.abs(v) * 2);
  const min = v > 0 ? 0 : -top, max = v > 0 ? top : top;
  return { min, max, step: niceStep(max - min) };
}
const fmt = (v, step) => {
  const d = Math.max(0, Math.min(6, -Math.floor(Math.log10(step || 1))));
  return Number(v.toFixed(d)).toString();
};

export class SlidersMixin {
  /** Variables showing a slider. */
  _sliderVars() { return (this.project.variables || []).filter(v => v.slider); }

  /** Adds a slider for `v` in the middle of the view (selected), or removes it. */
  toggleVariableSlider(v) {
    if (!v) return;
    if (v.slider) { delete v.slider; if (this._sliderSel === v.name) this._sliderSel = null; }
    else {
      const view = this.view, spot = this._freeSliderSpot(), c = view.screenToWorld(spot);
      const val = Number.isFinite(v.value) ? v.value : Number(v.expr);
      v.slider = { x: c.x, y: c.y, ...defaultRange(val) };
      if (Number.isFinite(val)) { v.slider.min = Math.min(v.slider.min, val); v.slider.max = Math.max(v.slider.max, val); }
      this.clearSelection();
      this._sliderSel = v.name;
    }
    this.commit();
    this.refreshUI();
    this.requestRender();
  }

  /** Where a new slider goes: the first spot of the view (top middle
   *  first) that no open window and no other slider covers. */
  _freeSliderSpot() {
    const view = this.view, cr = this.canvas.getBoundingClientRect();
    const blocks = [...document.querySelectorAll('.fwin')].filter(w => !w.hidden && w.offsetParent)
      .map(w => { const r = w.getBoundingClientRect(); return { x0: r.left - cr.left - 8, y0: r.top - cr.top - 8, x1: r.right - cr.left + 8, y1: r.bottom - cr.top + 8 }; });
    for (const v of this._sliderVars()) { const b = this._sliderBox(v); blocks.push({ x0: b.x - 8, y0: b.y - 8, x1: b.x + b.w + 8, y1: b.y + b.h + 8 }); }
    const free = (x, y) => x >= 8 && y >= 8 && x + W <= view.cssW - 8 && y + H <= view.cssH - 8
      && !blocks.some(k => x < k.x1 && x + W > k.x0 && y < k.y1 && y + H > k.y0);
    for (const fy of [0.12, 0.24, 0.36, 0.5, 0.64, 0.78, 0.9]) {
      for (const fx of [0.5, 0.32, 0.68, 0.16, 0.84]) {
        const x = view.cssW * fx - W / 2, y = view.cssH * fy - H / 2;
        if (free(x, y)) return { x, y };
      }
    }
    return { x: view.cssW / 2 - W / 2, y: view.cssH * 0.12 };
  }

  /** Arrow keys on the selected slider: one step (Shift: a tenth);
   *  Home / End: its min / max. @returns {boolean} whether it was used */
  nudgeSlider(ev) {
    const v = (this.project.variables || []).find(x => x.name === this._sliderSel && x.slider);
    if (!v || !PLAIN.test(v.expr || '')) return false;
    const sl = v.slider, step = (sl.step > 0 ? sl.step : niceStep(sl.max - sl.min)) * (ev.shiftKey ? 0.1 : 1);
    const cur = Number(v.expr);
    let val;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') val = cur + step;
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') val = cur - step;
    else if (ev.key === 'Home') val = sl.min;
    else if (ev.key === 'End') val = sl.max;
    else return false;
    val = Math.max(sl.min, Math.min(sl.max, Number((Math.round(val / step) * step).toFixed(10))));
    ev.preventDefault?.();
    this._setSliderValue(v, val, false);
    clearTimeout(this._nudgeCommit);
    this._nudgeCommit = setTimeout(() => { this.commit(); this.refreshUI(); this._refreshEquationsPanel?.(); this._autoUpdatePaths?.(); }, 400);   // a run of presses = one undo step
    return true;
  }

  /** World box of each slider at a zoom (they keep their screen size). */
  _sliderWorldBoxes(zoom) {
    return this._sliderVars().map(v => {
      const drawn = (this._sliderRects || []).find(r => r.v === v);
      const w = drawn ? drawn.b.w : sliderWidth(v.slider);
      const dy = (drawn?.dy || 0) / zoom;
      return { minX: v.slider.x, maxX: v.slider.x + w / zoom, minY: v.slider.y - dy - H / zoom, maxY: v.slider.y - dy };
    });
  }

  removeSlider(name) {
    const v = (this.project.variables || []).find(x => x.name === name && x.slider);
    if (!v) return false;
    delete v.slider;
    this._sliderSel = null;
    this.commit(); this.refreshUI(); this.requestRender();
    return true;
  }

  /** Layout of a slider on screen. */
  _sliderBox(v) {
    const drawn = (this._sliderRects || []).find(r => r.v === v);
    if (drawn) {                                  // where it was drawn (moved below another if they met)
      const at = this.view.worldToScreen({ x: v.slider.x, y: v.slider.y });
      return sliderBox(this.view, v, drawn.b.nameW, { x: at.x, y: at.y + (drawn.dy || 0) });
    }
    return sliderBox(this.view, v);
  }

  /** Draws every slider on the canvas (exports: drawSliderBars). */
  _drawSliders() {
    this._sliderRects = drawSliderBars(this.renderer, this.view, this.project, { selected: this._sliderSel });
  }

  /** What part of a slider is under a screen point. */
  _sliderHit(sx, sy) {
    const pad = (this._inputScale || 1) > 1 ? 10 : 2;
    for (let i = (this._sliderRects || []).length - 1; i >= 0; i--) {
      const { v, b, free } = this._sliderRects[i];
      if (sx < b.x - pad || sx > b.x + b.w + pad || sy < b.y - pad || sy > b.y + b.h + pad) continue;
      const part = sx < b.x + b.nameW ? 'name' : sx > b.x + b.w - VALUE_W ? 'value' : 'track';
      return { v, b, free, part };
    }
    return null;
  }

  /** Value at a screen x on a slider's track, on its step. */
  _sliderValueAt(v, b, sx, fine) {
    const sl = v.slider, t = Math.max(0, Math.min(1, (sx - b.track.x0) / ((b.track.x1 - b.track.x0) || 1)));
    const step = (sl.step > 0 ? sl.step : niceStep(sl.max - sl.min)) * (fine ? 0.1 : 1);
    const raw = sl.min + t * (sl.max - sl.min);
    return Number((Math.round(raw / step) * step).toFixed(10));
  }

  /** Sets a slider's variable while dragging (live) or on release. */
  _setSliderValue(v, val, final) {
    // A slider with a jump limit moves at most that much per solve: a far
    // value (a press on the track) is reached in steps.
    const jump = v.slider.jump > 0 ? v.slider.jump : 0;
    const from = Number(v.expr);
    if (jump && Number.isFinite(from) && Math.abs(val - from) > jump) {
      const n = Math.min(200, Math.ceil(Math.abs(val - from) / jump));
      for (let k = 1; k < n; k++) { v.expr = String(from + (val - from) * k / n); this._applyEquations(); this._solveAllLayers(); }
    }
    v.expr = fmt(val, (v.slider.step || 1) / 10);
    this._applyEquations();
    this._solveAllLayers();
    if (final) { this.commit(); this._refreshEquationsPanel?.(); }
    else { this._autoUpdatePaths?.({ live: true }); this._updateEquationValues?.(); }
    this.requestRender();
  }

  /** Pointer down on the canvas: a slider takes it. @returns {boolean} */
  _sliderPointerDown(ev, screen) {
    if (ev.button !== 0 || this._valueInput) return false;
    const hit = this._sliderHit(screen.x, screen.y);
    if (!hit) return false;
    ev.preventDefault?.();
    const { v } = hit;
    const r = this.canvas.getBoundingClientRect();
    const local = (e) => ({ x: e.clientX - r.left, y: e.clientY - r.top });
    const start = local(ev);
    let moved = false;
    const v0 = v.expr;
    const finish = (e, cancel) => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancelEv, true);
      window.removeEventListener('keydown', key, true);
      document.body.classList.remove('scrubbing');
      if (hit.part === 'track' && hit.free) {
        if (cancel) { v.expr = v0; this._applyEquations(); this._solveAllLayers(); this._autoUpdatePaths?.(); this.requestRender(); this._refreshEquationsPanel?.(); }
        else if (v.expr !== v0) this._setSliderValue(v, Number(v.expr), true);
      } else if (hit.part === 'name') {
        if (moved && !cancel) this.commit();
        else if (!moved) { this.clearSelection(); this._sliderSel = v.name; this.refreshUI(); this.requestRender(); }
      } else if (hit.part === 'value' && !moved && !cancel) this._typeSliderValue(v);
    };
    const move = (e) => {
      const p = local(e);
      if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < 3 && hit.part !== 'track') return;
      moved = true;
      if (hit.part === 'track' && hit.free) {
        const b = this._sliderBox(v);
        this._setSliderValue(v, this._sliderValueAt(v, b, p.x, e.shiftKey), false);
      } else if (hit.part === 'name') {
        const w0 = this.view.screenToWorld(start), w1 = this.view.screenToWorld(p);
        v.slider.x = hit.sx0 + (w1.x - w0.x); v.slider.y = hit.sy0 + (w1.y - w0.y);
        this.requestRender();
      }
    };
    hit.sx0 = v.slider.x; hit.sy0 = v.slider.y;
    const up = (e) => finish(e, false);
    const cancelEv = (e) => finish(e, true);
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(e, true); } };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancelEv, true);
    window.addEventListener('keydown', key, true);
    if (hit.part === 'track' && hit.free) {
      document.body.classList.add('scrubbing');
      moved = true;
      this._setSliderValue(v, this._sliderValueAt(v, hit.b, start.x, ev.shiftKey), false);   // press on the track: jump there
    }
    return true;
  }

  /** Click on a slider's value: type one (or an =formula). */
  _typeSliderValue(v) {
    const b = this._sliderBox(v);
    this.openValueInput({ x: b.value.x + b.value.w / 2, y: b.y + b.h / 2 }, v.expr, (text) => {
      const t = String(text).trim().replace(/^=\s*/, '');
      if (!t) return 'Type a value';
      v.expr = t;                                // a formula is checked by the Equations solver
      this._applyEquations(); this._solveAllLayers();
      this.commit(); this.refreshUI(); this._refreshEquationsPanel?.(); this.requestRender();
      return null;
    }, () => {}, { selfName: v.name });
  }

  /** Properties for the selected slider (HTML), or '' when none. */
  _sliderSectionHTML() {
    const v = (this.project.variables || []).find(x => x.name === this._sliderSel && x.slider);
    if (!v) { this._sliderSel = null; return ''; }
    const sl = v.slider, esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const val = Number.isFinite(v.value) ? v.value : Number(v.expr);
    const unit = sliderUnit(this.project, v);
    const k = variableKind(this.project, v.name);
    const auto = k === 'angle' ? '°' : k === 'number' ? 'none' : this.project.units;
    const mode = typeof sl.unit !== 'string' ? 'auto' : sl.unit === '' ? 'none' : sl.unit === '°' ? 'deg' : sl.unit === '%' ? 'pct' : sl.unit === this.project.units ? 'len' : 'custom';
    const opt = (val, label) => `<option value="${val}"${mode === val ? ' selected' : ''}>${esc(label)}</option>`;
    const size = sl.size === 'short' || sl.size === 'long' ? sl.size : 'medium';
    return `<div class="ps-head"><span class="ps-glyph">⊸</span><span class="ps-title"><strong>Slider</strong><span class="ps-id">${esc(v.name)} = ${esc(Number.isFinite(val) ? withUnit(fmt(val, sl.step / 10), unit) : v.expr)}</span></span></div>
      <div class="prop-row"><label>label</label><input type="text" data-slider-text="label" maxlength="40" placeholder="${esc(v.name)}" value="${esc(sl.label || '')}"></div>
      <div class="prop-row"><label>unit</label><select data-slider-unit>
        ${opt('auto', `Automatic (${auto})`)}${opt('len', `Length (${this.project.units})`)}${opt('deg', 'Angle (°)')}${opt('pct', 'Percent (%)')}${opt('none', 'None')}${opt('custom', 'Other…')}
      </select></div>
      ${mode === 'custom' ? `<div class="prop-row"><label></label><input type="text" data-slider-text="unit" maxlength="12" placeholder="rpm, N, s…" value="${esc(sl.unit)}"></div>` : ''}
      <div class="prop-row"><label>length</label><select data-slider-size>
        ${['short', 'medium', 'long'].map(z => `<option value="${z}"${size === z ? ' selected' : ''}>${z[0].toUpperCase() + z.slice(1)}</option>`).join('')}
      </select></div>
      <div class="prop-row"><label>min</label><input type="number" step="any" data-slider="min" value="${sl.min}"></div>
      <div class="prop-row"><label>max</label><input type="number" step="any" data-slider="max" value="${sl.max}"></div>
      <div class="prop-row"><label>step</label><input type="number" step="any" min="0" data-slider="step" value="${sl.step}"></div>
      ${PLAIN.test(v.expr || '') ? '' : '<div class="hint">This variable is set by a formula: the slider only shows its value. Give it a plain number in the Equations window to slide it.</div>'}
      <div class="hint">Drag the knob (Shift: finer) or use the arrow keys, click the value to type one, drag the label to move the slider. The unit is only shown: the value keeps the unit the variable is used in. It shows in exports as a label.</div>
      <button class="rel-btn danger full" data-slider-remove>Remove slider</button>`;
  }
  _bindSliderSection(body) {
    const v = (this.project.variables || []).find(x => x.name === this._sliderSel && x.slider);
    if (!v) return;
    const done = () => { this.commit(); this.refreshUI(); this.requestRender(); };
    body.querySelectorAll('input[data-slider]').forEach(inp => inp.addEventListener('change', () => {
      const k = inp.dataset.slider, n = Number(inp.value);
      if (!Number.isFinite(n) || (k === 'step' && !(n > 0))) { inp.classList.add('bad'); return; }
      v.slider[k] = n;
      if (v.slider.min > v.slider.max) [v.slider.min, v.slider.max] = [v.slider.max, v.slider.min];
      done();
    }));
    body.querySelectorAll('input[data-slider-text]').forEach(inp => {
      inp.addEventListener('keydown', (e) => e.stopPropagation());
      inp.addEventListener('input', () => {          // live on the canvas
        const t = inp.value.trim();
        if (inp.dataset.sliderText === 'label') { if (t) v.slider.label = t; else delete v.slider.label; }
        else v.slider.unit = t;
        this.requestRender();
      });
      inp.addEventListener('change', done);
    });
    body.querySelector('select[data-slider-unit]')?.addEventListener('change', (e) => {
      const m = e.target.value;
      if (m === 'auto') delete v.slider.unit;
      else v.slider.unit = { len: this.project.units, deg: '°', pct: '%', none: '' }[m] ?? (typeof v.slider.unit === 'string' && !['', '°', '%', this.project.units].includes(v.slider.unit) ? v.slider.unit : '');
      if (m === 'custom') v.slider.unit = typeof v.slider.unit === 'string' && v.slider.unit !== '' ? v.slider.unit : 'unit';
      done();
      if (m === 'custom') setTimeout(() => { const i = document.querySelector('input[data-slider-text="unit"]'); i?.focus(); i?.select(); });
    });
    body.querySelector('select[data-slider-size]')?.addEventListener('change', (e) => {
      if (e.target.value === 'medium') delete v.slider.size; else v.slider.size = e.target.value;
      done();
    });
    body.querySelector('[data-slider-remove]')?.addEventListener('click', () => this.removeSlider(v.name));
  }
}

/** Layout of a slider at its spot, for a view. */
function sliderBox(view, v, nameW = NAME_MIN, at = null) {
  const s = at || view.worldToScreen({ x: v.slider.x, y: v.slider.y });
  const x = s.x, y = s.y;
  // a longer label widens the box: the track keeps its length
  const w = sliderWidth(v.slider) + (nameW - NAME_MIN);
  return { x, y, w, h: H, nameW, name: { x, y, w: nameW, h: H }, track: { x0: x + nameW + PAD, x1: x + w - VALUE_W - PAD, y: y + H / 2 },
    value: { x: x + w - VALUE_W, y, w: VALUE_W, h: H } };
}

/**
 * Draws the project's variable sliders with renderer `r` (the editor's,
 * or an export's: then a static bar labelled "name = value unit").
 * @returns {{v, b, free}[]} where each was drawn (screen px)
 */
export function drawSliderBars(r, view, project, { selected = null } = {}) {
  const vars = (project.variables || []).filter(v => v.slider);
  const rects = [];
  if (!vars.length) return rects;
  const ctx = r.ctx, th = r.theme, exp = !!r.exportMode;
  for (const v of vars) {
    const sl = v.slider, label = sl.label || v.name;
    ctx.save(); ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
    const lw = ctx.measureText ? ctx.measureText(label).width : label.length * 7;
    ctx.restore();
    const nameW = Math.round(Math.max(NAME_MIN, Math.min(NAME_MAX, lw + 16)));
    let b = sliderBox(view, v, nameW);
    // Zoomed out, sliders placed apart in the drawing can meet on screen
    // (they keep their size): one never covers another, it goes below.
    for (let guard = 0; guard < vars.length; guard++) {
      const hit = rects.find(o => b.x < o.b.x + o.b.w + 4 && b.x + b.w + 4 > o.b.x && b.y < o.b.y + o.b.h + 4 && b.y + b.h + 4 > o.b.y);
      if (!hit) break;
      b = sliderBox(view, v, nameW, { x: b.x, y: hit.b.y + hit.b.h + 6 });
    }
    const unit = sliderUnit(project, v);
    const val = Number.isFinite(v.value) ? v.value : Number(v.expr);
    const free = PLAIN.test(v.expr || '');
    const t = Math.max(0, Math.min(1, (val - sl.min) / ((sl.max - sl.min) || 1)));
    const sel = !exp && selected === v.name;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.beginPath(); roundRect(ctx, b.x, b.y, b.w, b.h, 8);
    ctx.fillStyle = exp ? '#ffffff' : (th.paper || '#fff'); ctx.fill();
    ctx.lineWidth = sel ? 2 : 1; ctx.strokeStyle = sel ? (th.selected || '#f08c00') : (exp ? '#9aa3ad' : (th.dimText || '#8a94a3')); ctx.stroke();
    const ink = exp ? '#111418' : (th.ink || '#111418');
    ctx.fillStyle = ink; ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillText(ellipsis(ctx, label, b.nameW - 8), b.x + b.nameW / 2 + 2, b.y + H / 2);
    const ty = b.track.y, kx = b.track.x0 + t * (b.track.x1 - b.track.x0);
    const accent = exp ? '#1f7ad6' : (th.preview || '#1f7ad6');
    ctx.lineCap = 'round'; ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(128,128,128,.28)'; ctx.beginPath(); ctx.moveTo(b.track.x0, ty); ctx.lineTo(b.track.x1, ty); ctx.stroke();
    ctx.strokeStyle = free ? accent : 'rgba(128,128,128,.55)'; ctx.beginPath(); ctx.moveTo(b.track.x0, ty); ctx.lineTo(kx, ty); ctx.stroke();
    ctx.beginPath(); ctx.arc(kx, ty, 7, 0, Math.PI * 2);
    ctx.fillStyle = free ? accent : '#ffffff'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = free ? '#ffffff' : 'rgba(128,128,128,.7)'; ctx.stroke();
    ctx.fillStyle = free ? ink : 'rgba(128,128,128,.9)';
    ctx.font = '12px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'right';
    const txt = (exp ? `= ` : '') + withUnit(Number.isFinite(val) ? fmt(val, sl.step / 10) : '?', unit);
    ctx.fillText(ellipsis(ctx, txt, VALUE_W - 6), b.x + b.w - 8, b.y + H / 2);
    ctx.restore();
    rects.push({ v, b, free, dy: b.y - view.worldToScreen({ x: sl.x, y: sl.y }).y });
  }
  r.lastSliderRects = rects;
  return rects;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function ellipsis(ctx, t, w) {
  if (ctx.measureText(t).width <= w) return t;
  while (t.length > 1 && ctx.measureText(t + '…').width > w) t = t.slice(0, -1);
  return t + '…';
}
