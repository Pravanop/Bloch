// Lattice maths. Lattice L is 3 row vectors [a, b, c]; cart = fx*a + fy*b + fz*c.
const D2R = Math.PI / 180;

export function latticeFromParams(a, b, c, alpha, beta, gamma) {
  const ca = Math.cos(alpha * D2R), cb = Math.cos(beta * D2R), cg = Math.cos(gamma * D2R);
  const sg = Math.sin(gamma * D2R);
  const cx = c * cb;
  const cy = c * (ca - cb * cg) / sg;
  const cz = Math.sqrt(Math.max(c * c - cx * cx - cy * cy, 0));
  return [[a, 0, 0], [b * cg, b * sg, 0], [cx, cy, cz]];
}

export function paramsFromLattice(L) {
  const len = v => Math.hypot(v[0], v[1], v[2]);
  const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v))))) / D2R;
  return {
    a: len(L[0]), b: len(L[1]), c: len(L[2]),
    alpha: ang(L[1], L[2]), beta: ang(L[0], L[2]), gamma: ang(L[0], L[1]),
  };
}

export const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
export const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
export const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
export const add = (u, v) => [u[0] + v[0], u[1] + v[1], u[2] + v[2]];
export const scale = (u, s) => [u[0] * s, u[1] * s, u[2] * s];
export const norm = u => Math.hypot(u[0], u[1], u[2]);

export function volume(L) { return Math.abs(dot(L[0], cross(L[1], L[2]))); }

export function invert(L) {
  const [a, b, c] = L;
  const bc = cross(b, c), ca = cross(c, a), ab = cross(a, b);
  const det = dot(a, bc);
  // rows of L^-1 transposed: columns are reciprocal vectors / det
  return [
    [bc[0] / det, ca[0] / det, ab[0] / det],
    [bc[1] / det, ca[1] / det, ab[1] / det],
    [bc[2] / det, ca[2] / det, ab[2] / det],
  ];
}

export function fracToCart(f, L) {
  return [
    f[0] * L[0][0] + f[1] * L[1][0] + f[2] * L[2][0],
    f[0] * L[0][1] + f[1] * L[1][1] + f[2] * L[2][1],
    f[0] * L[0][2] + f[1] * L[1][2] + f[2] * L[2][2],
  ];
}

export function cartToFrac(r, Linv) {
  return [
    r[0] * Linv[0][0] + r[1] * Linv[1][0] + r[2] * Linv[2][0],
    r[0] * Linv[0][1] + r[1] * Linv[1][1] + r[2] * Linv[2][1],
    r[0] * Linv[0][2] + r[1] * Linv[1][2] + r[2] * Linv[2][2],
  ];
}

export const wrap01 = x => x - Math.floor(x);

/** Minimum-image cartesian vector from fractional point f1 to f2. */
export function minImageVec(f1, f2, L) {
  const d = [f2[0] - f1[0], f2[1] - f1[1], f2[2] - f1[2]];
  d[0] -= Math.round(d[0]); d[1] -= Math.round(d[1]); d[2] -= Math.round(d[2]);
  let best = null, bestN = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
    const v = fracToCart([d[0] + i, d[1] + j, d[2] + k], L);
    const n = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if (n < bestN) { bestN = n; best = v; }
  }
  return best;
}

export function angleDeg(u, v) {
  return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v))))) / D2R;
}

export function dihedralDeg(b1, b2, b3) {
  const n1 = cross(b1, b2), n2 = cross(b2, b3);
  const m1 = cross(n1, scale(b2, 1 / norm(b2)));
  const x = dot(n1, n2), y = dot(m1, n2);
  return -Math.atan2(y, x) / D2R;
}

/** Rotate vector v about unit axis k by angle th (Rodrigues). */
export function rotateAbout(v, k, th) {
  const c = Math.cos(th), s = Math.sin(th);
  const kv = cross(k, v), kd = dot(k, v);
  return [
    v[0] * c + kv[0] * s + k[0] * kd * (1 - c),
    v[1] * c + kv[1] * s + k[1] * kd * (1 - c),
    v[2] * c + kv[2] * s + k[2] * kd * (1 - c),
  ];
}

export const det3 = M => dot(M[0], cross(M[1], M[2]));

/** Row-vector convention: (A·B)[i][j] = Σ_k A[i][k] B[k][j] */
export function mulMat(A, B) {
  return A.map(row => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
}

/** Perpendicular heights of the cell (distance between opposite faces) along a, b, c. */
export function cellHeights(L) {
  const V = volume(L);
  return [V / norm(cross(L[1], L[2])), V / norm(cross(L[2], L[0])), V / norm(cross(L[0], L[1]))];
}
