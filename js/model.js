// Editable structure model with undo/redo and selection.
import { invert, fracToCart, cartToFrac, rotateAbout, wrap01, latticeFromParams, paramsFromLattice, minImageVec, norm, det3 } from './crystal.js';
import { applyOp, applyRot, wrappedDist } from './symmetrize.js';
import { keepMomentsOnAxes, mirrorMoment, hasMoment } from './magnetic.js';

export class Model extends EventTarget {
  constructor() {
    super();
    this.title = '';
    this.lattice = [[5, 0, 0], [0, 5, 0], [0, 0, 5]];
    this.Linv = invert(this.lattice);
    this.periodic = true;
    this.atoms = [];
    this.selection = [];          // ids, in click order
    this.volumetric = null;
    this._nextId = 1;
    this._undo = [];
    this._redo = [];
    this._drag = null;
    this.sym = null;              // { ops:[{R,t}], tol } from the latest analysis (see symmetry.js)
    this.symLock = false;         // when on, edits propagate to symmetry-equivalent atoms
    this.rev = 0;                 // bumps on every content change (used for the unsaved-edits dot)
  }

  emit(type, detail) {
    if (type === 'change' && detail?.kind !== 'switch' && detail?.kind !== 'load') this.rev++;   // content changed since the last save
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  load(structure, volumetric = null) {
    this.title = structure.title;
    this.lattice = structure.lattice.map(v => v.slice());
    this.Linv = invert(this.lattice);
    this.periodic = structure.periodic;
    this._nextId = 1;
    this.atoms = structure.atoms.map(a => ({ ...a, f: a.f.slice(), ...(a.mag ? { mag: a.mag.slice() } : {}), id: this._nextId++ }));
    this.selection = [];
    this.volumetric = volumetric;
    this.rev = 0;
    this._undo = []; this._redo = []; this._drag = null;
    this.emit('change', { kind: 'load' });
    this.emit('selection');
    this.emit('history');
  }

  /** Everything that makes up one open document (references, not copies; used by tab switching). */
  snapshotState() {
    return { title: this.title, lattice: this.lattice, Linv: this.Linv, periodic: this.periodic, atoms: this.atoms, selection: this.selection,
      volumetric: this.volumetric, _nextId: this._nextId, _undo: this._undo, _redo: this._redo, sym: this.sym, symLock: this.symLock, rev: this.rev };
  }
  restoreState(st) {
    Object.assign(this, st);
    this._drag = null;
    this.emit('change', { kind: 'switch' });
    this.emit('selection');
    this.emit('history');
  }

  toStructure() {
    return { title: this.title, lattice: this.lattice, periodic: this.periodic, atoms: this.atoms };
  }

  // ---- lookup helpers
  byId(id) { return this.atoms.find(a => a.id === id); }
  get selectedAtoms() {
    const set = new Set(this.selection);
    return this.atoms.filter(a => set.has(a.id));
  }
  cart(a) { return fracToCart(a.f, this.lattice); }
  setCart(a, r) { a.f = cartToFrac(r, this.Linv); }
  centroid(atoms = this.selectedAtoms) {
    if (!atoms.length) return null;
    const c = [0, 0, 0];
    for (const a of atoms) { const r = this.cart(a); c[0] += r[0]; c[1] += r[1]; c[2] += r[2]; }
    return c.map(x => x / atoms.length);
  }

  // ---- history
  _snap() {
    return JSON.stringify({ title: this.title, lattice: this.lattice, atoms: this.atoms, next: this._nextId, sel: this.selection });
  }
  _restore(s) {
    const o = JSON.parse(s);
    this.title = o.title; this.lattice = o.lattice; this.Linv = invert(this.lattice);
    this.atoms = o.atoms; this._nextId = o.next; this.selection = o.sel;
  }
  checkpoint() {
    this._undo.push(this._snap());
    if (this._undo.length > 200) this._undo.shift();
    this._redo = [];
    this.emit('history');
  }
  undo() {
    if (!this._undo.length) return;
    this._redo.push(this._snap());
    this._restore(this._undo.pop());
    this.emit('change', { kind: 'undo' }); this.emit('selection'); this.emit('history');
  }
  redo() {
    if (!this._redo.length) return;
    this._undo.push(this._snap());
    this._restore(this._redo.pop());
    this.emit('change', { kind: 'redo' }); this.emit('selection'); this.emit('history');
  }
  get canUndo() { return this._undo.length > 0; }
  get canRedo() { return this._redo.length > 0; }

  // ---- symmetry-locked editing
  setSymmetry(sym) { this.sym = sym; this.emit('sym'); }
  get lockActive() { return !!(this.symLock && this.sym && this.sym.ops.length > 1); }
  _matchTol() { return Math.min(0.6, Math.max(0.2, 10 * (this.sym?.tol || 0))); }
  /** For atom m: every operation g with the atom j it maps m onto → [{ g, j }] (positions from `F`). */
  _images(m, F) {
    const el = this.atoms[m].el, tol = this._matchTol(), out = [];
    this.sym.ops.forEach((op, g) => {
      const img = applyOp(op, F[m]);
      let best = -1, bd = tol;
      for (let i = 0; i < this.atoms.length; i++) {
        if (this.atoms[i].el !== el) continue;
        const d = wrappedDist(img, F[i], this.lattice);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) out.push({ g, j: best });
    });
    return out;
  }
  /** All atoms equivalent to the given ids (ids included). */
  orbitIds(ids) {
    if (!this.sym) return ids.slice();
    const F = this.atoms.map(a => a.f);
    const out = new Set(ids);
    for (const id of ids) {
      const m = this.atoms.findIndex(a => a.id === id);
      if (m < 0) continue;
      for (const { j } of this._images(m, F)) out.add(this.atoms[j].id);
    }
    return [...out];
  }
  _lockedStart() { return this.lockActive ? this.atoms.map(a => a.f.slice()) : null; }
  /**
   * Turn the raw displacement of the edited atoms into a symmetric displacement field:
   * each edited atom (first wins) moves by d projected onto its site symmetry, and every image
   * moves by the rotated displacement. All other atoms stay put.
   */
  _lockedFinish(orig, idxs, cache = new Map()) {
    if (!orig) return;
    const assigned = new Map();
    const moved = idxs.map(i => [i, [0, 1, 2].map(c => this.atoms[i].f[c] - orig[i][c])]);
    for (const [m, d] of moved) {
      if (assigned.has(m)) continue;
      let imgs = cache.get(m);
      if (!imgs) { imgs = this._images(m, orig); cache.set(m, imgs); }
      const stab = imgs.filter(x => x.j === m);
      const Dm = [0, 0, 0];
      for (const { g } of stab) { const r = applyRot(this.sym.ops[g].R, d); for (let c = 0; c < 3; c++) Dm[c] += r[c] / stab.length; }
      if (!stab.length) for (let c = 0; c < 3; c++) Dm[c] = d[c];
      for (const { g, j } of imgs) if (!assigned.has(j)) assigned.set(j, applyRot(this.sym.ops[g].R, Dm));
      if (!assigned.has(m)) assigned.set(m, Dm);
    }
    this.atoms.forEach((a, i) => {
      const D = assigned.get(i);
      a.f = D ? [orig[i][0] + D[0], orig[i][1] + D[1], orig[i][2] + D[2]] : orig[i].slice();
    });
  }
  _selIdx() { const s = new Set(this.selection); return this.atoms.map((a, i) => (s.has(a.id) ? i : -1)).filter(i => i >= 0); }

  // ---- selection
  select(ids, mode = 'set') {
    const cur = new Set(this.selection);
    if (mode === 'set') this.selection = ids.slice();
    else if (mode === 'add') { for (const id of ids) if (!cur.has(id)) this.selection.push(id); }
    else if (mode === 'toggle') {
      for (const id of ids) {
        if (cur.has(id)) { this.selection = this.selection.filter(x => x !== id); cur.delete(id); }
        else { this.selection.push(id); cur.add(id); }
      }
    } else if (mode === 'remove') { const rm = new Set(ids); this.selection = this.selection.filter(x => !rm.has(x)); }
    this.emit('selection');
  }
  selectAll() { this.select(this.atoms.map(a => a.id)); }
  selectNone() { this.select([]); }
  invertSelection() { const cur = new Set(this.selection); this.select(this.atoms.filter(a => !cur.has(a.id)).map(a => a.id)); }
  selectElement(el, mode = 'set') { this.select(this.atoms.filter(a => a.el === el).map(a => a.id), mode); }

  // ---- edits (each is one undo step)
  /** Interactive drags: begin() once, then apply(fn) repeatedly, then end(). */
  beginDrag() {
    this.checkpoint();
    const sel = this.selectedAtoms;
    this._drag = { atoms: sel, orig: sel.map(a => a.f.slice()), origMag: sel.map(a => (a.mag ? a.mag.slice() : null)), moved: false, lock: this._lockedStart(), idx: this._selIdx(), cache: new Map() };
  }
  dragCart(delta) {
    const d = this._drag; if (!d) return;
    const df = cartToFrac(delta, this.Linv);
    d.atoms.forEach((a, i) => { a.f = [d.orig[i][0] + df[0], d.orig[i][1] + df[1], d.orig[i][2] + df[2]]; });
    this._lockedFinish(d.lock, d.idx, d.cache);
    d.moved = true;
    this.emit('change', { kind: 'move' });
  }
  dragRotate(axis, angle, center) {
    const d = this._drag; if (!d) return;
    d.atoms.forEach((a, i) => {
      const r = fracToCart(d.orig[i], this.lattice);
      const v = [r[0] - center[0], r[1] - center[1], r[2] - center[2]];
      const w = rotateAbout(v, axis, angle);
      this.setCart(a, [center[0] + w[0], center[1] + w[1], center[2] + w[2]]);
      if (d.origMag[i]) a.mag = rotateAbout(d.origMag[i], axis, angle);          // a moment turns with its atom
    });
    this._lockedFinish(d.lock, d.idx, d.cache);
    d.moved = true;
    this.emit('change', { kind: 'move' });
  }
  endDrag() {
    const d = this._drag; this._drag = null;
    if (d && !d.moved) { this._undo.pop(); this.emit('history'); }
    this.emit('change', { kind: 'move-end' });
  }

  translateSelected(delta, merge = false) {
    if (!this.selection.length) return;
    if (!merge) this.checkpoint();
    const df = cartToFrac(delta, this.Linv);
    const lock = this._lockedStart();
    for (const a of this.selectedAtoms) a.f = [a.f[0] + df[0], a.f[1] + df[1], a.f[2] + df[2]];
    this._lockedFinish(lock, this._selIdx());
    this.emit('change', { kind: 'move-end' });
  }
  translateSelectedFrac(df) {
    if (!this.selection.length) return;
    this.checkpoint();
    const lock = this._lockedStart();
    for (const a of this.selectedAtoms) a.f = [a.f[0] + df[0], a.f[1] + df[1], a.f[2] + df[2]];
    this._lockedFinish(lock, this._selIdx());
    this.emit('change', { kind: 'move-end' });
  }
  /** Set the (cart) position of the selection centroid. */
  moveSelectionTo(target) {
    const c = this.centroid(); if (!c) return;
    this.translateSelected([target[0] - c[0], target[1] - c[1], target[2] - c[2]]);
  }
  setAtomFrac(id, f) {
    const a = this.byId(id); if (!a) return;
    this.checkpoint();
    const lock = this._lockedStart();
    a.f = f.slice();
    this._lockedFinish(lock, [this.atoms.indexOf(a)]);
    this.emit('change', { kind: 'move-end' });
  }
  setAtomCart(id, r) {
    const a = this.byId(id); if (!a) return;
    this.checkpoint();
    const lock = this._lockedStart();
    this.setCart(a, r);
    this._lockedFinish(lock, [this.atoms.indexOf(a)]);
    this.emit('change', { kind: 'move-end' });
  }
  /**
   * Selective dynamics. fixed = [x, y, z], each true (fix: VASP "F"), false (free: "T") or null (leave as is).
   * Atoms that end up fully free lose the attribute. With the symmetry lock on this acts on the whole equivalent set.
   */
  setFixed(ids, fixed) {
    if (!ids.length) return;
    const set = new Set(this.lockActive ? this.orbitIds(ids) : ids);
    this.checkpoint();
    for (const a of this.atoms) {
      if (!set.has(a.id)) continue;
      const sd = (a.sd || [true, true, true]).slice();
      fixed.forEach((f, i) => { if (f !== null && f !== undefined) sd[i] = !f; });
      if (sd.every(Boolean)) delete a.sd; else a.sd = sd;
    }
    this.emit('change', { kind: 'style' });
  }
  clearFixed() {
    if (!this.atoms.some(a => a.sd)) return;
    this.checkpoint();
    for (const a of this.atoms) delete a.sd;
    this.emit('change', { kind: 'style' });
  }
  /** 'all' | 'none' | 'mixed' per axis: are the given atoms fixed along x, y, z? */
  fixedState(ids) {
    const set = new Set(ids);
    const out = ['none', 'none', 'none'];
    const list = this.atoms.filter(a => set.has(a.id));
    if (!list.length) return out;
    for (let i = 0; i < 3; i++) {
      const n = list.filter(a => a.sd && !a.sd[i]).length;
      out[i] = n === 0 ? 'none' : n === list.length ? 'all' : 'mixed';
    }
    return out;
  }
  frozenCount() { return this.atoms.filter(a => a.sd && a.sd.some(x => !x)).length; }
  /** Atom ids whose coordinate lies in [lo, hi]. axis 0|1|2; space 'cart' (Å, stored position) or 'frac'. */
  idsInRange(axis, space, lo, hi) {
    const eps = 1e-9;
    return this.atoms.filter(a => {
      const v = space === 'frac' ? a.f[axis] : this.cart(a)[axis];
      return v >= lo - eps && v <= hi + eps;
    }).map(a => a.id);
  }

  setElement(ids, el) {
    const set = new Set(this.lockActive ? this.orbitIds(ids) : ids);
    this.checkpoint();
    for (const a of this.atoms) if (set.has(a.id)) a.el = el;
    this.emit('change', { kind: 'topology' });
  }
  deleteSelected() {
    if (!this.selection.length) return;
    this.checkpoint();
    const sel = new Set(this.lockActive ? this.orbitIds(this.selection) : this.selection);
    this.atoms = this.atoms.filter(a => !sel.has(a.id));
    this.selection = [];
    this.emit('change', { kind: 'topology' }); this.emit('selection');
  }
  duplicateSelected(offsetCart = [0.5, 0.5, 0.5]) {
    if (!this.selection.length) return;
    this.checkpoint();
    const df = cartToFrac(offsetCart, this.Linv);
    const created = [];
    for (const a of this.selectedAtoms) {
      const b = { ...a, f: [a.f[0] + df[0], a.f[1] + df[1], a.f[2] + df[2]], id: this._nextId++ };
      if (a.sd) b.sd = a.sd.slice();
      if (a.mag) b.mag = a.mag.slice();
      this.atoms.push(b); created.push(b.id);
    }
    this.selection = created;
    this.emit('change', { kind: 'topology' }); this.emit('selection');
  }
  addAtom(el, f) {
    this.checkpoint();
    const a = { el, f: f.slice(), id: this._nextId++ };
    const orbit = [];
    if (this.lockActive) {                          // add the whole symmetry orbit of the new atom
      for (const op of this.sym.ops) {
        const img = applyOp(op, f).map(x => x - Math.floor(x + 1e-9));
        if (!orbit.some(b => wrappedDist(b.f, img, this.lattice) < 0.1) && wrappedDist(a.f, img, this.lattice) >= 0.1) orbit.push({ el, f: img, id: this._nextId++ });
      }
    }
    this.atoms.push(a, ...orbit);
    this.selection = [a.id];
    this.emit('change', { kind: 'topology' }); this.emit('selection');
    return a;
  }
  /** Fill fractional positions (wrapped) – returns nothing. */
  wrapAll() {
    this.checkpoint();
    for (const a of this.atoms) a.f = a.f.map(wrap01);
    this.emit('change', { kind: 'move-end' });
  }
  shiftAll(df) {
    this.checkpoint();
    for (const a of this.atoms) a.f = [a.f[0] + df[0], a.f[1] + df[1], a.f[2] + df[2]];
    this.emit('change', { kind: 'move-end' });
  }
  /** Shift all atoms so the selection centroid lands at the cell centre. */
  centreSelectionInCell() {
    const c = this.centroid(); if (!c) return;
    const fc = cartToFrac(c, this.Linv);
    this.shiftAll([0.5 - fc[0], 0.5 - fc[1], 0.5 - fc[2]]);
  }
  makeSupercell(n) {
    this.makeSupercellMatrix([[n[0], 0, 0], [0, n[1], 0], [0, 0, n[2]]]);
  }
  /**
   * General supercell: new lattice vectors a'_i = Σ_j M[i][j] a_j (integer M, det > 0).
   * Throws Error with a readable message if M is invalid.
   */
  makeSupercellMatrix(M) {
    const d = Math.round(det3(M));
    if (M.flat().some(x => !Number.isInteger(x))) throw new Error('Matrix entries must be integers');
    if (d <= 0) throw new Error(d === 0 ? 'Matrix is singular (determinant 0)' : 'Determinant must be positive (right-handed cell)');
    const Minv = invert(M);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
      for (let c = 0; c < 3; c++) {
        const v = i * M[0][c] + j * M[1][c] + k * M[2][c];
        lo[c] = Math.min(lo[c], v); hi[c] = Math.max(hi[c], v);
      }
    }
    this.checkpoint();
    const atoms = [];
    const r = lo.map((l, c) => [Math.floor(l) - 1, Math.ceil(hi[c]) + 1]);
    for (let tx = r[0][0]; tx <= r[0][1]; tx++) for (let ty = r[1][0]; ty <= r[1][1]; ty++) for (let tz = r[2][0]; tz <= r[2][1]; tz++) {
      for (const a of this.atoms) {
        const w = [a.f[0] - Math.floor(a.f[0]) + tx, a.f[1] - Math.floor(a.f[1]) + ty, a.f[2] - Math.floor(a.f[2]) + tz];
        const f = [0, 1, 2].map(c => Math.round((w[0] * Minv[0][c] + w[1] * Minv[1][c] + w[2] * Minv[2][c]) * 1e8) / 1e8);
        if (f.some(x => x < 0 || x >= 1)) continue;
        const b = { ...a, f, id: this._nextId++ };
        if (a.sd) b.sd = a.sd.slice();
        if (a.mag) b.mag = a.mag.slice();
        atoms.push(b);
      }
    }
    if (atoms.length !== this.atoms.length * d) {
      this._undo.pop();                                 // roll back the checkpoint
      throw new Error(`Supercell generation found ${atoms.length} atoms, expected ${this.atoms.length * d}`);
    }
    this.atoms = atoms;
    const L = this.lattice;
    this.lattice = M.map(row => [0, 1, 2].map(c => row[0] * L[0][c] + row[1] * L[1][c] + row[2] * L[2][c]));
    this.Linv = invert(this.lattice);
    this.selection = [];
    this.emit('change', { kind: 'lattice' }); this.emit('selection'); this.emit('history');
  }
  /** Per-atom appearance overrides: { color, scale, opacity }. null/undefined removes a key. */
  setStyle(ids, patch, merge = false) {
    if (!ids.length) return;
    if (!merge) this.checkpoint();
    const set = new Set(ids);
    for (const a of this.atoms) {
      if (!set.has(a.id)) continue;
      const st = { ...(a.style || {}), ...patch };
      for (const k of Object.keys(st)) if (st[k] == null) delete st[k];
      if (Object.keys(st).length) a.style = st; else delete a.style;
    }
    this.emit('change', { kind: 'style' });
  }
  /** Install a symmetrized lattice and positions (one undo step). */
  applySymmetrized(lattice, positions) {
    this.checkpoint();
    const oldL = this.lattice;
    this.lattice = lattice.map(v => v.slice()); this.Linv = invert(this.lattice);
    keepMomentsOnAxes(this.atoms, oldL, this.lattice);
    this.atoms.forEach((a, i) => { a.f = positions[i].slice(); });
    this.emit('change', { kind: 'lattice' });
  }
  /** Replace the whole structure, e.g. by a standardized cell (one undo step; per-atom styles are lost). */
  replaceStructure({ lattice, atoms }) {
    this.checkpoint();
    this.lattice = lattice.map(v => v.slice()); this.Linv = invert(this.lattice);
    this.atoms = atoms.map(a => ({ el: a.el, f: a.f.slice(), id: this._nextId++ }));
    this.selection = [];
    this.emit('change', { kind: 'lattice' }); this.emit('selection');
  }
  /** Change lattice parameters; keeps fractional coordinates (strain). */
  setLatticeParams(p) {
    this.checkpoint();
    const oldL = this.lattice;
    this.lattice = latticeFromParams(p.a, p.b, p.c, p.alpha, p.beta, p.gamma);
    this.Linv = invert(this.lattice);
    keepMomentsOnAxes(this.atoms, oldL, this.lattice);
    this.emit('change', { kind: 'lattice' });
  }
  scaleLattice(s) {
    this.checkpoint();
    this.lattice = this.lattice.map(v => v.map(x => x * s));
    this.Linv = invert(this.lattice);
    this.emit('change', { kind: 'lattice' });
  }
  latticeParams() { return paramsFromLattice(this.lattice); }

  /** Remove atoms closer than tol Å to an earlier atom (min-image). Returns count removed. */
  mergeClose(tol = 0.3) {
    const keep = [];
    let removed = 0;
    for (const a of this.atoms) {
      let dup = false;
      for (const b of keep) {
        if (norm(minImageVec(a.f, b.f, this.lattice)) < tol) { dup = true; break; }
      }
      if (dup) removed++; else keep.push(a);
    }
    if (removed) {
      this.checkpoint();
      this.atoms = keep;
      const ids = new Set(keep.map(a => a.id));
      this.selection = this.selection.filter(id => ids.has(id));
      this.emit('change', { kind: 'topology' }); this.emit('selection');
    }
    return removed;
  }

  /** Mirror the selection through a plane through its centroid with the given cart normal. */
  mirrorSelected(normal) {
    const c = this.centroid(); if (!c) return;
    const n = normal; const nl = norm(n); const u = n.map(x => x / nl);
    this.checkpoint();
    const lock = this._lockedStart();
    for (const a of this.selectedAtoms) {
      const r = this.cart(a);
      const d = (r[0] - c[0]) * u[0] + (r[1] - c[1]) * u[1] + (r[2] - c[2]) * u[2];
      this.setCart(a, [r[0] - 2 * d * u[0], r[1] - 2 * d * u[1], r[2] - 2 * d * u[2]]);
      if (a.mag) a.mag = mirrorMoment(a.mag, u);
    }
    this._lockedFinish(lock, this._selIdx());
    this.emit('change', { kind: 'move-end' });
  }

  // ---- magnetic moments (µB, Cartesian)
  momentCount() { return this.atoms.reduce((n, a) => n + (hasMoment(a) ? 1 : 0), 0); }
  /** Give the atoms a moment: vec = [mx, my, mz], or a function (atom) → vec | null (null clears it). One undo step. */
  setMoment(ids, vec) {
    if (!ids.length) return;
    const set = new Set(ids);
    this.checkpoint();
    for (const a of this.atoms) {
      if (!set.has(a.id)) continue;
      const v = typeof vec === 'function' ? vec(a) : vec;
      if (v && Math.hypot(v[0], v[1], v[2]) > 1e-9) a.mag = v.map(x => (Math.abs(x) < 1e-12 ? 0 : x)); else delete a.mag;
    }
    this.emit('change', { kind: 'style' });
  }
  clearMoments(ids) { this.setMoment(ids, null); }

  formula() {
    const cnt = {};
    for (const a of this.atoms) cnt[a.el] = (cnt[a.el] || 0) + 1;
    return Object.entries(cnt).sort((x, y) => x[0].localeCompare(y[0])).map(([e, n]) => e + (n > 1 ? n : '')).join('');
  }
  elements() { return [...new Set(this.atoms.map(a => a.el))]; }
}
