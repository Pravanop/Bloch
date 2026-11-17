// Surface slabs from a bulk crystal: (hkl) cut → surface cell, atomic layers, terminations, vacuum, frozen layers.
import { invert, fracToCart, cross, dot, norm, sub, scale, volume } from './crystal.js';

export const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };

/** Integer vectors t1, t2, t3 with g·t1 = 1 and g·t2 = g·t3 = 0, via unimodular column operations (g has gcd 1). */
function completeBasis(g) {
  const r = g.slice();
  const cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const nonzero = () => r.filter(x => x !== 0).length;
  while (nonzero() > 1) {
    let p = -1;
    for (let i = 0; i < 3; i++) if (r[i] !== 0 && (p < 0 || Math.abs(r[i]) < Math.abs(r[p]))) p = i;
    for (let j = 0; j < 3; j++) {
      if (j === p || r[j] === 0) continue;
      const q = Math.trunc(r[j] / r[p]);
      r[j] -= q * r[p];
      cols[j] = cols[j].map((x, k) => x - q * cols[p][k]);
    }
  }
  const p = r.findIndex(x => x !== 0);
  if (r[p] < 0) cols[p] = cols[p].map(x => -x);
  const rest = [0, 1, 2].filter(i => i !== p);
  return { t1: cols[p], t2: cols[rest[0]], t3: cols[rest[1]] };
}

const comb = (c, L) => [0, 1, 2].map(k => c[0] * L[0][k] + c[1] * L[1][k] + c[2] * L[2][k]);

/**
 * Surface basis for plane (hkl): integer rows u, v (in the plane, Gauss-reduced) and w (one layer step up),
 * with det = +1 so that M·L is a primitive description of the same crystal.
 */
export function surfaceBasis(L, hkl) {
  const g0 = hkl.map(Math.round);
  if (g0.every(x => x === 0)) throw new Error('Miller indices cannot all be zero');
  const gg = gcd(gcd(g0[0], g0[1]), g0[2]);
  const g = g0.map(x => x / gg);
  let { t1, t2, t3 } = completeBasis(g);
  const cart = c => comb(c, L);

  // Lagrange–Gauss reduction of the in-plane pair
  let u = t2, v = t3;
  for (let it = 0; it < 100; it++) {
    const cu = cart(u), cv = cart(v);
    if (dot(cu, cu) > dot(cv, cv)) { [u, v] = [v, u]; continue; }
    const mu = Math.round(dot(cu, cv) / dot(cu, cu));
    if (mu === 0) break;
    v = v.map((x, k) => x - mu * u[k]);
  }
  // unit normal (parallel to the plane normal), then take the in-plane part of w as small as possible
  let w = t1;
  const cu = cart(u), cv = cart(v);
  let n = cross(cu, cv); n = scale(n, 1 / norm(n));
  const cw = cart(w);
  const wp = sub(cw, scale(n, dot(cw, n)));
  // solve wp = x cu + y cv
  const uu = dot(cu, cu), uv = dot(cu, cv), vv = dot(cv, cv), bu = dot(wp, cu), bv = dot(wp, cv);
  const det = uu * vv - uv * uv;
  const x = (bu * vv - bv * uv) / det, y = (bv * uu - bu * uv) / det;
  w = w.map((c, k) => c - Math.round(x) * u[k] - Math.round(y) * v[k]);
  // right-handed
  let M = [u, v, w];
  const dc = dot(cross(cart(u), cart(v)), cart(w));
  if (dc < 0) { v = v.map(c => -c); M = [u, v, w]; }
  const cu2 = cart(M[0]), cv2 = cart(M[1]), cw2 = cart(M[2]);
  n = cross(cu2, cv2); const area = norm(n); n = scale(n, 1 / area);
  const d = dot(cw2, n);
  return { hkl: g, M, area, d, n, cu: cu2, cv: cv2, cw: cw2 };
}

/** Express the (unimodular-transformed) cell in a frame with u along x and the normal along z. */
function surfaceFrame(sb) {
  const e1 = scale(sb.cu, 1 / norm(sb.cu));
  const e3 = sb.n;
  const e2 = cross(e3, e1);
  const to = p => [dot(p, e1), dot(p, e2), dot(p, e3)];
  return { u: to(sb.cu), v: to(sb.cv), w: to(sb.cw), to };
}

/** "SrTiO3"-style formula; elements ordered as `order` (first appearance in the structure) so cations come first. */
const formulaOf = (list, order = []) => {
  const cnt = {};
  for (const e of list) cnt[e] = (cnt[e] || 0) + 1;
  const rank = e => (order.includes(e) ? order.indexOf(e) : 99);
  return Object.keys(cnt).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map(e => e + (cnt[e] > 1 ? cnt[e] : '')).join('');
};

/**
 * Analyse the layers of the bulk perpendicular to (hkl).
 * structure: { lattice, atoms:[{el,f}] }, nb: optional neighbour list (view.nb) for broken-bond counts.
 */
export function analyzeSurface(structure, hkl, tol = 0.2, nb = null) {
  const L = structure.lattice, atoms = structure.atoms;
  const sb = surfaceBasis(L, hkl);
  const fr = surfaceFrame(sb);
  const elOrder = [...new Set(atoms.map(a => a.el))];
  const Minv = invert(sb.M);
  const d = sb.d;
  const pts = atoms.map((a, i) => {
    let f = [0, 1, 2].map(c => a.f[0] * Minv[0][c] + a.f[1] * Minv[1][c] + a.f[2] * Minv[2][c]);
    f = f.map(x => x - Math.floor(x + 1e-9));
    return { i, el: a.el, f, z: f[2] * d, sd: a.sd, mag: a.mag ? fr.to(a.mag) : undefined };        // a moment turns with the cell into the slab frame
  });
  const n = pts.length;
  if (!n) throw new Error('The structure has no atoms');
  const order = pts.map((_, k) => k).sort((a, b) => pts[a].z - pts[b].z);
  let start = 0;
  for (let k = 0; k < n; k++) {
    const cur = pts[order[k]].z, prev = k ? pts[order[k - 1]].z : pts[order[n - 1]].z - d;
    if (cur - prev > tol) { start = k; break; }
  }
  const seq = [];
  for (let t = 0; t < n; t++) {
    const k = order[(start + t) % n], wrap = start + t >= n ? 1 : 0;
    seq.push({ k, wrap, z: pts[k].z + wrap * d });
  }
  const clusters = [];
  for (const s of seq) {
    const last = clusters[clusters.length - 1];
    if (last && s.z - last.hi <= tol) { last.atoms.push({ k: s.k, wrap: s.wrap }); last.hi = s.z; }
    else clusters.push({ atoms: [{ k: s.k, wrap: s.wrap }], lo: s.z, hi: s.z });
  }
  const K = clusters.length;
  clusters.forEach(c => {
    c.h = (c.lo + c.hi) / 2;
    c.formula = formulaOf(c.atoms.map(a => pts[a.k].el), elOrder);
  });

  // terminations: bottom cluster s, cut half-way through the gap below it
  const terminations = clusters.map((c, s) => {
    const prevHi = s === 0 ? clusters[K - 1].hi - d : clusters[s - 1].hi;
    const gap = c.lo - prevHi;
    return { s, gap, cut: (prevHi + c.lo) / 2, bottom: c.formula, top: clusters[(s + K - 1) % K].formula, broken: null };
  });

  if (nb && nb.length === n && K > 0) {
    // heights of the original atoms along the normal; every bond crossing a cut plane (any period) counts
    const hz = atoms.map(a => dot(fracToCart(a.f, L), sb.n));
    for (const t of terminations) {
      let count = 0;
      atoms.forEach((a, i) => {
        for (const e of nb[i]) {
          const b = atoms[e.j];
          const zb = dot(fracToCart([b.f[0] + e.u[0], b.f[1] + e.u[1], b.f[2] + e.u[2]], L), sb.n);
          const lo = Math.min(hz[i], zb), hi = Math.max(hz[i], zb);
          const m = Math.ceil((hi - t.cut) / d - 1e-9) - Math.floor((lo - t.cut) / d + 1e-9) - 1;
          if (m > 0) count += m;
        }
      });
      t.broken = count / 2;
    }
  }

  return { sb, fr, Minv, pts, clusters, K, d, area: sb.area, terminations, tol, elOrder, bulkVolume: volume(L) };
}

/** How many layers (from termination s) are needed for at least `thickness` Å between outer atom planes. */
export function layersForThickness(sa, s, thickness) {
  const { clusters, K, d } = sa;
  const height = m => ({ lo: clusters[m % K].lo + Math.floor(m / K) * d, hi: clusters[m % K].hi + Math.floor(m / K) * d });
  for (let n = 1; n < 400; n++) {
    const span = height(s + n - 1).hi - height(s).lo;
    if (span >= thickness - 1e-9) return n;
  }
  return 400;
}

/**
 * Assemble a slab.
 * opts: { s (bottom layer index), layers | thickness, symmetric, vacuum, position:'center'|'bottom', repeat:[nx,ny],
 *         freezeBottom, freezeTop, title }
 */
export function buildSlab(sa, opts) {
  const { clusters, K, d, fr, pts } = sa;
  const s = ((opts.s ?? 0) % K + K) % K;
  let n = opts.thickness != null ? layersForThickness(sa, s, opts.thickness) : Math.max(1, Math.round(opts.layers || 1));
  if (opts.symmetric && K > 1) while ((n - 1) % K !== 0) n++;          // same kind of layer at both faces
  const [nx, ny] = (opts.repeat || [1, 1]).map(x => Math.max(1, Math.round(x)));
  const vac = Math.max(0, opts.vacuum ?? 15);
  const fb = Math.max(0, Math.round(opts.freezeBottom || 0)), ft = Math.max(0, Math.round(opts.freezeTop || 0));

  const raw = [];
  for (let t = 0; t < n; t++) {
    const m = s + t, period = Math.floor(m / K), cl = clusters[m % K];
    for (const { k, wrap } of cl.atoms) {
      const p = pts[k];
      const fc = p.f[2] + wrap + period;
      const r = [0, 1, 2].map(c => p.f[0] * fr.u[c] + p.f[1] * fr.v[c] + fc * fr.w[c]);
      raw.push({ el: p.el, r, layer: t, sd: p.sd, mag: p.mag });
    }
  }
  const zs = raw.map(a => a.r[2]);
  const zmin = Math.min(...zs), zmax = Math.max(...zs);
  const span = zmax - zmin;
  const Lc = span + vac;
  const z0 = opts.position === 'bottom' ? 0 : vac / 2;
  const A = fr.u.map(x => x * nx), B = fr.v.map(x => x * ny), C = [0, 0, Lc || 1];
  const lattice = [A, B, C];
  const Linv = invert(lattice);

  const atoms = [];
  for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
    for (const a of raw) {
      const r = [a.r[0] + ix * fr.u[0] + iy * fr.v[0], a.r[1] + ix * fr.u[1] + iy * fr.v[1], a.r[2] - zmin + z0];
      let f = [0, 1, 2].map(c => r[0] * Linv[0][c] + r[1] * Linv[1][c] + r[2] * Linv[2][c]);
      f[0] -= Math.floor(f[0] + 1e-9); f[1] -= Math.floor(f[1] + 1e-9);
      const at = { el: a.el, f };
      const frozen = a.layer < fb || a.layer >= n - ft;
      if (frozen) at.sd = [false, false, false]; else if (a.sd) at.sd = a.sd.slice();
      if (a.mag) at.mag = a.mag.slice();
      atoms.push(at);
    }
  }
  const [h, k, l] = sa.sb.hkl;
  return {
    structure: { title: opts.title || `(${h}${k}${l}) slab`, lattice, periodic: true, atoms },
    info: { layers: n, K, span, cLength: Lc, count: atoms.length, formula: formulaOf(atoms.map(a => a.el), sa.elOrder), frozen: atoms.filter(a => a.sd && a.sd.some(x => !x)).length,
      bottom: clusters[s].formula, top: clusters[(s + n - 1) % K].formula },
  };
}

// ---------------------------------------------------------------- plane drawing helpers

/** Values v (g·f = v) of the planes of the family that cross the unit cell; offset shifts them (0 = lattice planes). */
export function planeValues(g, offset = 0, max = 14) {
  const vals = [];
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) vals.push(g[0] * i + g[1] * j + g[2] * k);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const off = ((offset % 1) + 1) % 1;
  const out = [];
  for (let v = Math.ceil(lo - off - 1e-9); v + off <= hi + 1e-9; v++) out.push(v + off);
  return out.slice(0, max);
}

/** Intersection of the plane g·f = value with the unit cell, as ordered cartesian points (null if it is a point/line or misses). */
export function planePolygon(L, g, value) {
  const corner = (i, j, k) => [i, j, k];
  const pts = [];
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
    const f0 = corner(i, j, k);
    for (let axis = 0; axis < 3; axis++) {
      if (f0[axis] === 1) continue;
      const f1 = f0.slice(); f1[axis] = 1;
      const s0 = g[0] * f0[0] + g[1] * f0[1] + g[2] * f0[2] - value, s1 = g[0] * f1[0] + g[1] * f1[1] + g[2] * f1[2] - value;
      if (s0 === s1 || s0 * s1 > 1e-12) continue;
      const t = s0 / (s0 - s1);
      const f = [0, 1, 2].map(c => f0[c] + t * (f1[c] - f0[c]));
      if (!pts.some(p => Math.hypot(p[0] - f[0], p[1] - f[1], p[2] - f[2]) < 1e-9)) pts.push(f);
    }
  }
  if (pts.length < 3) return null;
  const cart = pts.map(f => fracToCart(f, L));
  const c = [0, 1, 2].map(k => cart.reduce((a, p) => a + p[k], 0) / cart.length);
  const Linv = invert(L);
  let n = [0, 1, 2].map(k => g[0] * Linv[k][0] + g[1] * Linv[k][1] + g[2] * Linv[k][2]);     // reciprocal-space normal in cartesian
  n = scale(n, 1 / norm(n));
  const e1 = sub(cart[0], c); const e1n = scale(e1, 1 / (norm(e1) || 1));
  const e2 = cross(n, e1n);
  return cart.map(p => ({ p, a: Math.atan2(dot(sub(p, c), e2), dot(sub(p, c), e1n)) })).sort((x, y) => x.a - y.a).map(x => x.p);
}

/** Everything the 3D overlay needs for a plane (hkl) in the current cell. */
export function planeOverlay(L, sa, termIndex) {
  const g = sa.sb.hkl;
  const polys = [];
  for (const v of planeValues(g, 0)) { const pts = planePolygon(L, g, v); if (pts) polys.push({ pts, kind: 'lattice', v }); }
  const t = sa.terminations[termIndex];
  if (t) for (const v of planeValues(g, t.cut / sa.d)) { const pts = planePolygon(L, g, v); if (pts) polys.push({ pts, kind: 'cut', v }); }
  const centre = fracToCart([0.5, 0.5, 0.5], L);
  let R = 0;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) { const p = fracToCart([i, j, k], L); R = Math.max(R, Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2])); }
  return { polys, normal: sa.sb.n, centre, radius: R, inPlane: sa.sb.cu };
}
