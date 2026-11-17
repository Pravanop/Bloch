import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { TransformControls } from 'three/addons/TransformControls.js';
import { ConvexGeometry } from 'three/addons/ConvexGeometry.js';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';
import { elementInfo } from './elements.js';
import { fracToCart, norm, cross, dot } from './crystal.js';
import { buildNeighbors } from './neighbors.js';
import { buildIsoGeometry } from './isosurface.js';

const NONMETAL = new Set('H He B C N O F Ne Si P S Cl Ar Ge As Se Br Kr Sb Te I Xe At Rn'.split(' '));
export const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

export const PRESETS = {
  ballstick: { atomScale: 0.45, bondRadius: 0.10, showBonds: true },
  spacefill: { atomScale: 1.45, bondRadius: 0.10, showBonds: false },
  sticks:    { atomScale: 0.10, bondRadius: 0.11, showBonds: true },
  wireframe: { atomScale: 0.04, bondRadius: 0.03, showBonds: true },
};

/** One-click looks: bundles of settings. */
export const LOOKS = {
  dark:        { shading: 'glossy',   shininess: 70,  specular: 0.35, outline: false, palette: 'jmol',  bg: '#000000', cellColor: '#7f93ad', ambient: 1.15, keyLight: 2.1 },
  vesta:       { shading: 'glossy',   shininess: 90,  specular: 0.6,  outline: false, palette: 'vivid', bg: '#ffffff', cellColor: '#222222', ambient: 1.1,  keyLight: 2.0 },
  ase:         { shading: 'flat',     shininess: 70,  specular: 0.35, outline: true,  outlineWidth: 0.09, palette: 'jmol', bg: '#ffffff', cellColor: '#555555', ambient: 1.15, keyLight: 2.1 },
  publication: { shading: 'matte',    shininess: 70,  specular: 0.35, outline: false, palette: 'muted', bg: '#ffffff', cellColor: '#333333', ambient: 1.7,  keyLight: 1.5 },
  cartoon:     { shading: 'toon',     shininess: 70,  specular: 0.35, outline: true,  outlineWidth: 0.07, palette: 'vivid', bg: '#f4efe6', cellColor: '#444444', ambient: 1.2, keyLight: 2.0 },
  metal:       { shading: 'metallic', shininess: 100, metalness: 0.9, outline: false, palette: 'jmol',  bg: '#000000', cellColor: '#7f93ad', ambient: 1.0,  keyLight: 1.2 },
};

export const DEFAULTS = {
  // look
  shading: 'glossy', shininess: 70, specular: 0.35, metalness: 0.85, ambient: 1.15, keyLight: 2.1,
  outline: false, outlineWidth: 0.07, outlineColor: '#000000',
  palette: 'jmol',
  bg: '#000000', labels: 'none', perspective: false,
  // atoms
  style: 'ballstick', atomScale: 0.45, atomOpacity: 1, hidden: [], colors: {}, radii: {},
  // bonds
  showBonds: true, bondStyle: 'cylinder', bondRadius: 0.10, lineRadius: 0.025, bondColor: 'split', bondTol: 1.15,
  completeBonds: true, bonds: {},
  // polyhedra (per centre element)
  poly: {},
  // cell / range
  showFrozen: true,
  showCell: true, cellRadius: 0.022, cellColor: '#7f93ad',
  range: [[0, 1], [0, 1], [0, 1]], wrapDisplay: false,
  iso: null,   // { level, posColor, negColor, opacity, showNeg, on }
  // magnetic moments (arrows): length in Å per µB and shaft radius in Å; null = chosen from the atom size and the largest moment
  magShow: true, magScale: null, magRadius: null, magOrigin: 'centre', magColorMode: 'uniform', magColor: '#ff4d4d', magNegColor: '#4da3ff',
};

export const POLY_DEFAULT = { on: false, color: null, opacity: 0.55, faces: true, edges: true, edgeColor: '#000000', edgeWidth: 0.025, ligands: null };

const dispRadius = (S, el) => {
  const info = elementInfo(el);
  const base = S.radii[el] ?? (0.3 + 0.7 * info.rcov);
  let r = base * S.atomScale;
  if (S.style === 'sticks' || S.style === 'wireframe') r = Math.max(r, S.bondRadius);
  return r;
};

const _hsl = {};
function paletteColor(hex, mode) {
  if (mode === 'jmol') return hex;
  const c = new THREE.Color(hex);
  c.getHSL(_hsl, THREE.SRGBColorSpace);
  let { h, s, l } = _hsl;
  if (mode === 'vivid') { s = Math.min(1, s * 1.2 + 0.15); l = Math.min(0.7, Math.max(0.28, l * 0.92)); }
  else if (mode === 'pastel') { s *= 0.65; l = l * 0.5 + 0.42; }
  else if (mode === 'muted') { s *= 0.5; l = l * 0.85; }
  else if (mode === 'mono') { s = 0; l = 0.25 + l * 0.6; }
  c.setHSL(h, s, l, THREE.SRGBColorSpace);
  return '#' + c.getHexString(THREE.SRGBColorSpace);
}

export class View extends EventTarget {
  constructor(container, model) {
    super();
    this.container = container;
    this.model = model;
    this.settings = structuredClone(DEFAULTS);
    this.instances = [];
    this.bondList = [];
    this.nb = [];
    this.pairStats = {};
    this.coordInfo = {};
    this.dragging = false;
    this._need = true;
    this._matCache = new Map();
    this._paletteCache = new Map();
    this.globalColors = {};                    // element → colour, shared by every open file (persisted by the app)
    this.colorMap = null;                      // optional atom id → colour overlay (e.g. symmetry orbits)

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.domElement.style.display = 'block';
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera(30, 1, 0.1, 4000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 4000);
    this.camera = this.persp;
    this.persp.position.set(14, 10, 18);

    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = false;
    this.controls.rotateSpeed = 0.9;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('change', () => this.requestRender());

    this.ambient = new THREE.AmbientLight(0xffffff, 1.15);
    this.scene.add(this.ambient);
    this.key = new THREE.DirectionalLight(0xffffff, 2.1);
    this.key.position.set(-0.4, 0.8, 1);
    this.scene.add(this.key);
    this.scene.add(this.key.target);
    const fill = new THREE.DirectionalLight(0x8899bb, 0.7);
    fill.position.set(1, -0.6, -0.5);
    this.scene.add(fill);

    this.root = new THREE.Group(); this.scene.add(this.root);
    this.isoGroup = new THREE.Group(); this.scene.add(this.isoGroup);
    this.previewGroup = new THREE.Group(); this.scene.add(this.previewGroup);
    this.measureGroup = new THREE.Group(); this.scene.add(this.measureGroup);
    this.planeGroup = new THREE.Group(); this.scene.add(this.planeGroup);
    this.pivot = new THREE.Object3D(); this.scene.add(this.pivot);

    this.sphereGeo = new THREE.SphereGeometry(1, 28, 20);
    this.cylGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1);
    this.coneGeo = new THREE.ConeGeometry(1, 1, 24, 1);
    this.haloMat = new THREE.MeshBasicMaterial({ color: 0xffc400, side: THREE.BackSide });

    this.transform = new TransformControls(this.camera, r.domElement);
    this.transform.setSize(1.5);
    this.transform.addEventListener('change', () => this.requestRender());
    this.scene.add(this.transform.getHelper());
    this.gizmoMode = null;
    this._wireGizmo();

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'label-layer';
    container.appendChild(this.labelLayer);
    this.labels = [];
    this.measureLayer = document.createElement('div');
    this.measureLayer.className = 'label-layer';
    container.appendChild(this.measureLayer);
    this.mlabels = [];
    this.planeLayer = document.createElement('div');
    this.planeLayer.className = 'label-layer';
    container.appendChild(this.planeLayer);
    this.plabels = [];
    this.axes = document.getElementById('axes-gizmo');

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();

    model.addEventListener('change', e => {
      const k = e.detail?.kind;
      if (k === 'move') {                       // interactive drags: at most one rebuild per frame
        if (!this._moveRaf) this._moveRaf = requestAnimationFrame(() => { this._moveRaf = 0; this.rebuild(); });
        return;
      }
      this.rebuild();
      if (k === 'lattice' || k === 'load' || k === 'switch' || k === 'undo' || k === 'redo') this.refreshIso();
      if (k === 'load') this.fit();
    });
    model.addEventListener('selection', () => { this.rebuildHalo(); this.updatePivot(); this.requestRender(); });

    const tick = () => { if (this._need) { this._need = false; this.render(); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  requestRender() { this._need = true; }

  resize() {
    const w = this.container.clientWidth || 800, h = this.container.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    const asp = w / h;
    this.persp.aspect = asp; this.persp.updateProjectionMatrix();
    const vh = this._orthoH || 20;
    this.ortho.left = -vh * asp / 2; this.ortho.right = vh * asp / 2; this.ortho.top = vh / 2; this.ortho.bottom = -vh / 2;
    this.ortho.updateProjectionMatrix();
    this.requestRender();
  }

  // ------------------------------------------------------------ settings & materials
  applySettings(patch = {}) {
    Object.assign(this.settings, patch);
    this.setBackground();
    this.ambient.intensity = this.settings.ambient;
    this.key.intensity = this.settings.keyLight;
    this.rebuild();
    if ('range' in patch) this.refreshIso();
    if ('perspective' in patch) this.setProjection(this.settings.perspective);
  }
  /** Swap in another document's settings without rebuilding (the caller restores the model next). */
  useSettings(settings) {
    this.settings = settings;
    this.setBackground();
    this.ambient.intensity = settings.ambient;
    this.key.intensity = settings.keyLight;
    this.colorMap = null;
    this.setPreviewLattice(null);
    this.setMeasure(null);
    this.setPlaneOverlay(null);
  }
  getCameraState() {
    const c = this.camera;
    return { ortho: c === this.ortho, pos: c.position.toArray(), quat: c.quaternion.toArray(), up: c.up.toArray(), target: this.controls.target.toArray(), zoom: c.zoom, orthoH: this._orthoH };
  }
  setCameraState(st) {
    this.camera = st.ortho ? this.ortho : this.persp;
    this.controls.object = this.camera;
    this.transform.camera = this.camera;
    this._orthoH = st.orthoH;
    this.settings.perspective = !st.ortho;
    this.resize();
    const c = this.camera;
    c.position.fromArray(st.pos); c.quaternion.fromArray(st.quat); c.zoom = st.zoom;
    this._setUp(new THREE.Vector3(...st.up));
    this.controls.target.fromArray(st.target);
    c.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }
  setBackground() {
    this.renderer.setClearColor(new THREE.Color(this.settings.bg), 1);
    this.container.style.background = this.settings.bg;
  }

  colorOf(el) {
    const S = this.settings;
    if (this.globalColors[el]) return this.globalColors[el];
    const k = S.palette + el;
    let c = this._paletteCache.get(k);
    if (!c) { c = paletteColor(elementInfo(el).color, S.palette); this._paletteCache.set(k, c); }
    return c;
  }
  atomColor(atom) { return atom.style?.color || this.colorMap?.get(atom.id) || this.colorOf(atom.el); }
  setColorMap(map) { this.colorMap = map; this.rebuild(); }

  _env() {
    if (!this._envMap) {
      const pm = new THREE.PMREMGenerator(this.renderer);
      this._envMap = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      pm.dispose();
    }
    return this._envMap;
  }
  _toon() {
    if (!this._toonTex) {
      const t = new THREE.DataTexture(new Uint8Array([60, 140, 255]), 3, 1, THREE.RedFormat);
      t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
      this._toonTex = t;
    }
    return this._toonTex;
  }
  /** Lit material for the current shading mode (cached). */
  _lit(opacity = 1) {
    const S = this.settings;
    const key = ['lit', S.shading, S.shininess, S.specular, S.metalness, opacity].join('|');
    let m = this._matCache.get(key);
    if (m) return m;
    const common = opacity < 1 ? { transparent: true, opacity, depthWrite: false } : {};
    switch (S.shading) {
      case 'matte': m = new THREE.MeshLambertMaterial(common); break;
      case 'metallic': m = new THREE.MeshStandardMaterial({ metalness: S.metalness, roughness: Math.min(1, Math.max(0.05, 1 - S.shininess / 130)), envMap: this._env(), ...common }); break;
      case 'toon': m = new THREE.MeshToonMaterial({ gradientMap: this._toon(), ...common }); break;
      case 'flat': m = new THREE.MeshBasicMaterial(common); break;
      default: m = new THREE.MeshPhongMaterial({ shininess: S.shininess, specular: new THREE.Color().setScalar(S.specular), ...common });
    }
    this._matCache.set(key, m);
    return m;
  }
  _basic(opacity = 1) {
    const key = 'basic|' + opacity;
    let m = this._matCache.get(key);
    if (!m) { m = new THREE.MeshBasicMaterial(opacity < 1 ? { transparent: true, opacity, depthWrite: false } : {}); this._matCache.set(key, m); }
    return m;
  }
  _hull() {
    const S = this.settings;
    const key = 'hull|' + S.outlineColor;
    let m = this._matCache.get(key);
    if (!m) { m = new THREE.MeshBasicMaterial({ color: S.outlineColor, side: THREE.BackSide }); this._matCache.set(key, m); }
    return m;
  }

  /** Ensure bond-pair and polyhedra tables have entries for every element present. */
  syncTables() {
    const S = this.settings;
    const els = this.model.elements();
    let added = false;
    for (let i = 0; i < els.length; i++) for (let j = i; j < els.length; j++) {
      const a = els[i], b = els[j], key = pairKey(a, b);
      const auto = (elementInfo(a).rcov + elementInfo(b).rcov) * S.bondTol;
      const e = S.bonds[key];
      if (!e) { S.bonds[key] = { on: NONMETAL.has(a) || NONMETAL.has(b), min: 0, max: auto, edited: false, style: null, radius: null, color: null }; added = true; }
      else if (!e.edited) e.max = auto;
    }
    for (const el of els) if (!S.poly[el]) { S.poly[el] = { ...POLY_DEFAULT }; added = true; }
    if (added) this.dispatchEvent(new CustomEvent('tables'));
  }

  // ------------------------------------------------------------ build scene content
  rebuild() {
    const m = this.model, S = this.settings;
    this.syncTables();
    this._clear(this.root);
    this.labelLayer.innerHTML = ''; this.labels = [];
    const atoms = m.atoms;
    const hidden = new Set(S.hidden);
    const sel = new Set(m.selection);

    // ---- instances (atoms incl. periodic images in display range)
    const inst = this.instances = [];
    const keyOf = (i, t) => ((i * 64 + t[0] + 32) * 64 + t[1] + 32) * 64 + t[2] + 32;
    const map = new Map();
    const lo = S.range.map(r => r[0] - 1e-3), hi = S.range.map(r => r[1] + 1e-3);
    const add = (i, t, ghost) => {
      const a = atoms[i];
      const k = keyOf(i, t);
      if (map.has(k)) return map.get(k);
      const f = [a.f[0] + t[0], a.f[1] + t[1], a.f[2] + t[2]];
      const p = fracToCart(f, m.lattice);
      const st = a.style;
      const o = {
        idx: i, id: a.id, el: a.el, t: t.slice(), pos: p, ghost,
        r: dispRadius(S, a.el) * (st?.scale ?? 1),
        color: st?.color || this.colorMap?.get(a.id) || this.colorOf(a.el),
        opacity: Math.max(0.05, Math.min(1, (st?.opacity ?? 1) * (S.atomOpacity ?? 1))),
        primary: t[0] === 0 && t[1] === 0 && t[2] === 0,
        nfix: a.sd ? a.sd.reduce((n, x) => n + (x ? 0 : 1), 0) : 0,     // number of axes frozen (selective dynamics)
        mag: a.mag,                                                      // magnetic moment (µB, Cartesian) or undefined
      };
      map.set(k, inst.length); inst.push(o);
      return inst.length - 1;
    };
    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      if (hidden.has(a.el)) continue;
      const showActual = !S.wrapDisplay || (this.dragging && sel.has(a.id));
      const ts = [0, 1, 2].map(k => {
        const out = [];
        for (let t = Math.ceil(lo[k] - a.f[k]); t <= Math.floor(hi[k] - a.f[k]); t++) out.push(t);
        if (showActual && !out.includes(0)) out.push(0);
        return out;
      });
      for (const tx of ts[0]) for (const ty of ts[1]) for (const tz of ts[2]) add(i, [tx, ty, tz], false);
    }

    // ---- neighbours / bonds
    let maxCut = 0;
    for (const e of Object.values(S.bonds)) if (e.on) maxCut = Math.max(maxCut, e.max);
    const anyPoly = Object.values(S.poly).some(p => p.on);
    const needNb = (S.showBonds || anyPoly) && maxCut > 0 && atoms.length;
    this.nb = needNb ? buildNeighbors(atoms, m.lattice, (a, b) => {
      const e = S.bonds[pairKey(a, b)];
      return e && e.on ? { min: e.min || 0, max: e.max } : null;
    }, maxCut) : atoms.map(() => []);
    this._computeStats();

    const bonds = this.bondList = [];
    if (needNb) {
      const seen = new Set();
      const n0 = inst.length;
      for (let q = 0; q < n0; q++) {
        const A = inst[q];
        for (const nbr of this.nb[A.idx]) {
          if (hidden.has(atoms[nbr.j].el)) continue;
          const t = [A.t[0] + nbr.u[0], A.t[1] + nbr.u[1], A.t[2] + nbr.u[2]];
          let r = map.get(keyOf(nbr.j, t));
          if (r === undefined) {
            if (!S.completeBonds) continue;
            r = add(nbr.j, t, true);
          }
          const sk = Math.min(q, r) * 1e7 + Math.max(q, r);
          if (seen.has(sk)) continue;
          seen.add(sk);
          bonds.push([q, r]);
        }
      }
    }

    this._buildAtoms();
    this._buildFrozen();
    this._buildMoments();
    if (S.showBonds && bonds.length) this._buildBonds();
    if (S.showCell) this.root.add(this._cellMesh(m.lattice, S.cellColor, S.cellRadius));
    if (anyPoly) this._buildPolyhedra();

    if (S.labels !== 'none') {
      inst.forEach((o, q) => {
        if (!o.primary || this.labels.length > 600) return;
        const d = document.createElement('div');
        d.className = 'atom-label';
        if (S.labels === 'moment' && !o.mag) return;
        d.textContent = S.labels === 'index' ? String(o.idx + 1) : S.labels === 'element+index' ? o.el + (o.idx + 1) : S.labels === 'moment' ? Math.hypot(...o.mag).toFixed(2) : o.el;
        this.labelLayer.appendChild(d);
        this.labels.push({ el: d, q });
      });
    }

    this.rebuildHalo();
    this.updatePivot();
    this.requestRender();
    this.dispatchEvent(new CustomEvent('rebuilt'));
  }

  /** Per-pair bond statistics and per-element coordination (from the primitive neighbour lists). */
  _computeStats() {
    const atoms = this.model.atoms;
    const pairs = {}, coord = {};
    atoms.forEach((a, i) => {
      const c = coord[a.el] || (coord[a.el] = { count: 0, total: 0, ligands: {} });
      c.count++; c.total += this.nb[i].length;
      for (const n of this.nb[i]) {
        const b = atoms[n.j], key = pairKey(a.el, b.el);
        const p = pairs[key] || (pairs[key] = { n: 0, dmin: Infinity, dmax: 0 });
        p.n += 0.5; p.dmin = Math.min(p.dmin, n.d); p.dmax = Math.max(p.dmax, n.d);
        c.ligands[b.el] = (c.ligands[b.el] || 0) + 1;
      }
    });
    for (const c of Object.values(coord)) { c.cn = c.total / c.count; for (const k in c.ligands) c.ligands[k] /= c.count; }
    this.pairStats = pairs; this.coordInfo = coord;
  }

  /** Distinct neighbour distances for one element pair, as [{ d, n }] (n = bonds per cell). */
  pairShells(key) {
    const atoms = this.model.atoms;
    const [a, b] = key.split('-');
    if (!atoms.length || atoms.length > 4000) return [];
    const cut = (elementInfo(a).rcov + elementInfo(b).rcov) * 1.9;
    const nb = buildNeighbors(atoms, this.model.lattice, (x, y) => (pairKey(x, y) === key ? { min: 0, max: cut } : null), cut);
    const ds = [];
    atoms.forEach((at, i) => { if (at.el === a) for (const n of nb[i]) if (atoms[n.j].el === b) ds.push(n.d); });
    ds.sort((p, q) => p - q);
    const div = a === b ? 2 : 1;
    const shells = [];
    for (const d of ds) {
      const last = shells[shells.length - 1];
      if (last && d - last.dmax < 0.03) { last.sum += d; last.count++; last.dmax = d; }
      else shells.push({ sum: d, count: 1, dmax: d });
    }
    return shells.slice(0, 6).map(s => ({ d: s.sum / s.count, n: s.count / div }));
  }

  _buildAtoms() {
    const S = this.settings, inst = this.instances;
    if (!inst.length) { this.atomMesh = null; return; }
    const groups = new Map();
    inst.forEach((o, q) => { const k = o.opacity; (groups.get(k) || groups.set(k, []).get(k)).push(q); });
    const mat = new THREE.Matrix4(), col = new THREE.Color();
    for (const [op, list] of groups) {
      const mesh = new THREE.InstancedMesh(this.sphereGeo, this._lit(op), list.length);
      const hull = S.outline && op >= 1 ? new THREE.InstancedMesh(this.sphereGeo, this._hull(), list.length) : null;
      list.forEach((q, k) => {
        const o = inst[q];
        mat.makeScale(o.r, o.r, o.r).setPosition(o.pos[0], o.pos[1], o.pos[2]);
        mesh.setMatrixAt(k, mat);
        mesh.setColorAt(k, col.set(o.color));
        if (hull) { const r2 = o.r * (1 + S.outlineWidth) + 0.004; mat.makeScale(r2, r2, r2).setPosition(o.pos[0], o.pos[1], o.pos[2]); hull.setMatrixAt(k, mat); }
      });
      mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      if (op < 1) mesh.renderOrder = 4;
      this.root.add(mesh);
      if (hull) { hull.frustumCulled = false; this.root.add(hull); }
      if (op === 1) this.atomMesh = mesh;
    }
  }

  /** Thin rings around atoms frozen by selective dynamics: blue = all axes, orange = some axes. */
  _buildFrozen() {
    if (!this.settings.showFrozen) return;
    const full = this.instances.filter(o => o.nfix === 3), part = this.instances.filter(o => o.nfix > 0 && o.nfix < 3);
    const mat = new THREE.Matrix4();
    for (const [list, color] of [[full, '#4da3ff'], [part, '#ffa94d']]) {
      if (!list.length) continue;
      const key = 'frz|' + color;
      let m = this._matCache.get(key);
      if (!m) { m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide }); this._matCache.set(key, m); }
      const mesh = new THREE.InstancedMesh(this.sphereGeo, m, list.length);
      list.forEach((o, k) => { const r = o.r * 1.13 + 0.03; mat.makeScale(r, r, r).setPosition(o.pos[0], o.pos[1], o.pos[2]); mesh.setMatrixAt(k, mat); });
      mesh.frustumCulled = false;
      this.root.add(mesh);
    }
  }

  /**
   * Arrows for magnetic moments. Length = |m| × magScale (Å per µB). Origin: 'centre' (the arrow is centred on the atom),
   * 'start' (tail at the atom centre) or 'surface' (tail at the atom surface). Colour: one colour, or by sign along the
   * direction of the largest moment (up / down for a collinear structure).
   */
  _buildMoments() {
    const S = this.settings;
    if (S.magShow === false) return;
    const list = this.instances.filter(o => o.mag && Math.hypot(...o.mag) > 1e-9);
    if (!list.length) return;
    const origin = S.magOrigin || 'centre';
    let ref = null, big = 0;
    for (const o of list) { const n = Math.hypot(...o.mag); if (n > big + 1e-9) { big = n; ref = o.mag.map(x => x / n); } }
    const R = list.reduce((s, o) => s + o.r, 0) / list.length;               // typical radius of the magnetic atoms
    const scale = S.magScale ?? (4 * R) / big;                                // auto: the longest arrow is four atom radii
    const rs = S.magRadius ?? Math.min(0.14, Math.max(0.04, 0.13 * R));
    this.magAuto = { scale, radius: rs };
    const shafts = new THREE.InstancedMesh(this.cylGeo, this._lit(1), list.length);
    const heads = new THREE.InstancedMesh(this.coneGeo, this._lit(1), list.length);
    const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const mat = new THREE.Matrix4(), col = new THREE.Color();
    list.forEach((o, k) => {
      const n = Math.hypot(...o.mag), len = n * scale;
      dir.set(o.mag[0] / n, o.mag[1] / n, o.mag[2] / n);
      q.setFromUnitVectors(up, dir);
      const headLen = Math.min(len * 0.5, Math.max(0.25, 4.5 * rs)), headR = 2.3 * rs, shaftLen = len - headLen;
      const s0 = origin === 'centre' ? -len / 2 : origin === 'surface' ? o.r : 0;
      const at = s => p.set(o.pos[0] + dir.x * s, o.pos[1] + dir.y * s, o.pos[2] + dir.z * s);
      mat.compose(at(s0 + shaftLen / 2), q, sc.set(rs, Math.max(shaftLen, 1e-4), rs)); shafts.setMatrixAt(k, mat);
      mat.compose(at(s0 + shaftLen + headLen / 2), q, sc.set(headR, headLen, headR)); heads.setMatrixAt(k, mat);
      const c = S.magColorMode === 'sign' && ref && o.mag[0] * ref[0] + o.mag[1] * ref[1] + o.mag[2] * ref[2] < 0 ? S.magNegColor : S.magColor;
      col.set(c || '#ff4d4d'); shafts.setColorAt(k, col); heads.setColorAt(k, col);
    });
    for (const m of [shafts, heads]) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; m.frustumCulled = false; this.root.add(m); }
  }

  _buildBonds() {
    const S = this.settings, inst = this.instances;
    const segs = [];
    const dir = new THREE.Vector3();
    const push = (a, b, r, color, op, lit) => segs.push({ a, b, r, color, op, lit });
    for (const [qa, qb] of this.bondList) {
      const A = inst[qa], B = inst[qb];
      const cfg = S.bonds[pairKey(A.el, B.el)] || {};
      const style = cfg.style || S.bondStyle;
      const line = style === 'line';
      const r = cfg.radius ?? (line ? S.lineRadius : S.bondRadius);
      const mode = cfg.color || S.bondColor;
      const split = mode === 'split';
      dir.set(B.pos[0] - A.pos[0], B.pos[1] - A.pos[1], B.pos[2] - A.pos[2]);
      const L = dir.length(); dir.divideScalar(L);
      const at = s => [A.pos[0] + dir.x * s, A.pos[1] + dir.y * s, A.pos[2] + dir.z * s];
      if (style === 'dashed') {
        const period = Math.max(0.26, r * 5), dash = period * 0.55;
        const n = Math.max(1, Math.floor(L / period));
        const off = (L - n * period) / 2 + (period - dash) / 2;
        for (let k = 0; k < n; k++) {
          const s0 = off + k * period, s1 = s0 + dash, half = (s0 + s1) / 2 < L / 2 ? A : B;
          push(at(s0), at(s1), r * 0.9, split ? half.color : mode, half.opacity, true);
        }
      } else if (split) {
        const mid = at(L / 2);
        push(A.pos, mid, r, A.color, A.opacity, !line);
        push(mid, B.pos, r, B.color, B.opacity, !line);
      } else {
        push(A.pos, B.pos, r, mode, Math.min(A.opacity, B.opacity), !line);
      }
    }
    this._segMeshes(segs, S);
  }

  /** Draw cylinder segments, grouped by (lit?, opacity). */
  _segMeshes(segs, S) {
    const groups = new Map();
    for (const s of segs) { const k = (s.lit ? 'L' : 'B') + s.op; (groups.get(k) || groups.set(k, []).get(k)).push(s); }
    const mat = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const d = new THREE.Vector3(), mid = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    for (const list of groups.values()) {
      const { lit, op } = list[0];
      const mesh = new THREE.InstancedMesh(this.cylGeo, lit ? this._lit(op) : this._basic(op), list.length);
      const hull = S.outline && lit && op >= 1 ? new THREE.InstancedMesh(this.cylGeo, this._hull(), list.length) : null;
      list.forEach((s, k) => {
        d.set(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
        const L = d.length();
        if (L < 1e-6) { mat.makeScale(0, 0, 0); mesh.setMatrixAt(k, mat); if (hull) hull.setMatrixAt(k, mat); return; }
        q.setFromUnitVectors(up, d.divideScalar(L));
        mid.set((s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2, (s.a[2] + s.b[2]) / 2);
        mat.compose(mid, q, sc.set(s.r, L, s.r));
        mesh.setMatrixAt(k, mat);
        mesh.setColorAt(k, col.set(s.color));
        if (hull) { const r2 = s.r * (1 + 3 * S.outlineWidth) + 0.004; mat.compose(mid, q, sc.set(r2, L, r2)); hull.setMatrixAt(k, mat); }
      });
      mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      if (op < 1) mesh.renderOrder = 4;
      this.root.add(mesh);
      if (hull) { hull.frustumCulled = false; this.root.add(hull); }
    }
  }

  _cellMesh(L, color, radius) {
    const P = (i, j, k) => fracToCart([i, j, k], L);
    const corners = [];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) corners.push(P(i, j, k));
    const edges = [[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
    const mesh = new THREE.InstancedMesh(this.cylGeo, new THREE.MeshBasicMaterial({ color }), 12);
    const mat = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    edges.forEach(([a, b], k) => {
      const A = new THREE.Vector3(...corners[a]), B = new THREE.Vector3(...corners[b]);
      const d = B.clone().sub(A), len = d.length();
      q.setFromUnitVectors(up, d.normalize());
      mat.compose(A.clone().add(B).multiplyScalar(0.5), q, new THREE.Vector3(radius, len, radius));
      mesh.setMatrixAt(k, mat);
    });
    mesh.frustumCulled = false;
    mesh.userData.disposeMaterial = true;
    return mesh;
  }

  /** Overlay the cell of a candidate (super)cell lattice, or clear it with null. */
  setPreviewLattice(L2) {
    this._clear(this.previewGroup);
    const key = L2 ? JSON.stringify(L2.map(v => v.map(x => +x.toFixed(4)))) : '';
    if (L2) {
      const m = this._cellMesh(L2, '#ff9f1c', 0.045);
      m.material.depthTest = false; m.renderOrder = 10;
      this.previewGroup.add(m);
      if (key !== this._previewKey) {            // bring the whole candidate cell into view when it changes
        const c = fracToCart([0.5, 0.5, 0.5], L2);
        let R = 0;
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
          const p = fracToCart([i, j, k], L2);
          R = Math.max(R, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
        }
        this.frame(new THREE.Vector3(...c), Math.max(R, this.boundsRadius().R) * 1.05, null);
      }
    }
    this._previewKey = key;
    this.requestRender();
  }

  /**
   * Draw crystal planes in the cell. ov = { polys:[{pts, kind:'lattice'|'cut'}], normal, centre, radius, label } or null.
   * Lattice planes are blue, the termination cut plane orange, the plane normal a magenta arrow.
   */
  setPlaneOverlay(ov) {
    this._clear(this.planeGroup);
    this.planeLayer.innerHTML = ''; this.plabels = [];
    if (!ov) { this.requestRender(); return; }
    const COL = { lattice: '#4dc2ff', cut: '#ffa94d' };
    for (const kind of ['lattice', 'cut']) {
      const list = ov.polys.filter(p => p.kind === kind);
      if (!list.length) continue;
      const pos = [], edge = [];
      for (const { pts } of list) {
        for (let i = 1; i + 1 < pts.length; i++) pos.push(...pts[0], ...pts[i], ...pts[i + 1]);
        for (let i = 0; i < pts.length; i++) edge.push(...pts[i], ...pts[(i + 1) % pts.length]);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const fill = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COL[kind], transparent: true, opacity: kind === 'cut' ? 0.3 : 0.16, side: THREE.DoubleSide, depthWrite: false }));
      fill.renderOrder = 3; fill.userData.disposeMaterial = true;
      const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(edge, 3));
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: COL[kind], transparent: true, opacity: 0.95 }));
      lines.renderOrder = 4; lines.userData.disposeMaterial = true;
      this.planeGroup.add(fill, lines);
      const c = list[0].pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]).map(x => x / list[0].pts.length);
      this.plabels.push({ pos: c, text: kind === 'cut' ? 'termination cut' : ov.label, cls: kind });
    }
    // normal arrow
    const n = new THREE.Vector3(...ov.normal).normalize(), R = ov.radius, o = new THREE.Vector3(...ov.centre);
    const len = R * 1.1, headH = R * 0.22, shaftL = len - headH;
    const mat = new THREE.MeshBasicMaterial({ color: '#ff3df2', depthTest: false, transparent: true });
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion().setFromUnitVectors(up, n);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.018, R * 0.018, shaftL, 12), mat);
    shaft.quaternion.copy(q); shaft.position.copy(o).addScaledVector(n, shaftL / 2);
    const head = new THREE.Mesh(new THREE.ConeGeometry(R * 0.06, headH, 16), mat);
    head.quaternion.copy(q); head.position.copy(o).addScaledVector(n, shaftL + headH / 2);
    shaft.renderOrder = head.renderOrder = 20; head.userData.disposeMaterial = true;
    this.planeGroup.add(shaft, head);
    const tip = o.clone().addScaledVector(n, len * 1.08);
    this.plabels.push({ pos: tip.toArray(), text: ov.normalLabel || 'normal', cls: 'normal' });
    for (const l of this.plabels) {
      const el = document.createElement('div'); el.className = 'pl-label ' + l.cls; el.textContent = l.text;
      this.planeLayer.appendChild(el); l.el = el;
    }
    this.requestRender();
  }

  /** Smoothly turn the camera to look from `dir` (target→camera) with `upHint` up. */
  animateViewFrom(dir, upHint, ms = 500) {
    const a = this.getCameraState();
    this._viewFrom(dir, upHint);
    const b = this.getCameraState();
    this.setCameraState(a);
    const qa = new THREE.Quaternion().fromArray(a.quat), qb = new THREE.Quaternion().fromArray(b.quat);
    const dq = qb.clone().multiply(qa.clone().invert());
    const id = new THREE.Quaternion();
    const offA = new THREE.Vector3(...a.pos).sub(new THREE.Vector3(...a.target));
    const lenA = offA.length(), lenB = new THREE.Vector3(...b.pos).sub(new THREE.Vector3(...b.target)).length();
    offA.normalize();
    const tA = new THREE.Vector3(...a.target), tB = new THREE.Vector3(...b.target);
    const t0 = performance.now();
    const token = this._animToken = {};
    const step = now => {
      if (this._animToken !== token) return;
      const k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      if (k >= 1) { this.setCameraState(b); return; }
      const qe = new THREE.Quaternion().slerpQuaternions(id, dq, e);
      const cam = this.camera, tgt = tA.clone().lerp(tB, e);
      cam.quaternion.copy(qe).multiply(qa);
      cam.position.copy(tgt).addScaledVector(offA.clone().applyQuaternion(qe), lenA + (lenB - lenA) * e);
      this._setUp(new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion));
      this.controls.target.copy(tgt);
      cam.lookAt(tgt);
      this.controls.update();
      this.requestRender();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Turn the view so the plane normal points up and the plane is seen from slightly above, edge-on-ish. */
  orientToNormal(normal, inPlane, tiltDeg = 24) {
    const n = new THREE.Vector3(...normal).normalize();
    const e = new THREE.Vector3(...inPlane); e.addScaledVector(n, -e.dot(n)).normalize();
    const t = THREE.MathUtils.degToRad(tiltDeg);
    const dir = e.multiplyScalar(Math.cos(t)).addScaledVector(n, Math.sin(t));
    this.animateViewFrom(dir, normal);
  }

  _buildPolyhedra() {
    const S = this.settings, m = this.model;
    const per = new Map();      // centre element → { geos, edgeSegs }
    for (const A of this.instances) {
      const cfg = S.poly[A.el];
      if (A.ghost || !cfg?.on) continue;
      const pts = [];
      for (const nbr of this.nb[A.idx]) {
        const b = m.atoms[nbr.j];
        if (S.hidden.includes(b.el)) continue;
        if (cfg.ligands && !cfg.ligands.includes(b.el)) continue;
        const p = fracToCart([b.f[0] + nbr.u[0] + A.t[0], b.f[1] + nbr.u[1] + A.t[1], b.f[2] + nbr.u[2] + A.t[2]], m.lattice);
        pts.push(new THREE.Vector3(...p));
      }
      if (pts.length < 4) continue;
      let g;
      try { g = new ConvexGeometry(pts); } catch { continue; }
      const entry = per.get(A.el) || per.set(A.el, { geos: [], edges: [] }).get(A.el);
      const c = new THREE.Color(cfg.color || A.color);
      const n = g.attributes.position.count;
      const carr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { carr[i * 3] = c.r; carr[i * 3 + 1] = c.g; carr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(carr, 3));
      g.deleteAttribute('uv');
      if (cfg.faces) entry.geos.push(g);
      if (cfg.edges) {
        const eg = new THREE.EdgesGeometry(g, 5), pos = eg.attributes.position;
        for (let i = 0; i < pos.count; i += 2) {
          entry.edges.push({ a: [pos.getX(i), pos.getY(i), pos.getZ(i)], b: [pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)], r: cfg.edgeWidth, color: cfg.edgeColor, op: 1, lit: false });
        }
      }
    }
    for (const [el, entry] of per) {
      const cfg = S.poly[el];
      if (entry.geos.length) {
        const mesh = new THREE.Mesh(mergeGeometries(entry.geos, false), new THREE.MeshLambertMaterial({
          vertexColors: true, transparent: cfg.opacity < 1, opacity: cfg.opacity, side: THREE.DoubleSide,
          depthWrite: cfg.opacity >= 0.99, flatShading: true,
        }));
        mesh.renderOrder = 2;
        mesh.userData.disposeMaterial = true;
        this.root.add(mesh);
      }
      if (entry.edges.length) this._segMeshes(entry.edges, { ...S, outline: false });
    }
  }

  rebuildHalo() {
    if (this.halo) { this.root.remove(this.halo); this.halo.dispose?.(); this.halo = null; }
    const sel = new Set(this.model.selection);
    if (!sel.size) { this.requestRender(); return; }
    const list = this.instances.filter(o => sel.has(o.id));
    if (!list.length) { this.requestRender(); return; }
    const mesh = new THREE.InstancedMesh(this.sphereGeo, this.haloMat, list.length);
    const mat = new THREE.Matrix4();
    list.forEach((o, q) => {
      const r = o.r * 1.22 + 0.035;
      mat.makeScale(r, r, r).setPosition(o.pos[0], o.pos[1], o.pos[2]);
      mesh.setMatrixAt(q, mat);
    });
    mesh.frustumCulled = false;
    this.halo = mesh; this.root.add(mesh);
    this.requestRender();
  }

  _clear(group) {
    for (const ch of [...group.children]) {
      group.remove(ch);
      if (ch.isInstancedMesh) ch.dispose();
      if (ch.geometry && ch.geometry !== this.sphereGeo && ch.geometry !== this.cylGeo) ch.geometry.dispose();
      if (ch.userData.disposeMaterial) ch.material.dispose?.();
    }
    if (group === this.root) this.halo = null;
  }

  // ------------------------------------------------------------ gizmo
  setGizmo(mode) {
    this.gizmoMode = mode;
    this.updatePivot();
  }
  updatePivot() {
    if (this.dragging) return;
    const c = this.model.centroid();
    const sel = new Set(this.model.selection);
    const shown = this.instances.filter(o => sel.has(o.id) && o.primary);
    let p = c;
    if (shown.length) {
      p = [0, 0, 0];
      for (const o of shown) { p[0] += o.pos[0]; p[1] += o.pos[1]; p[2] += o.pos[2]; }
      p = p.map(x => x / shown.length);
    }
    if (!p || !this.gizmoMode || !sel.size) {
      this.transform.detach();
      this.requestRender();
      return;
    }
    this.pivot.position.set(p[0], p[1], p[2]);
    this.pivot.quaternion.identity();
    this.transform.attach(this.pivot);
    this.transform.setMode(this.gizmoMode);
    this.transform.setSpace('world');
    this.requestRender();
  }
  _wireGizmo() {
    const T = this.transform;
    let start = null;
    T.addEventListener('dragging-changed', e => {
      this.controls.enabled = !e.value;
      if (e.value) {
        this.model.beginDrag();
        this.dragging = true;
        start = { pos: this.pivot.position.clone(), center: this.pivot.position.toArray() };
      } else {
        this.dragging = false;
        this.model.endDrag();
        start = null;
      }
    });
    T.addEventListener('objectChange', () => {
      if (!start) return;
      if (this.gizmoMode === 'translate') {
        const d = this.pivot.position.clone().sub(start.pos);
        const snap = this.snap;
        if (snap) d.set(Math.round(d.x / snap) * snap, Math.round(d.y / snap) * snap, Math.round(d.z / snap) * snap);
        this.model.dragCart([d.x, d.y, d.z]);
      } else {
        const q = this.pivot.quaternion;
        const s = Math.hypot(q.x, q.y, q.z);
        if (s < 1e-9) { this.model.dragRotate([0, 0, 1], 0, start.center); return; }
        this.model.dragRotate([q.x / s, q.y / s, q.z / s], 2 * Math.atan2(s, q.w), start.center);
      }
    });
  }
  setSnap(v) { this.snap = v || 0; }

  // ------------------------------------------------------------ camera
  get target() { return this.controls.target; }

  /** OrbitControls caches the up-vector rotation at construction; refresh it when we change `up`. */
  _setUp(v) {
    this.persp.up.copy(v); this.ortho.up.copy(v);
    this.controls._quat.setFromUnitVectors(v, new THREE.Vector3(0, 1, 0));
    this.controls._quatInverse.copy(this.controls._quat).invert();
  }

  setProjection(persp) {
    const old = this.camera;
    const d = old.position.distanceTo(this.controls.target);
    if (persp && old === this.ortho) {
      const viewH = (this.ortho.top - this.ortho.bottom) / this.ortho.zoom;
      const dist = viewH / (2 * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)));
      const dir = old.position.clone().sub(this.controls.target).normalize();
      this.persp.position.copy(this.controls.target).addScaledVector(dir, dist);
      this.persp.quaternion.copy(old.quaternion);
      this.camera = this.persp;
    } else if (!persp && old === this.persp) {
      const viewH = 2 * d * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
      this._orthoH = viewH;
      this.ortho.zoom = 1;
      this.ortho.position.copy(old.position);
      this.ortho.quaternion.copy(old.quaternion);
      this.camera = this.ortho;
      this.resize();
    }
    this.controls.object = this.camera;
    this.transform.camera = this.camera;
    this.controls.update();
    this.requestRender();
  }

  /** Which mouse button does what: 'rotate' = left rotates / right pans, 'pan' = left pans / right rotates. */
  setNavigation(kind) {
    this.controls.mouseButtons = kind === 'pan'
      ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
      : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  }

  /** Rotate the structure about a world axis through the view target by `theta` (radians, right-handed). */
  rotateView(axis, theta) {
    const ax = axis.isVector3 ? axis.clone() : new THREE.Vector3(...axis);
    if (ax.lengthSq() < 1e-12 || !isFinite(theta)) return;
    const q = new THREE.Quaternion().setFromAxisAngle(ax.normalize(), -theta);     // the camera moves the other way
    const cam = this.camera, t = this.controls.target;
    cam.position.sub(t).applyQuaternion(q).add(t);
    cam.quaternion.premultiply(q);
    this._setUp(new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion));
    cam.lookAt(t);
    this.controls.update();
    this.requestRender();
  }

  boundsRadius() {
    const L = this.model.lattice;
    const c = fracToCart([0.5, 0.5, 0.5], L);
    let R = 0;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
      const p = fracToCart([i, j, k], L);
      R = Math.max(R, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
    }
    for (const o of this.instances) R = Math.max(R, Math.hypot(o.pos[0] - c[0], o.pos[1] - c[1], o.pos[2] - c[2]) + o.r);
    return { c, R };
  }

  fit(keepDirection = true) {
    const { c, R } = this.boundsRadius();
    this.frame(new THREE.Vector3(...c), R, keepDirection ? null : new THREE.Vector3(1, 0.7, 1.2));
  }

  frame(center, R, dirOverride) {
    const cam = this.camera;
    const dir = dirOverride ? dirOverride.clone().normalize() : cam.position.clone().sub(this.controls.target).normalize();
    if (!isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(1, 0.7, 1.2).normalize();
    this.controls.target.copy(center);
    if (cam === this.persp) {
      const dist = (R * 1.15) / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2));
      cam.position.copy(center).addScaledVector(dir, dist);
      cam.near = Math.max(dist / 500, 0.01); cam.far = dist * 20; cam.updateProjectionMatrix();
    } else {
      this._orthoH = R * 2.4; cam.zoom = 1; this.resize();
      cam.position.copy(center).addScaledVector(dir, R * 6);
    }
    cam.lookAt(center);
    this.controls.update();
    this.requestRender();
  }

  focusSelection() {
    const sel = new Set(this.model.selection);
    const list = this.instances.filter(o => sel.has(o.id));
    if (!list.length) return this.fit();
    const c = [0, 0, 0];
    list.forEach(o => { c[0] += o.pos[0]; c[1] += o.pos[1]; c[2] += o.pos[2]; });
    const cc = new THREE.Vector3(c[0] / list.length, c[1] / list.length, c[2] / list.length);
    let R = 2;
    list.forEach(o => { R = Math.max(R, cc.distanceTo(new THREE.Vector3(...o.pos)) + o.r + 1.5); });
    this.frame(cc, R, null);
  }

  /** Look along lattice vector `axis` (0=a,1=b,2=c); sign −1 looks from the opposite side. */
  viewAlong(axis, sign = 1) {
    const L = this.model.lattice;
    const v = new THREE.Vector3(...L[axis]).normalize().multiplyScalar(sign);
    this._viewFrom(v, axis === 2 ? L[1] : L[2]);
  }
  /** Look along the reciprocal vector a*, b* or c* (the normal of the bc, ca or ab plane). */
  viewNormal(axis, sign = 1) {
    const L = this.model.lattice;
    const n = cross(L[(axis + 1) % 3], L[(axis + 2) % 3]);
    if (dot(n, L[axis]) < 0) for (let k = 0; k < 3; k++) n[k] = -n[k];
    this._viewFrom(new THREE.Vector3(...n).normalize().multiplyScalar(sign), axis === 2 ? L[1] : L[2]);
  }
  /** Turn (animated) to look from the side of the cartesian vector `dir`; "up" is lattice c (or b when c is along the view). */
  viewAlongVector(dir, sign = 1) {
    const L = this.model.lattice;
    const v = new THREE.Vector3(...dir).normalize().multiplyScalar(sign);
    const c = new THREE.Vector3(...L[2]).normalize();
    const hint = Math.abs(c.dot(v)) > 0.98 ? L[1] : L[2];
    this.animateViewFrom(v, hint, 420);
  }
  viewIso() {
    this._setUp(new THREE.Vector3(0, 1, 0));
    const { c, R } = this.boundsRadius();
    this.frame(new THREE.Vector3(...c), R, new THREE.Vector3(1, 0.7, 1.2));
  }
  _viewFrom(dir, upHint) {
    // make "up" perpendicular to the viewing direction
    const up = new THREE.Vector3(...upHint);
    up.addScaledVector(dir, -up.dot(dir));
    if (up.lengthSq() < 1e-6) up.set(0, 1, 0).addScaledVector(dir, -dir.y);
    up.normalize();
    this._setUp(up);
    const { c, R } = this.boundsRadius();
    this.frame(new THREE.Vector3(...c), R, dir);
  }
  /** Roll the view about the viewing direction. */
  roll(deg) {
    const cam = this.camera;
    const dir = this.controls.target.clone().sub(cam.position).normalize();
    const up = cam.up.clone().applyAxisAngle(dir, THREE.MathUtils.degToRad(deg));
    this._setUp(up);
    cam.lookAt(this.controls.target);
    this.controls.update();
    this.requestRender();
  }

  // ------------------------------------------------------------ picking
  _ray(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc.ray;
  }
  pick(clientX, clientY) { return this._pickRay(this._ray(clientX, clientY)); }
  _pickRay(ray) {
    let best = null, bestT = Infinity;
    const o = ray.origin, d = ray.direction;
    for (let q = 0; q < this.instances.length; q++) {
      const I = this.instances[q];
      const ox = o.x - I.pos[0], oy = o.y - I.pos[1], oz = o.z - I.pos[2];
      const b = ox * d.x + oy * d.y + oz * d.z;
      const c = ox * ox + oy * oy + oz * oz - I.r * I.r;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t < bestT) { bestT = t; best = q; }
    }
    return best === null ? null : { q: best, inst: this.instances[best], t: bestT };
  }
  screenOf(pos) {
    const v = new THREE.Vector3(pos[0], pos[1], pos[2]).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return [rect.left + (v.x * 0.5 + 0.5) * rect.width, rect.top + (-v.y * 0.5 + 0.5) * rect.height, v.z];
  }
  idsWhere(test, visibleOnly = false) {
    const ids = new Set();
    this.camera.updateMatrixWorld();
    for (let q = 0; q < this.instances.length; q++) {
      const I = this.instances[q];
      const [x, y, z] = this.screenOf(I.pos);
      if (z > 1 || z < -1) continue;
      if (!test(x, y)) continue;
      if (visibleOnly) {
        const hit = this._pickRay(this._ray(x, y));
        if (!hit || hit.inst.id !== I.id) continue;
      }
      ids.add(I.id);
    }
    return [...ids];
  }
  planePoint(clientX, clientY, point) {
    const ray = this._ray(clientX, clientY);
    const n = new THREE.Vector3(); this.camera.getWorldDirection(n);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...point));
    const out = new THREE.Vector3();
    return ray.intersectPlane(plane, out) ? out.toArray() : null;
  }
  cameraBasis() {
    this.camera.updateMatrixWorld();
    const e = this.camera.matrixWorld.elements;
    return { right: [e[0], e[1], e[2]], up: [e[4], e[5], e[6]], fwd: [-e[8], -e[9], -e[10]] };
  }

  // ------------------------------------------------------------ iso-surfaces
  refreshIso() {
    this._clear(this.isoGroup);
    const iso = this.settings.iso, vol = this.model.volumetric;
    if (!iso || !vol) { this.requestRender(); return; }
    const S = this.settings;
    const shifts = [];
    const r = S.range.map(x => [Math.floor(x[0] + 1e-6), Math.ceil(x[1] - 1e-6) - 1]);
    for (let i = r[0][0]; i <= r[0][1]; i++) for (let j = r[1][0]; j <= r[1][1]; j++) for (let k = r[2][0]; k <= r[2][1]; k++) shifts.push([i, j, k]);
    if (!shifts.length) shifts.push([0, 0, 0]);
    const mk = (level, negate, color) => {
      const { geometry, truncated } = buildIsoGeometry(vol, this.model.lattice, level, negate, shifts);
      if (truncated) this.dispatchEvent(new CustomEvent('warn', { detail: 'Isosurface truncated (too many triangles); raise the iso-level.' }));
      const mat = new THREE.MeshPhongMaterial({ color, side: THREE.DoubleSide, transparent: iso.opacity < 1, opacity: iso.opacity, shininess: 50, depthWrite: iso.opacity >= 1 });
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.renderOrder = 1;
      mesh.userData.disposeMaterial = true;
      this.isoGroup.add(mesh);
    };
    mk(iso.level, false, iso.posColor);
    if (iso.showNeg) mk(-iso.level, true, iso.negColor);
    this.requestRender();
  }

  // ------------------------------------------------------------ render
  render() {
    const cam = this.camera;
    this.key.position.copy(cam.position).sub(this.controls.target).normalize().add(new THREE.Vector3(-0.35, 0.6, 0)).normalize().multiplyScalar(10).add(this.controls.target);
    this.key.target.position.copy(this.controls.target);
    this.renderer.render(this.scene, cam);
    this._updateLabels();
    this._updateAxes();
    this.dispatchEvent(new Event('rendered'));
  }

  _updateLabels() {
    if (!this.labels.length && !this.mlabels.length && !this.plabels.length) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    const place = (el, pos) => {
      v.set(pos[0], pos[1], pos[2]).project(this.camera);
      if (v.z > 1) { el.style.display = 'none'; return; }
      el.style.display = '';
      el.style.transform = `translate(${(v.x * 0.5 + 0.5) * rect.width}px, ${(-v.y * 0.5 + 0.5) * rect.height}px) translate(-50%,-50%)`;
    };
    for (const l of this.labels) { const I = this.instances[l.q]; if (I) place(l.el, I.pos); }
    for (const l of this.mlabels) place(l.el, l.pos);
    for (const l of this.plabels) place(l.el, l.pos);
  }

  /**
   * 3D overlay for the Measure tool. vis = null | { points:[{pos,r}], lines:[[a,b]], arcs:[[p,...]], labels:[{pos,text,cls}] }
   * Drawn on top of everything (no depth test) in cyan.
   */
  setMeasure(vis) {
    this._clear(this.measureGroup);
    this.measureLayer.innerHTML = ''; this.mlabels = [];
    if (!vis) { this.requestRender(); return; }
    const segs = [];
    for (const [a, b] of vis.lines) segs.push({ a, b, r: 0.035 });
    for (const arc of vis.arcs) for (let i = 0; i + 1 < arc.length; i++) segs.push({ a: arc[i], b: arc[i + 1], r: 0.022 });
    if (segs.length) {
      const mat = new THREE.MeshBasicMaterial({ color: '#00e5ff', depthTest: false, transparent: true, opacity: 0.95 });
      const mesh = new THREE.InstancedMesh(this.cylGeo, mat, segs.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      const d = new THREE.Vector3(), mid = new THREE.Vector3(), sc = new THREE.Vector3();
      segs.forEach((s, k) => {
        d.set(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
        const L = d.length();
        if (L < 1e-6) { m4.makeScale(0, 0, 0); mesh.setMatrixAt(k, m4); return; }
        q.setFromUnitVectors(up, d.divideScalar(L));
        mid.set((s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2, (s.a[2] + s.b[2]) / 2);
        m4.compose(mid, q, sc.set(s.r, L, s.r));
        mesh.setMatrixAt(k, m4);
      });
      mesh.frustumCulled = false; mesh.renderOrder = 20; mesh.userData.disposeMaterial = true;
      this.measureGroup.add(mesh);
    }
    if (vis.points.length) {
      const ring = new THREE.InstancedMesh(this.sphereGeo, new THREE.MeshBasicMaterial({ color: '#00e5ff', side: THREE.BackSide }), vis.points.length);
      const m4 = new THREE.Matrix4();
      vis.points.forEach((p, k) => { const r = p.r * 1.3 + 0.06; m4.makeScale(r, r, r).setPosition(p.pos[0], p.pos[1], p.pos[2]); ring.setMatrixAt(k, m4); });
      ring.frustumCulled = false; ring.userData.disposeMaterial = true;
      this.measureGroup.add(ring);
    }
    for (const l of vis.labels) {
      const el = document.createElement('div');
      el.className = 'm-label ' + (l.cls || '');
      el.textContent = l.text;
      this.measureLayer.appendChild(el);
      this.mlabels.push({ el, pos: l.pos });
    }
    this.requestRender();
  }

  /** Clickable axes gizmo: filled tip = look along +axis, hollow tip = look from the opposite side. */
  _updateAxes() {
    const svg = this.axes; if (!svg) return;
    const { right, up, fwd } = this.cameraBasis();
    const L = this.model.lattice;
    const cols = ['#ff5d5d', '#4ddc78', '#5da8ff'], names = ['a', 'b', 'c'];
    const C = 65, LEN = 40;
    const items = L.map((v, i) => {
      const n = norm(v); const u = [v[0] / n, v[1] / n, v[2] / n];
      return { i, x: dot(u, right), y: dot(u, up), z: dot(u, fwd) };
    }).sort((p, q) => q.z - p.z);
    let h = `<circle cx="${C}" cy="${C}" r="3" fill="#8a93a3"/>`;
    for (const it of items) {
      const x = C + it.x * LEN, y = C - it.y * LEN;
      const nx = C - it.x * LEN * 0.5, ny = C + it.y * LEN * 0.5;
      h += `<g data-axis="${it.i}" data-sign="-1" class="ax-neg"><line x1="${C}" y1="${C}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${cols[it.i]}" stroke-opacity=".45" stroke-width="1.6" stroke-dasharray="2 3"/><circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="7" fill="none" stroke="${cols[it.i]}" stroke-opacity=".7" stroke-width="1.5"/><title>View from −${names[it.i]}</title></g>`;
      h += `<g data-axis="${it.i}" data-sign="1" class="ax-pos"><line x1="${C}" y1="${C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${cols[it.i]}" stroke-width="3" stroke-linecap="round"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="11" fill="${cols[it.i]}"/><text x="${x.toFixed(1)}" y="${(y + 4.5).toFixed(1)}" fill="#111" font-size="13" font-weight="700" text-anchor="middle">${names[it.i]}</text><title>View along +${names[it.i]}</title></g>`;
    }
    svg.innerHTML = h;
  }

  screenshot(scale = 2, transparent = false) {
    const prevPR = this.renderer.getPixelRatio();
    const T = this.transform.getHelper();
    const haloWas = this.halo ? this.halo.visible : true;
    if (this.halo) this.halo.visible = false;
    this.previewGroup.visible = false;
    T.visible = false;
    this.renderer.setPixelRatio(prevPR * scale);
    this.renderer.setClearColor(new THREE.Color(this.settings.bg), transparent ? 0 : 1);
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight, false);
    this.render();
    return new Promise(res => {
      this.renderer.domElement.toBlob(blob => {
        this.renderer.setPixelRatio(prevPR);
        this.renderer.setClearColor(new THREE.Color(this.settings.bg), 1);
        this.renderer.setSize(this.container.clientWidth, this.container.clientHeight, false);
        this.renderer.domElement.style.width = this.container.clientWidth + 'px';
        this.renderer.domElement.style.height = this.container.clientHeight + 'px';
        T.visible = true;
        this.previewGroup.visible = true;
        if (this.halo) this.halo.visible = haloWas;
        this.requestRender();
        res(blob);
      }, 'image/png');
    });
  }
}
