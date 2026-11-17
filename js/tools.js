// Pointer interaction: click select, region select (box / free-hand), pan, direct atom dragging,
// axis-locked view rotation, measure picking.
export class Tools extends EventTarget {
  constructor(view, model) {
    super();
    this.view = view;
    this.model = model;
    this.mode = 'select';           // select | region | pan | move | rotate | measure
    this.shape = 'box';             // region shape: box | lasso
    this.regionOp = 'set';          // region operation: set | add | remove
    this.rotLock = 'free';          // mouse-drag view rotation: free | x | y | z
    this.visibleOnly = false;
    this.snap = 0;

    const c = view.container;
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'select-overlay';
    c.appendChild(this.overlay);
    this.ctx = this.overlay.getContext('2d');
    new ResizeObserver(() => this._sizeOverlay()).observe(c);
    this._sizeOverlay();

    c.addEventListener('pointerdown', e => this._down(e), true);
    c.addEventListener('pointermove', e => this._hover(e));
    c.addEventListener('dblclick', e => this._dbl(e));
    c.addEventListener('contextmenu', e => e.preventDefault());
  }

  setMode(m, opts = {}) {
    this.mode = m;
    if (opts.shape) this.shape = opts.shape;
    const panning = m === 'pan' || m === 'move';
    this.view.setNavigation(panning ? 'pan' : 'rotate');
    this.view.setGizmo(m === 'move' ? 'translate' : m === 'rotate' ? 'rotate' : null);
    const c = this.view.container;
    c.dataset.tool = m;
    c.classList.toggle('measuring', m === 'measure');
    this.dispatchEvent(new CustomEvent('mode', { detail: m }));
  }
  setShape(shape) { this.shape = shape; this.dispatchEvent(new CustomEvent('mode', { detail: this.mode })); }
  setLock(lock) { this.rotLock = lock; this.dispatchEvent(new CustomEvent('lock', { detail: lock })); }

  _sizeOverlay() {
    const c = this.view.container;
    this.overlay.width = c.clientWidth; this.overlay.height = c.clientHeight;
  }
  _local(e) {
    const r = this.view.container.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  /** Shift adds, Alt/Option subtracts, otherwise the region bar's choice. */
  _regionMode(e) {
    if (e.altKey) return 'remove';
    if (e.shiftKey || e.metaKey || e.ctrlKey) return 'add';
    return this.regionOp;
  }

  _down(e) {
    if (e.button !== 0) return;
    const v = this.view;
    if (v.transform.axis) return;                  // grabbing a gizmo handle
    const m = this.mode;
    const startX = e.clientX, startY = e.clientY;

    if (m === 'region') return this._region(e, this.shape, this._regionMode(e));
    const canShortcut = m === 'select' || m === 'move' || m === 'rotate' || m === 'pan';
    if (canShortcut && e.shiftKey && !e.altKey) return this._region(e, 'box', 'add');
    if (canShortcut && e.altKey && !e.shiftKey) return this._region(e, 'lasso', 'add');

    const hit = v.pick(e.clientX, e.clientY);

    // Move: with a selection, dragging an atom moves the selection; otherwise the view pans (OrbitControls)
    if (m === 'move' && hit && this.model.selection.length && !(e.metaKey || e.ctrlKey)) {
      e.stopPropagation(); e.preventDefault();
      if (!this.model.selection.includes(hit.inst.id)) this.model.select([hit.inst.id], 'set');
      return this._planeDrag(e, hit);
    }

    // a press that barely moves is a click
    const up = ev => {
      window.removeEventListener('pointerup', up);
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) return;
      const h = v.pick(ev.clientX, ev.clientY);
      if (m === 'measure') {                         // measure mode never changes the selection
        if (h) this.dispatchEvent(new CustomEvent('measure-pick', { detail: h.inst }));
        return;
      }
      const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
      if (h) this.model.select([h.inst.id], additive ? 'toggle' : 'set');
      else if (!additive) this.model.select([]);
    };
    window.addEventListener('pointerup', up);

    // axis-locked rotation replaces OrbitControls' free drag
    if (this.rotLock !== 'free' && (m === 'select' || m === 'measure' || m === 'rotate')) {
      e.stopPropagation(); e.preventDefault();
      this._lockedRotate(e, this.rotLock);
    }
  }

  /** Rotate the view about one screen axis while the button is held. */
  _lockedRotate(e, lock) {
    const v = this.view;
    const rect = v.container.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    let lx = e.clientX, ly = e.clientY, la = Math.atan2(e.clientY - cy, e.clientX - cx);
    v.container.style.cursor = 'grabbing';
    const move = ev => {
      const { right, up, fwd } = v.cameraBasis();
      const k = 0.008;                               // radians per pixel
      if (lock === 'y') v.rotateView(up, (ev.clientX - lx) * k);                       // turn
      else if (lock === 'x') v.rotateView(right, (ev.clientY - ly) * k);               // tilt
      else {                                                                           // roll
        const a = Math.atan2(ev.clientY - cy, ev.clientX - cx);
        let d = a - la; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
        v.rotateView([-fwd[0], -fwd[1], -fwd[2]], -d);
        la = a;
      }
      lx = ev.clientX; ly = ev.clientY;
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      v.container.style.cursor = '';
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  _planeDrag(e, hit) {
    const v = this.view, model = this.model;
    const o = v._ray(e.clientX, e.clientY);
    const anchor = [o.origin.x + o.direction.x * hit.t, o.origin.y + o.direction.y * hit.t, o.origin.z + o.direction.z * hit.t];
    model.beginDrag();
    v.dragging = true;
    v.controls.enabled = false;
    v.container.style.cursor = 'grabbing';
    const move = ev => {
      const p = v.planePoint(ev.clientX, ev.clientY, anchor);
      if (!p) return;
      let d = [p[0] - anchor[0], p[1] - anchor[1], p[2] - anchor[2]];
      if (this.snap) d = d.map(x => Math.round(x / this.snap) * this.snap);
      model.dragCart(d);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      v.dragging = false;
      v.controls.enabled = true;
      v.container.style.cursor = '';
      model.endDrag();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  _region(e, kind, selMode) {
    e.stopPropagation(); e.preventDefault();
    const v = this.view;
    const [x0, y0] = this._local(e);
    const pts = [[x0, y0]];
    let cur = [x0, y0];
    const ctx = this.ctx;
    const draw = () => {
      ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = selMode === 'remove' ? '#ff6b6b' : '#ffc400';
      ctx.fillStyle = selMode === 'remove' ? 'rgba(255,107,107,.12)' : 'rgba(255,196,0,.12)';
      ctx.setLineDash([6, 4]);
      if (kind === 'box') {
        const x = Math.min(x0, cur[0]), y = Math.min(y0, cur[1]), w = Math.abs(cur[0] - x0), h = Math.abs(cur[1] - y0);
        ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
      } else {
        ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
    };
    const move = ev => {
      cur = this._local(ev);
      if (kind === 'lasso') {
        const last = pts[pts.length - 1];
        if (Math.hypot(cur[0] - last[0], cur[1] - last[1]) > 3) pts.push(cur);
      }
      draw();
    };
    const up = ev => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
      const rect = v.container.getBoundingClientRect();
      const [x1, y1] = this._local(ev);
      let test;
      if (kind === 'box') {
        const xa = Math.min(x0, x1), xb = Math.max(x0, x1), ya = Math.min(y0, y1), yb = Math.max(y0, y1);
        if (xb - xa < 3 && yb - ya < 3) { if (selMode === 'set') this.model.select([]); return; }
        test = (px, py) => px - rect.left >= xa && px - rect.left <= xb && py - rect.top >= ya && py - rect.top <= yb;
      } else {
        if (pts.length < 3) return;
        test = (px, py) => inPoly(px - rect.left, py - rect.top, pts);
      }
      const ids = v.idsWhere(test, this.visibleOnly);
      this.model.select(ids, selMode);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  _dbl(e) {
    if (this.mode === 'measure' || this.mode === 'region' || this.mode === 'pan') return;
    const hit = this.view.pick(e.clientX, e.clientY);
    if (!hit) return;
    // select the bonded cluster the atom belongs to
    const nb = this.view.nb;
    const atoms = this.model.atoms;
    const start = hit.inst.idx;
    const seen = new Set([start]);
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      for (const n of nb[i] || []) if (!seen.has(n.j)) { seen.add(n.j); stack.push(n.j); }
    }
    this.model.select([...seen].map(i => atoms[i].id), e.shiftKey ? 'add' : 'set');
  }

  _hover(e) {
    if (e.buttons) return;
    if (this._hoverRaf) return;
    this._hoverRaf = requestAnimationFrame(() => {
      this._hoverRaf = 0;
      const hit = this.view.pick(e.clientX, e.clientY);
      this.view.container.classList.toggle('over-atom', !!hit);
      this.dispatchEvent(new CustomEvent('hover', { detail: hit ? hit.inst : null }));
    });
  }
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
