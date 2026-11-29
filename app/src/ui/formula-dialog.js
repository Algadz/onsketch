/* =============== FORMULA CURVE DIALOG ===========================
   x(t), y(t) and the range of t for a curve from formulas, with
   presets (orbit, spiral, epicycloid, involute, Lissajous, sine wave)
   and a live check of the formulas. Resolves to
   { x, y, t0, t1, samples } or null.
   ============================================================ */
import { formulaScope, refreshCurve } from '../core/formula.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Presets for a curve about `s` units across. Trigonometry takes degrees. */
export function formulaPresets(s = 50) {
  const r = (k) => Number((s * k).toPrecision(3));
  return [
    { id: 'orbit', label: 'Orbit (ellipse, focus at origin)', x: `${r(0.5)}*cos(t) - ${r(0.3)}`, y: `${r(0.4)}*sin(t)`, t0: 0, t1: 360 },
    { id: 'spiral', label: 'Spiral (Archimedes)', x: `${r(0.5)}*t/1080*cos(t)`, y: `${r(0.5)}*t/1080*sin(t)`, t0: 0, t1: 1080 },
    { id: 'epicycloid', label: 'Epicycle (planet + moon)', x: `${r(0.4)}*cos(t) + ${r(0.1)}*cos(12*t)`, y: `${r(0.4)}*sin(t) + ${r(0.1)}*sin(12*t)`, t0: 0, t1: 360 },
    { id: 'involute', label: 'Gear involute', x: `${r(0.2)}*(cos(t) + t*pi/180*sin(t))`, y: `${r(0.2)}*(sin(t) - t*pi/180*cos(t))`, t0: 0, t1: 120 },
    { id: 'lissajous', label: 'Lissajous', x: `${r(0.5)}*sin(3*t)`, y: `${r(0.5)}*sin(2*t)`, t0: 0, t1: 360 },
    { id: 'rose', label: 'Rose', x: `${r(0.5)}*cos(4*t)*cos(t)`, y: `${r(0.5)}*cos(4*t)*sin(t)`, t0: 0, t1: 360 },
    { id: 'sine', label: 'Sine wave', x: `${r(1)}*t/720`, y: `${r(0.15)}*sin(t)`, t0: 0, t1: 720 },
  ];
}

export function formulaDialog({ initial = null, size = 50, project = null } = {}) {
  const presets = formulaPresets(size);
  const start = initial || presets[0];
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop show app-dialog';
    back.innerHTML = `
      <form class="modal account app-dialog-box formula-dialog" role="dialog" aria-modal="true" aria-labelledby="fd-title" novalidate>
        <h3 id="fd-title">Curve from formulas</h3>
        <div class="body">
          <p class="muted">x and y as formulas of t. Trigonometry is in degrees (a full turn is t from 0 to 360). Use variables and dimension names to make it parametric.</p>
          <label for="fd-preset">Start from</label>
          <select id="fd-preset"><option value="">—</option>${presets.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}</select>
          <label for="fd-x">x(t)</label><input type="text" id="fd-x" autocomplete="off" spellcheck="false" value="${esc(start.x)}">
          <label for="fd-y">y(t)</label><input type="text" id="fd-y" autocomplete="off" spellcheck="false" value="${esc(start.y)}">
          <div style="display:flex;gap:8px">
            <div style="flex:1"><label for="fd-t0">t from</label><input type="text" id="fd-t0" autocomplete="off" value="${esc(start.t0)}"></div>
            <div style="flex:1"><label for="fd-t1">to</label><input type="text" id="fd-t1" autocomplete="off" value="${esc(start.t1)}"></div>
            <div style="flex:1"><label for="fd-n">Points</label><input type="number" id="fd-n" min="8" max="4000" step="1" value="${esc(start.samples || 240)}"></div>
          </div>
          <p class="muted" id="fd-msg" role="status"></p>
        </div>
        <div class="footer">
          <button type="button" class="btn" data-a="cancel">Cancel</button>
          <button type="submit" class="btn primary" data-a="ok">${initial ? 'Apply' : 'Add curve'}</button>
        </div>
      </form>`;
    document.body.appendChild(back);
    const $ = (id) => back.querySelector('#' + id);
    const previous = document.activeElement;
    let done = false;
    const finish = (v) => { if (done) return; done = true; back.remove(); previous?.focus?.(); resolve(v); };
    const read = () => {
      const num = (v) => { const t = String(v).trim(); return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t; };
      return { x: $('fd-x').value.trim(), y: $('fd-y').value.trim(), t0: num($('fd-t0').value), t1: num($('fd-t1').value), samples: Math.round(Number($('fd-n').value)) || 240 };
    };
    const ok = back.querySelector('[data-a="ok"]');
    const check = () => {
      const spec = read();
      const curve = { ...spec };
      refreshCurve(curve, project ? formulaScope(project) : () => undefined);
      ok.disabled = !!curve.error;
      $('fd-msg').textContent = curve.error ? curve.error : `${curve.local.length} points, t from ${+curve.tRange[0].toFixed(3)} to ${+curve.tRange[1].toFixed(3)}`;
    };
    $('fd-preset').addEventListener('change', () => {
      const p = presets.find(q => q.id === $('fd-preset').value);
      if (!p) return;
      $('fd-x').value = p.x; $('fd-y').value = p.y; $('fd-t0').value = p.t0; $('fd-t1').value = p.t1;
      check();
    });
    for (const id of ['fd-x', 'fd-y', 'fd-t0', 'fd-t1', 'fd-n']) $(id).addEventListener('input', check);
    back.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); finish(null); } });
    back.querySelector('[data-a="cancel"]').addEventListener('click', () => finish(null));
    back.addEventListener('pointerdown', (e) => { if (e.target === back) finish(null); });
    back.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (!ok.disabled) finish(read()); });
    check();
    $('fd-x').focus();
  });
}

