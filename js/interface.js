// Stacking two slabs into an interface: 2D cell matching, strain sharing, gap / vacuum / registry.
// A slab here is { lattice, atoms:[{el, f, sd?}] } with its stacking direction along a×b (the slab builder makes c ⟂ ab).
import { fracToCart, cross, dot, norm, scale, invert } from './crystal.js';

const D2R = Math.PI / 180;

// ---------------------------------------------------------------- 2×2 helpers (rows are vectors)
const m2mul = (A, B) => [[A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1]], [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1]]];
const m2det = A => A[0][0] * A[1][1] - A[0][1] * A[1][0];
const m2inv = A => { const d = m2det(A); return [[A[1][1] / d, -A[0][1] / d], [-A[1][0] / d, A[0][0] / d]]; };
const m2T = A => [[A[0][0], A[1][0]], [A[0][1], A[1][1]]];
const len2 = v => Math.hypot(v[0], v[1]);
const dot2 = (u, v) => u[0] * v[0] + u[1] * v[1];

/** sqrt of a symmetric positive-definite 2×2. */
function sqrtSym2(S) {
  const s = Math.sqrt(Math.max(m2det(S), 0)), t = Math.sqrt(S[0][0] + S[1][1] + 2 * s);
  return [[(S[0][0] + s) / t, S[0][1] / t], [S[1][0] / t, (S[1][1] + s) / t]];
}
/** Principal stretches of a 2×2 deformation (column convention): singular values of F. */
function stretches(F) {
  const S = m2mul(F, m2T(F));
  const tr = S[0][0] + S[1][1], det = m2det(S), disc = Math.sqrt(Math.max(tr * tr / 4 - det, 0));
  return [Math.sqrt(Math.max(tr / 2 + disc, 0)), Math.sqrt(Math.max(tr / 2 - disc, 0))];
}
/** Rotation angle (deg) and symmetric stretch of F = V·R. */
function polarLeft(F) {
  const V = sqrtSym2(m2mul(F, m2T(F)));
  const R = m2mul(m2inv(V), F);
  return { V, R, theta: Math.atan2(R[1][0], R[0][0]) / D2R };
}

// ---------------------------------------------------------------- slab geometry
export function slabFrame(L) {
  const n0 = cross(L[0], L[1]);
  const n = scale(n0, 1 / norm(n0));
  const e1 = scale(L[0], 1 / norm(L[0]));
  const e2 = cross(n, e1);
  return { e1, e2, n, to: p => [dot(p, e1), dot(p, e2), dot(p, n)] };
}

/** In-plane description: 2D basis rows, atoms with 2D positions and heights along the normal. */
export function slab2D(st) {
  const fr = slabFrame(st.lattice);
  const a = fr.to(st.lattice[0]), b = fr.to(st.lattice[1]);
  const atoms = st.atoms.map(at => {
    const r = fr.to(fracToCart(at.f, st.lattice));
    return { el: at.el, p: [r[0], r[1]], z: r[2], sd: at.sd, mag: at.mag ? fr.to(at.mag) : undefined };
  });
  const zs = atoms.map(x => x.z);
  return { basis: [[a[0], a[1]], [b[0], b[1]]], atoms, zmin: Math.min(...zs), zmax: Math.max(...zs), area: Math.abs(a[0] * b[1] - a[1] * b[0]) };
}

/** Repeat in-plane with integer 2×2 matrix M (rows = new vectors in terms of the old a, b). */
export function supercell2D(s, M) {
  const det = Math.round(m2det(M));
  if (det <= 0) throw new Error('The in-plane supercell matrix needs a positive determinant');
  const N = m2mul(M, s.basis), Ninv = m2inv(N);
  const R = Math.abs(M[0][0]) + Math.abs(M[0][1]) + Math.abs(M[1][0]) + Math.abs(M[1][1]) + 1;
  const atoms = [];
  for (const at of s.atoms) {
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) {
      const p = [at.p[0] + i * s.basis[0][0] + j * s.basis[1][0], at.p[1] + i * s.basis[0][1] + j * s.basis[1][1]];
      const g = [p[0] * Ninv[0][0] + p[1] * Ninv[1][0], p[0] * Ninv[0][1] + p[1] * Ninv[1][1]].map(x => Math.round(x * 1e8) / 1e8);
      if (g[0] < 0 || g[0] >= 1 || g[1] < 0 || g[1] >= 1) continue;
      atoms.push({ ...at, p: [g[0] * N[0][0] + g[1] * N[1][0], g[0] * N[0][1] + g[1] * N[1][1]] });
    }
  }
  if (atoms.length !== det * s.atoms.length) throw new Error(`In-plane supercell generation found ${atoms.length} atoms, expected ${det * s.atoms.length}`);
  return { basis: N, atoms, zmin: s.zmin, zmax: s.zmax, area: s.area * det };
}

// ---------------------------------------------------------------- matching search
/** All sublattices of index ≤ maxDet as Gauss-reduced bases: [{ M (2×2 int), V (2×2 rows), det }]. */
export function candidateCells(basis, maxDet) {
  const out = [];
  for (let det = 1; det <= maxDet; det++) {
    for (let a = 1; a <= det; a++) {
      if (det % a) continue;
      const d = det / a;
      for (let b = 0; b < d; b++) {
        let M = [[a, b], [0, d]];
        for (let it = 0; it < 60; it++) {
          const V = m2mul(M, basis);
          if (dot2(V[0], V[0]) > dot2(V[1], V[1])) { M = [M[1], M[0]]; continue; }
          const mu = Math.round(dot2(V[0], V[1]) / dot2(V[0], V[0]));
          if (!mu) break;
          M = [M[0], [M[1][0] - mu * M[0][0], M[1][1] - mu * M[0][1]]];
        }
        let V = m2mul(M, basis);
        if (m2det(V) < 0) { M = [M[0], [-M[1][0], -M[1][1]]]; V = m2mul(M, basis); }
        out.push({ M, V, det });
      }
    }
  }
  return out;
}

/** Equivalent bases of one cell: pairs from {±V1, ±V2, ±(V1+V2), ±(V1−V2)} that still span it (det > 0, same area). */
function equivalentBases(M, V) {
  const vecs = [];
  const comb = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const [x, y] of comb) for (const sgn of [1, -1]) vecs.push({ c: [sgn * x, sgn * y] });
  const area = m2det(V), out = [];
  for (const p of vecs) for (const q of vecs) {
    const det = p.c[0] * q.c[1] - p.c[1] * q.c[0];
    if (det !== 1) continue;
    const C = [p.c, q.c];
    out.push({ C, M: m2mul(C, M), V: m2mul(C, V) });
  }
  void area;
  return out;
}

/**
 * Find in-plane supercell pairs of slabs A and B that match within a strain tolerance.
 * opts: { maxStrain (fraction, default 0.03), maxDet (default 8), maxAtoms (default 600) }
 * Returns matches sorted by strain, then atom count.
 */
export function findMatches(sa, sb, opts = {}) {
  const tol = opts.maxStrain ?? 0.03, maxDet = opts.maxDet ?? 8, maxAtoms = opts.maxAtoms ?? 600;
  const cellsA = candidateCells(sa.basis, maxDet), cellsB = candidateCells(sb.basis, maxDet);
  const found = [];
  for (const ca of cellsA) {
    const VA = ca.V, VAcol = m2T(VA);
    for (const cb of cellsB) {
      if (ca.det * sa.atoms.length + cb.det * sb.atoms.length > maxAtoms) continue;
      const areaA = Math.abs(m2det(VA)), areaB = Math.abs(m2det(cb.V));
      if (Math.abs(areaA - areaB) / areaA > 2.5 * tol + 1e-9) continue;
      for (const eq of equivalentBases(cb.M, cb.V)) {
        const Pcol = m2T(eq.V);
        const F = m2mul(VAcol, m2inv(Pcol));                      // maps the B basis onto the A basis
        const [s1, s2] = stretches(F);
        const strain = Math.max(Math.abs(s1 - 1), Math.abs(s2 - 1));
        if (strain > tol) continue;
        const { theta } = polarLeft(F);
        found.push({ MA: ca.M, MB: eq.M, detA: ca.det, detB: cb.det, strain, strains: [s1 - 1, s2 - 1], theta, area: areaA, atoms: ca.det * sa.atoms.length + cb.det * sb.atoms.length });
      }
    }
  }
  found.sort((x, y) => x.strain - y.strain || x.atoms - y.atoms);
  // group matches that differ only by the rotation of the top slab (e.g. 0°, 90°, 180°, 270° for a square lattice)
  const groups = new Map();
  const norm360 = t => ((t % 360) + 360) % 360;
  for (const m of found) {
    const key = [m.detA, m.detB, m.strain.toFixed(4), m.atoms].join('|');
    const g = groups.get(key);
    if (!g) { groups.set(key, { ...m, thetas: [norm360(m.theta)] }); continue; }
    const t = norm360(m.theta);
    if (!g.thetas.some(x => Math.abs(x - t) < 0.2 || Math.abs(Math.abs(x - t) - 360) < 0.2)) g.thetas.push(t);
  }
  const out = [];
  for (const g of groups.values()) {
    g.thetas.sort((x, y) => (Math.min(x, 360 - x)) - (Math.min(y, 360 - y)));      // smallest rotation first
    g.theta = g.thetas[0];
    g.alts = g.thetas.slice(1);
    out.push(g);
    if (out.length >= (opts.limit ?? 60)) break;
  }
  return out;
}

// ---------------------------------------------------------------- stacking
const rot2 = (p, th) => { const c = Math.cos(th), s = Math.sin(th); return [c * p[0] - s * p[1], s * p[0] + c * p[1]]; };
const applyF = (F, p) => [F[0][0] * p[0] + F[0][1] * p[1], F[1][0] * p[0] + F[1][1] * p[1]];

/** Shortest distance between atoms of the two slabs (periodic in the interface plane). */
function minAcross(A, B, T, dz) {
  const Tinv = m2inv(T);
  let best = Infinity;
  for (const a of A) for (const b of B) {
    const d = [b.p[0] - a.p[0], b.p[1] - a.p[1]];
    const g = [d[0] * Tinv[0][0] + d[1] * Tinv[1][0], d[0] * Tinv[0][1] + d[1] * Tinv[1][1]];
    const gr = [g[0] - Math.round(g[0]), g[1] - Math.round(g[1])];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const f = [gr[0] + i, gr[1] + j];
      const x = f[0] * T[0][0] + f[1] * T[1][0], y = f[0] * T[0][1] + f[1] * T[1][1], z = b.z + dz - a.z;
      const r = Math.hypot(x, y, z);
      if (r < best) best = r;
    }
  }
  return best;
}

/**
 * Build the interface.
 * spec: { MA, MB (2×2 integer matrices), theta (deg, rotation of B about the normal), shareA (0..1: part of the strain taken by A),
 *         gap (Å, A's top plane to B's bottom plane) or minDistance (Å, solve the gap), vacuum (Å; 0 = periodic stack),
 *         shift:[sa, sb] (fractional in-plane shift of B), title }
 */
export function buildInterface(stA, stB, spec) {
  const A = supercell2D(slab2D(stA), spec.MA), B0 = supercell2D(slab2D(stB), spec.MB);
  const th = (spec.theta || 0) * D2R;
  const Brot = { ...B0, basis: B0.basis.map(v => rot2(v, th)), atoms: B0.atoms.map(a => ({ ...a, p: rot2(a.p, th), ...(a.mag ? { mag: [...rot2([a.mag[0], a.mag[1]], th), a.mag[2]] } : {}) })) };
  if (m2det(Brot.basis) * m2det(A.basis) <= 0) throw new Error('The two cells have opposite handedness; change the supercell choice');
  const w = Math.min(1, Math.max(0, spec.shareA ?? 0));                     // share of the strain taken by A
  const T = [0, 1].map(i => [0, 1].map(j => (1 - w) * A.basis[i][j] + w * Brot.basis[i][j]));
  const FA = m2mul(m2T(T), m2inv(m2T(A.basis)));                            // column convention: T_col = FA · A_col
  const FB = m2mul(m2T(T), m2inv(m2T(Brot.basis)));
  const Aat = A.atoms.map(a => ({ ...a, p: applyF(FA, a.p) }));
  const Bat = Brot.atoms.map(a => ({ ...a, p: applyF(FB, a.p) }));
  const sh = spec.shift || [0, 0];
  const shift = [sh[0] * T[0][0] + sh[1] * T[1][0], sh[0] * T[0][1] + sh[1] * T[1][1]];
  Bat.forEach(a => { a.p = [a.p[0] + shift[0], a.p[1] + shift[1]]; });

  const zA0 = A.zmin, zA1 = A.zmax, zB0 = B0.zmin, zB1 = B0.zmax;
  const Az = Aat.map(a => ({ ...a, z: a.z - zA0 }));
  const topA = zA1 - zA0;
  const Bz0 = Bat.map(a => ({ ...a, z: a.z - zB0 }));                       // B starts at z = 0, moved up below
  let gap = spec.gap ?? 2.2;
  if (spec.minDistance) {
    let lo = 0, hi = 12;
    for (let it = 0; it < 40; it++) {
      const mid = (lo + hi) / 2;
      if (minAcross(Az, Bz0, T, topA + mid) >= spec.minDistance) hi = mid; else lo = mid;
    }
    gap = Math.max(0.05, hi);
  }
  const Bz = Bz0.map(a => ({ ...a, z: a.z + topA + gap }));
  const topB = topA + gap + (zB1 - zB0);
  const periodic = !(spec.vacuum > 0);
  const Lc = periodic ? topB + gap : topB + spec.vacuum;
  const lattice = [[T[0][0], T[0][1], 0], [T[1][0], T[1][1], 0], [0, 0, Lc]];
  const Linv = invert(lattice);
  const atoms = [];
  for (const [list, tag] of [[Az, 'A'], [Bz, 'B']]) {
    for (const a of list) {
      const z = spec.position === 'center' && !periodic ? a.z + spec.vacuum / 2 : a.z;
      const f = [0, 1, 2].map(c => a.p[0] * Linv[0][c] + a.p[1] * Linv[1][c] + z * Linv[2][c]);
      f[0] -= Math.floor(f[0] + 1e-9); f[1] -= Math.floor(f[1] + 1e-9);
      const at = { el: a.el, f };
      if (a.sd) at.sd = a.sd.slice();
      if (a.mag) at.mag = a.mag.slice();
      at.side = tag;
      atoms.push(at);
    }
  }
  const strainOf = F => { const [s1, s2] = stretches(F); return [s1 - 1, s2 - 1]; };
  const info = {
    atoms: atoms.length, nA: Az.length, nB: Bz.length, gap, cLength: Lc, periodic, thicknessA: topA, thicknessB: zB1 - zB0,
    strainA: strainOf(FA), strainB: strainOf(FB), minDistance: minAcross(Az, Bz0, T, topA + gap),
    area: Math.abs(m2det(T)), cell: [len2(T[0]), len2(T[1]), Math.acos(dot2(T[0], T[1]) / (len2(T[0]) * len2(T[1]))) / D2R],
  };
  const clean = atoms.map(({ side, ...rest }) => rest);
  return { structure: { title: spec.title || 'interface', lattice, periodic: true, atoms: clean }, info, sides: atoms.map(a => a.side) };
}
