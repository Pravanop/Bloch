// Geometry of a chain of measured points (cartesian positions, Å).
import { sub, norm, scale, add, cartToFrac, angleDeg, dihedralDeg } from './crystal.js';

const EPS = 1e-9;

/**
 * pos: [[x,y,z], ...] in click order; Linv: inverse lattice (to express vectors in fractional units).
 * Returns { segments, total, ends, angles, dihedrals }.
 */
export function analyze(pos, Linv) {
  const n = pos.length;
  const segments = [];
  for (let i = 0; i + 1 < n; i++) {
    const v = sub(pos[i + 1], pos[i]);
    const d = norm(v);
    segments.push({ i, j: i + 1, d, v, vf: cartToFrac(v, Linv), u: d > EPS ? scale(v, 1 / d) : [0, 0, 0] });
  }
  const total = segments.reduce((s, x) => s + x.d, 0);
  let ends = null;
  if (n > 2) {
    const v = sub(pos[n - 1], pos[0]);
    ends = { d: norm(v), v, vf: cartToFrac(v, Linv) };
  }
  const angles = [];
  for (let i = 1; i + 1 < n; i++) {
    const a = sub(pos[i - 1], pos[i]), b = sub(pos[i + 1], pos[i]);
    angles.push({ i: i - 1, j: i, k: i + 1, deg: norm(a) > EPS && norm(b) > EPS ? angleDeg(a, b) : null });
  }
  const dihedrals = [];
  for (let i = 0; i + 3 < n; i++) {
    const b1 = sub(pos[i + 1], pos[i]), b2 = sub(pos[i + 2], pos[i + 1]), b3 = sub(pos[i + 3], pos[i + 2]);
    const ok = norm(b1) > EPS && norm(b2) > EPS && norm(b3) > EPS;
    dihedrals.push({ i, j: i + 1, k: i + 2, l: i + 3, deg: ok ? dihedralDeg(b1, b2, b3) : null });
  }
  return { segments, total, ends, angles, dihedrals };
}

/** Points along the shorter arc from direction a to direction b around `vertex`, radius r. */
export function arcPoints(vertex, a, b, r, steps = 16) {
  const na = norm(a), nb = norm(b);
  if (na < EPS || nb < EPS) return [];
  const u = scale(a, 1 / na), w = scale(b, 1 / nb);
  const cos = Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1] + u[2] * w[2]));
  const th = Math.acos(cos);
  if (th < 1e-3 || Math.PI - th < 1e-3) return [];
  const s = Math.sin(th);
  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const c1 = Math.sin((1 - t) * th) / s, c2 = Math.sin(t * th) / s;
    pts.push(add(vertex, scale([u[0] * c1 + w[0] * c2, u[1] * c1 + w[1] * c2, u[2] * c1 + w[2] * c2], r)));
  }
  return pts;
}

/** Position for an angle label: just outside the arc, along the bisector. */
export function bisectorPoint(vertex, a, b, r) {
  const na = norm(a), nb = norm(b);
  const u = scale(a, 1 / na), w = scale(b, 1 / nb);
  let m = add(u, w);
  if (norm(m) < 1e-6) m = [-u[1], u[0], 0.0001];      // 180°: any perpendicular
  return add(vertex, scale(m, r / norm(m)));
}

/** Arithmetic mean of cartesian points (the geometric centroid). */
export function centroidOf(pos) {
  const n = pos.length;
  if (!n) return null;
  const c = [0, 0, 0];
  for (const p of pos) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  return c.map(x => x / n);
}
