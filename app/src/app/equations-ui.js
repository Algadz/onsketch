import { evaluate, isEquation } from '../core/expr.js';
import {
  allDimensions, ensureDimensionNames, internalValue, isAngular, renameReferences,
  solveEquations, userValue, validateName,
} from '../core/equations.js';
import { constraintLabel } from '../core/constraints.js';
import { dimensionValues, solveContinuously } from '../core/sweep.js';

const esc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLAIN = /^\s*-?\d+(?:\.\d+)?\s*$/;          // a plain number (scrubbable)
const fmt = (v, angular) => (v == null || !Number.isFinite(v)) ? '—' : (angular ? v.toFixed(2) + '°' : Number(v.toFixed(4)).toString());

/* =============== EQUATIONS UI ==================================
   Typed dimension values accept units (4in, 25mm, 30deg) and
   equations (=D1*2, width/2 + 5mm). The Equations window lists global
   variables and every dimension with its name, equation and value,
   like SolidWorks' Equations manager.
   ============================================================ */
export class EquationsMixin {
  /** Evaluate variables + dimension equations into dimension values.
   *  Called before every commit / solve. */
  _applyEquations() {
    ensureDimensionNames(this.project);
    // the values before, so the change is solved continuously (_solveAllLayers)
    this._dimsBefore = dimensionValues(this.project);
    if (this.refreshDrivenDimensions) this.refreshDrivenDimensions();   // floating dimensions measure the geometry
    let changed = 0;
    const errors = solveEquations(this.project, (c, v) => {
      if (c.kind === 'offsetDistance') this._setOffsetDistanceValue(c, v);
      else c.value = internalValue(c, v);
      changed++;
    });
    changed += this._applyPatternEquations?.() || 0;
    if (errors) document.getElementById('status-hint').textContent = `${errors} equation error${errors > 1 ? 's' : ''}: see the Equations window.`;
    return { errors, changed };
  }

  /** Equations changed dimension values: solve the whole drawing (every
   *  layer: layers don't matter to the solver). Groups that can't be
   *  solved stay as they were. */
  _solveAllLayers() {
    const sketch = this.activeSketch();
    if (!sketch) return;
    const before = this._dimsBefore; this._dimsBefore = null;
    if (before) {
      // Step by step from the old values, the shapes moving continuously
      // (no jump to a mirror-image position); a value that can't be
      // reached leaves the shapes at the last one that solved.
      const r = solveContinuously(this.project, before, { history: this._solveHistory ||= {} });
      if (!r.ok) {
        const hint = document.getElementById('status-hint');
        if (hint) hint.textContent = 'The sketch can\'t follow that value all the way: it stays at the last position that solves.';
      }
      return;
    }
    this.solver.solve(sketch, this.project.sketches, [], { diagnostics: false, revertOnFailure: true });
    for (const e of sketch.entities) if (e.syncEnds) e.syncEnds();
  }

  /**
   * Read typed text for a dimension: a value with units, an arithmetic
   * expression, or an equation (kept). Throws with a readable message.
   * @param {object|null} c  the dimension (null while creating one)
   * @param {boolean} angular
   * @returns {{ value:number, expr:string|null }}  value in user units
   */
  parseDimensionInput(text, c, angular) {
    const src = String(text).trim();
    const lookup = (name) => {
      if (c && name === c.name) throw new Error(`${name} can't refer to itself`);
      const v = (this.project.variables || []).find(x => x.name === name);
      if (v) return v.value ?? evaluate(v.expr, lookup);
      const d = allDimensions(this.project).find(x => x.name === name);
      return d ? userValue(d) : undefined;
    };
    const value = evaluate(src, lookup);
    if (!angular && !(value > 0)) throw new Error('Must be greater than 0');
    return { value, expr: isEquation(src) ? src.replace(/^=\s*/, '') : null };
  }

  /** Value of a variable or dimension name, for plain numeric inputs. */
  _namedValue(name) {
    const v = (this.project.variables || []).find(x => x.name === name);
    if (v) return v.value;
    const d = allDimensions(this.project).find(x => x.name === name);
    return d ? userValue(d) : undefined;
  }

  /** Text shown when a dimension is edited: its equation if it has one
   *  (as SolidWorks does), otherwise its value. */
  dimensionEditText(c) {
    if (c.expr) return '=' + c.expr;
    const v = userValue(c);
    return v == null ? '' : Number(v.toFixed(6)).toString();
  }

  /**
   * Floating input used to type a dimension value. Stays open with a red
   * border and the error as tooltip / status text until the text is
   * valid or the user presses Escape.
   * @param {{x,y}} pos  screen position in the workspace
   * @param {(text:string) => string|null} submit  returns an error or null
   * @param {{selfName?:string}} opts  name of the dimension being edited
   *
   * While it is open, clicking a line, circle or arc on the canvas inserts
   * that shape's dimension name (creating a floating one if needed), see
   * dim-links.js.
   */
  openValueInput(pos, text, submit, cancel = () => {}, opts = {}) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'dim-input';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('enterkeyhint', 'done');
    input.value = text;
    input.style.left = pos.x + 'px';
    input.style.top = pos.y + 'px';
    const fit = () => { input.style.width = Math.max(80, Math.min(260, input.value.length * 7.4 + 22)) + 'px'; };
    fit();
    document.getElementById('workspace').appendChild(input);
    setTimeout(() => { input.focus(); input.select(); }, 0);
    let done = false, hold = false;
    let unfit = () => {};
    const close = () => {
      done = true; input.remove(); unfit();
      if (this._valueInput === vi) { this._valueInput = null; this._closeKeypad(); }
    };
    const refocus = () => setTimeout(() => { if (!done) input.focus(); }, 0);
    const vi = {
      selfName: opts.selfName || null,
      /** Keep the box open through the canvas click that follows. */
      hold: () => { hold = true; refocus(); },
      /** Insert a name: at the caret in an equation, else as =name. */
      insert: (name) => {
        hold = true;
        const v = input.value;
        if (/^\s*=/.test(v)) {
          const a = input.selectionStart ?? v.length, b = input.selectionEnd ?? v.length;
          const before = v.slice(0, a), after = v.slice(b);
          const pad = /[\w.)]$/.test(before) ? ' + ' : '';
          input.value = before + pad + name + after;
          const caret = (before + pad + name).length;
          setTimeout(() => { if (!done) { input.focus(); input.setSelectionRange(caret, caret); } }, 0);
        } else {
          input.value = '=' + name;
          setTimeout(() => { if (!done) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); } }, 0);
        }
        input.classList.remove('bad');
        fit();
      },
    };
    this._valueInput = vi;
    if (this.touchUI) {                          // touch: keypad, and stay above the keyboard
      unfit = this._keepAboveKeyboard(input);
      this._openKeypad(input, vi, (key) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    }
    const tryCommit = () => {
      const err = submit(input.value);
      if (!err) { close(); return true; }
      input.classList.add('bad');
      input.title = err;
      document.getElementById('status-hint').textContent = err;
      return false;
    };
    input.addEventListener('input', () => { input.classList.remove('bad'); fit(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); tryCommit(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); cancel(); }
    });
    // On a phone the tap that opened the box is followed by the browser's
    // compatibility mouse events, whose mousedown lands on the canvas and
    // takes the focus away: the box would open and close at once (a
    // flicker). A blur that soon after opening refocuses instead.
    const opened = performance.now();
    input.addEventListener('blur', () => {
      if (done) return;
      if (hold) { hold = false; return; }           // a canvas pick: stay open
      if (this.touchUI && performance.now() - opened < 600) { refocus(); return; }
      if (!tryCommit()) { close(); cancel(); }      // leaving with bad text cancels
    });
    return { el: input, dispose: () => { if (!done) close(); } };
  }

  /** Apply typed text to an existing dimension; returns an error or null. */
  setDimensionFromText(c, text) {
    try {
      const before = dimensionValues(this.project);
      const { value, expr } = this.parseDimensionInput(text, c, isAngular(c));
      c.expr = expr;
      if (c.kind === 'offsetDistance') this._setOffsetDistanceValue(c, value);
      else c.value = internalValue(c, value);
      c.exprError = null;
      // a typed value: the shapes get there step by step (see _solveAllLayers)
      solveContinuously(this.project, before, { history: this._solveHistory ||= {} });
      this.commit();
      this._refreshEquationsPanel(true);
      return null;
    } catch (e) {
      return e.message;
    }
  }

  /* ---- Equations window ---- */
  _setupEquationsPanel() {
    const body = document.getElementById('equations-body');
    if (!body) return;
    body.addEventListener('change', (e) => this._onEquationsEdit(e));
    // A dimension picked for a formula and left without one leaves the list.
    body.addEventListener('focusout', (e) => {
      const t = e.target;
      if (t.dataset?.k !== 'dim-expr' || !['', '='].includes(t.value.trim())) return;
      const c = allDimensions(this.project)[+t.dataset.i];
      if (c && !c.expr && this._eqPending?.delete(c.id)) setTimeout(() => this._refreshEquationsPanel(), 0);
    });
    body.addEventListener('input', (e) => { if (e.target.classList?.contains('bad')) { e.target.classList.remove('bad'); e.target.title = ''; } });
    body.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('[data-scrub]');
      if (el && e.button === 0) this._beginScrub(el, e);
    });
    body.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-eq]');
      if (!b) return;
      if (b.dataset.eq === 'add-var') {
        let n = 1;
        while (validateName(this.project, 'var' + n)) n++;
        this.project.variables.push({ name: 'var' + n, expr: '10' });
      } else if (b.dataset.eq === 'slider') {
        this.toggleVariableSlider(this.project.variables[+b.dataset.i]);
        this._refreshEquationsPanel();
        return;
      } else if (b.dataset.eq === 'del-var') {
        this.project.variables.splice(+b.dataset.i, 1);
      } else if (b.dataset.eq === 'names') {
        this.showDimNames = !this.showDimNames;
        this._displayChanged();
        this.requestRender();
        this._refreshEquationsPanel();
        return;
      }
      this.commit();
      this._refreshEquationsPanel();
    });
  }

  /* ---- Blender-style scrubbing on value boxes ----
     Press on a value and drag sideways: the value changes by a step that
     fits its size (1400 → 10 per pixel, 40 → 0.1), Shift for 10× finer,
     Ctrl to snap to round numbers. Geometry follows live; release makes
     one undo step; Esc puts the start value back. A click without
     dragging edits the value as text. Only plain values scrub: equations
     and floating dimensions show why in their tooltip. */
  _beginScrub(el, ev) {
    const [kind, idxText] = el.dataset.scrub.split(':');
    const idx = +idxText;
    const dims = allDimensions(this.project);
    const target = kind === 'var' ? this.project.variables[idx] : dims[idx];
    if (!target) return;
    const angular = kind === 'dim' && isAngular(target);
    const v0 = kind === 'var' ? Number(target.expr) : userValue(target);
    if (!Number.isFinite(v0)) return;
    ev.preventDefault();
    const step0 = angular ? 0.5 : Math.pow(10, Math.floor(Math.log10(Math.max(Math.abs(v0), 1)))) / 100;
    const startX = ev.clientX;
    let moved = false, last = v0;
    el.setPointerCapture(ev.pointerId);
    const apply = (v) => {
      if (kind === 'var') target.expr = String(v);
      else if (target.kind === 'offsetDistance') this._setOffsetDistanceValue(target, v);
      else target.value = internalValue(target, v);
      this._applyEquations();
      this._solveAllLayers();
      this._autoUpdatePaths?.({ live: true });       // traced paths follow live
      this._updateEquationValues();
      this.requestRender();
    };
    const move = (e) => {
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) { moved = true; el.classList.add('scrubbing'); document.body.classList.add('scrubbing'); }
      const step = step0 * (e.shiftKey ? 0.1 : 1);
      let v = v0 + dx * step;
      const q = e.ctrlKey || e.metaKey ? step * 10 : step;
      v = Math.round(v / q) * q;
      v = Number(v.toFixed(Math.max(0, -Math.floor(Math.log10(q))) + 0));
      if (!angular && kind === 'dim' && !(v > 0)) v = q;
      if (v !== last) { last = v; apply(v); }
    };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); apply(v0); last = v0; end(false); } };
    const end = (keep = true) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key, true);
      el.classList.remove('scrubbing');
      document.body.classList.remove('scrubbing');
      if (moved && keep && last !== v0) this.commit();
      else if (moved) { this.solveAndRender(); this._autoUpdatePaths?.(); this.requestRender(); }
      this._refreshEquationsPanel();
    };
    const up = () => {
      if (!moved) {                                   // a click: edit as text
        end();
        const sel = kind === 'var' ? `[data-k="var-expr"][data-i="${idx}"]` : `[data-k="dim-expr"][data-i="${idx}"]`;
        const inp = document.querySelector('#equations-body ' + sel);
        if (inp) { if (kind === 'dim' && !inp.value) inp.value = String(Number(v0.toFixed(4))); inp.focus(); inp.select(); }
        return;
      }
      end();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key, true);
  }

  /** Update the value boxes in place (rebuilding would drop a scrub). */
  _updateEquationValues() {
    const body = document.getElementById('equations-body'); if (!body) return;
    const dims = allDimensions(this.project);
    body.querySelectorAll('[data-val]').forEach(span => {
      const [kind, i] = span.dataset.val.split(':');
      if (kind === 'var') { const v = this.project.variables[+i]; if (v) span.textContent = v.error ? '!' : fmt(v.value, false); }
      else { const c = dims[+i]; if (c) span.textContent = c.exprError ? '!' : fmt(userValue(c), isAngular(c)); }
    });
  }

  _onEquationsEdit(e) {
    if (this._eqRebuilding) return;
    const inp = e.target;
    const kind = inp.dataset.k;
    if (!kind) return;
    const dims = allDimensions(this.project);
    const showErr = (msg) => { inp.classList.add('bad'); inp.title = msg; document.getElementById('status-hint').textContent = msg; };
    if (kind === 'var-name' || kind === 'dim-name') {
      const obj = kind === 'var-name' ? this.project.variables[+inp.dataset.i] : dims[+inp.dataset.i];
      const name = inp.value.trim();
      if (name === obj.name) return;
      const err = validateName(this.project, name, obj);
      if (err) { showErr(err); return; }
      renameReferences(this.project, obj.name, name);
      obj.name = name;
    } else if (kind === 'var-expr') {
      const v = this.project.variables[+inp.dataset.i];
      v.expr = inp.value.trim().replace(/^=\s*/, '') || '0';
    } else if (kind === 'pat-expr') {
      const pats = (this.activeSketch()?.constraints || []).filter(c => c.kind === 'pattern' && this.patternFormulaFields?.(c).length);
      const c = pats[+inp.dataset.i];
      if (!c) return;
      const text = inp.value.trim();
      if (!text) return;
      const err = this.setPatternFieldFromText(c, inp.dataset.path, text);
      if (err) { showErr(err); return; }
      this._refreshEquationsPanel(true);
      return;
    } else if (kind === 'dim-expr') {
      const c = dims[+inp.dataset.i];
      const text = inp.value.trim();
      this._eqPending?.delete(c.id);           // a value without = leaves the list
      if (!text || text === '=') { c.expr = null; }
      else {
        const err = this.setDimensionFromText(c, text);
        if (err) { showErr(err); return; }
      }
    }
    this.commit();
    this._refreshEquationsPanel(true);
  }

  /** Rebuild the window from the project. It always rebuilds, so errors,
   *  values and red boxes follow the current state (it used to skip while
   *  a field had focus, and after Enter the focus stays: a fixed equation
   *  kept its red box and the old value). The focused field gets its
   *  focus and caret back; text typed but not applied yet is kept, unless
   *  `fresh` says the edit was just applied. */
  _refreshEquationsPanel(fresh = false) {
    const body = document.getElementById('equations-body');
    if (!body) return;
    const project = this.project;
    const vars = project.variables;
    const dims = allDimensions(project);
    const act = document.activeElement;
    const keep = body.contains(act) && act.tagName === 'INPUT' && act.dataset.k
      ? { k: act.dataset.k, i: act.dataset.i, value: act.value, typed: !fresh && act.value !== act.defaultValue,
          s: act.selectionStart, e: act.selectionEnd }
      : null;
    let html = `<div class="eq-head"><span>Global variables</span><button class="link-btn" data-eq="add-var">+ Add</button></div>`;
    if (!vars.length) html += '<div class="hint">None yet. Variables can be used in any dimension, e.g. <code>=width/2</code>.</div>';
    html += '<div class="eq-grid eq-vars">';
    vars.forEach((v, i) => {
      html += `<input class="eq-name" data-k="var-name" data-i="${i}" value="${esc(v.name)}" aria-label="Variable name">
        <input class="eq-expr${v.error ? ' bad' : ''}" data-k="var-expr" data-i="${i}" value="${esc(v.expr)}" title="${esc(v.error || '')}" aria-label="Variable expression">
        <span class="eq-val${PLAIN.test(v.expr || '') ? ' scrub' : ''}" data-val="var:${i}" ${PLAIN.test(v.expr || '') ? `data-scrub="var:${i}" title="Drag left / right to change (Shift: fine, Ctrl: round)"` : 'title="Set by an expression"'}>${v.error ? '!' : fmt(v.value, false)}</span>
        <button class="eq-slider${v.slider ? ' on' : ''}" data-eq="slider" data-i="${i}" title="${v.slider ? 'Remove its slider from the sketch' : 'Show a slider for it on the sketch'}" aria-label="${v.slider ? 'Remove slider' : 'Add slider'}" aria-pressed="${!!v.slider}">⊸</button>
        <button class="fwin-x" data-eq="del-var" data-i="${i}" title="Delete variable">&times;</button>`;
    });
    html += '</div>';
    // Only the dimensions set by a formula (and one just picked to get a
    // formula); the others are edited on the canvas or in Properties.
    const pending = this._eqPending ||= new Set();
    for (const id of [...pending]) if (!dims.some(c => c.id === id && !c.expr && !c.driven)) pending.delete(id);
    const shown = (c) => !!c.expr || pending.has(c.id);
    html += `<div class="eq-head"><span>Dimensions with formulas</span><button class="link-btn" data-eq="names">${this.showDimNames ? 'Hide' : 'Show'} names on canvas</button></div>`;
    if (!dims.some(shown)) {
      html += `<div class="hint">${dims.length ? 'None yet. Type <code>=</code> and a formula in a dimension\'s value (on the canvas or in Properties), or pick one below.' : 'Dimensions you add are named D1, D2, …; the ones set by a formula show here.'}</div>`;
    }
    html += '<div class="eq-grid">';
    dims.forEach((c, i) => {
      if (!shown(c)) return;
      const ang = isAngular(c);
      const kind = c.isDiameter ? 'Diameter' : constraintLabel(c);
      html += `<input class="eq-name" data-k="dim-name" data-i="${i}" value="${esc(c.name || '')}" title="${esc(kind)}" aria-label="Dimension name">
        <input class="eq-expr${c.exprError ? ' bad' : ''}" data-k="dim-expr" data-i="${i}" value="${esc(c.expr ? '=' + c.expr : '')}"
          placeholder="${c.driven ? 'driven (reference)' : 'value or =equation'}" ${c.driven ? 'disabled' : ''} title="${esc(c.exprError || kind)}" aria-label="Dimension equation">
        <span class="eq-val${!c.expr && !c.driven ? ' scrub' : ''}" data-val="dim:${i}" ${!c.expr && !c.driven ? `data-scrub="dim:${i}" title="Drag left / right to change (Shift: fine, Ctrl: round)"` : `title="${c.driven ? 'Floating: measures the geometry' : 'Set by its equation'}"`}>${c.exprError ? '!' : fmt(userValue(c), ang)}</span><span></span>`;
    });
    html += '</div>';
    const free = dims.filter(c => !shown(c) && !c.driven);
    if (free.length) {
      html += `<div class="eq-add"><select data-eq-add aria-label="Give a dimension a formula"><option value="">+ Formula for a dimension…</option>${free.map(c =>
        `<option value="${esc(c.id)}">${esc(c.name || '')} · ${esc(c.isDiameter ? 'Diameter' : constraintLabel(c))} = ${esc(fmt(userValue(c), isAngular(c)))}</option>`).join('')}</select></div>`;
    }
    // Linked patterns: their instances, spacing and angles take formulas too.
    const pats = (this.activeSketch()?.constraints || []).filter(c => c.kind === 'pattern' && this.patternFormulaFields?.(c).length);
    if (pats.length) {
      html += `<div class="eq-head"><span>Patterns</span></div><div class="eq-grid">`;
      const counts = {};
      pats.forEach((c, pi) => {
        counts[c.type] = (counts[c.type] || 0) + 1;
        const title = `${c.type === 'linear' ? 'Linear' : 'Circular'} ${counts[c.type]}`;
        for (const f of this.patternFormulaFields(c)) {
          const e = c.params.exprs?.[f.path];
          const v = this.patternFieldValue(c, f.path);
          html += `<span class="eq-name eq-pat" title="${esc(title)}">${esc(title)} · ${esc(f.label)}</span>
            <input class="eq-expr" data-k="pat-expr" data-i="${pi}" data-path="${esc(f.path)}" value="${esc(e ? '=' + e : '')}" placeholder="${esc(fmt(v, false))}${f.unit ? ' ' + esc(f.unit) : ''}" title="A value or =formula" aria-label="${esc(title + ' ' + f.label)}">
            <span class="eq-val" title="${e ? 'Set by its formula' : 'Its value'}">${esc(fmt(v, f.unit === '°'))}</span><span></span>`;
        }
      });
      html += '</div>';
    }
    html += `<div class="hint">Plain numbers are in ${esc(this.project.units)}; units: mm cm m km in " ft mi, deg rad. Functions: sin cos tan sqrt abs min max, pi. Start with = to keep an equation.</div>`;
    this._eqRebuilding = true;           // a browser may fire change on the removed field
    try { body.innerHTML = html; } finally { this._eqRebuilding = false; }
    body.querySelector('[data-eq-add]')?.addEventListener('change', (e) => {
      const c = dims.find(x => x.id === e.target.value);
      if (!c) return;
      this._eqPending.add(c.id);
      this._refreshEquationsPanel(true);
      const inp = body.querySelector(`input[data-k="dim-expr"][data-i="${dims.indexOf(c)}"]`);
      if (inp) { inp.value = '='; inp.focus(); inp.setSelectionRange(1, 1); }
    });
    if (keep) {
      const el = body.querySelector(`input[data-k="${keep.k}"][data-i="${keep.i}"]`);
      if (el && !el.disabled) {
        if (keep.typed) el.value = keep.value;
        el.focus({ preventScroll: true });
        const n = el.value.length;
        try { el.setSelectionRange(Math.min(keep.s ?? n, n), Math.min(keep.e ?? n, n)); } catch { /* not a text field */ }
      }
    }
  }

  /** Label text for a dimension on the canvas: Σ marks an equation;
   *  names show when "Show names" is on. */
  dimensionLabel(c, text) {
    if (!c) return text;
    let t = c.expr ? 'Σ ' + text : text;
    if (this.showDimNames && c.name) t = `${c.name}: ${t}`;
    return t;
  }
}
