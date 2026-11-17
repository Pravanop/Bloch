// Pure maths for symmetrizing a structure with a known set of operations.
// Operation convention (matches moyo): f' = R f + t on fractional column vectors, R integer 3×3.
import { fracToCart } from './crystal.js';

export const applyOp = (op, f) => [
  op.R[0][0] * f[0] + op.R[0][1] * f[1] + op.R[0][2] * f[2] + op.t[0],
  op.R[1][0] * f[0] + op.R[1][1] * f[1] + op.R[1][2] * f[2] + op.t[1],
  op.R[2][0] * f[0] + op.R[2][1] * f[1] + op.R[2][2] * f[2] + op.t[2],
];
export const applyRot = (R, d) => [
  R[0][0] * d[0] + R[0][1] * d[1] + R[0][2] * d[2],
  R[1][0] * d[0] + R[1][1] * d[1] + R[1][2] * d[2],
  R[2][0] * d[0] + R[2][1] * d[1] + R[2][2] * d[2],
];

/** Length (Å) of the wrapped fractional difference a−b. Cheap: exact whenever the true distance is small. */
export function wrappedDist(a, b, L) {
  const d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  d[0] -= Math.round(d[0]); d[1] -= Math.round(d[1]); d[2] -= Math.round(d[2]);
  const r = fracToCart(d, L);
  return Math.hypot(r[0], r[1], r[2]);
}

// ---------------------------------------------------------------- 3×3 symmetric helpers
const mm = (A, B) => A.map(row => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const tr = A => [[A[0][0], A[1][0], A[2][0]], [A[0][1], A[1][1], A[2][1]], [A[0][2], A[1][2], A[2][2]]];

/** Jacobi eigen-decomposition of a symmetric 3×3: returns { values, vectors } with eigenvectors as columns. */
export function eigSym3(S) {
  const A = S.map(r => r.slice());
  let V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = Math.abs(A[0][1]) + Math.abs(A[0][2]) + Math.abs(A[1][2]);
    if (off < 1e-15) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-18) continue;
      const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      const Rm = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      Rm[p][p] = c; Rm[q][q] = c; Rm[p][q] = s; Rm[q][p] = -s;
      const B = mm(tr(Rm), mm(A, Rm));
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] = B[i][j];
      V = mm(V, Rm);
    }
  }
  return { values: [A[0][0], A[1][1], A[2][2]], vectors: V };
}

function matFn(S, fn) {
  const { values, vectors } = eigSym3(S);
  const D = [[fn(values[0]), 0, 0], [0, fn(values[1]), 0], [0, 0, fn(values[2])]];
  return mm(vectors, mm(D, tr(vectors)));
}

/**
 * Make the lattice metric invariant under the point group while keeping the cell orientation:
 * G' = mean(Rᵀ G R), L' = G'^½ G^-½ L.
 */
export function symmetrizeLattice(L, rotations) {
  const G = mm(L, tr(L));
  const sum = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const R of rotations) {
    const M = mm(tr(R), mm(G, R));
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) sum[i][j] += M[i][j];
  }
  const Gs = sum.map(r => r.map(x => x / rotations.length));
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const m = (Gs[i][j] + Gs[j][i]) / 2; Gs[i][j] = Gs[j][i] = m; }
  const M = mm(matFn(Gs, Math.sqrt), matFn(G, x => 1 / Math.sqrt(x)));
  return mm(M, L);
}

/**
 * Average each atom with the images of all its symmetry partners.
 * Returns { positions: [[f]...], maxShift (Å), unmatched } — unmatched counts ops that found no partner atom.
 */
export function symmetrizePositions(atoms, L, ops, tol) {
  const n = atoms.length;
  const delta = atoms.map(() => [0, 0, 0]);
  const count = new Array(n).fill(0);
  let unmatched = 0;
  for (const op of ops) {
    for (let k = 0; k < n; k++) {
      const img = applyOp(op, atoms[k].f);
      let best = -1, bd = tol;
      for (let i = 0; i < n; i++) {
        if (atoms[i].el !== atoms[k].el) continue;
        const d = wrappedDist(img, atoms[i].f, L);
        if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) { unmatched++; continue; }
      const f = atoms[best].f;
      for (let c = 0; c < 3; c++) { const x = img[c] - f[c]; delta[best][c] += x - Math.round(x); }
      count[best]++;
    }
  }
  let maxShift = 0;
  const positions = atoms.map((a, i) => {
    if (!count[i]) return a.f.slice();
    const d = delta[i].map(x => x / count[i]);
    const r = fracToCart(d, L);
    maxShift = Math.max(maxShift, Math.hypot(r[0], r[1], r[2]));
    return [a.f[0] + d[0], a.f[1] + d[1], a.f[2] + d[2]];
  });
  return { positions, maxShift, unmatched };
}
