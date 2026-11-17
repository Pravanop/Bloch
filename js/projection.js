// 2D projection of a crystal along the viewing direction (ball-and-colour dots).
// Along a lattice direction (a zone axis) the projection is exactly periodic, so one projected cell is tiled;
// along any other direction a finite block of the crystal is projected.
import { invert, fracToCart, cross, dot, norm, scale } from './crystal.js';

const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };

/** Integer vectors p, q such that (p, q, t) is a basis of the integer lattice (t primitive). */
export function completeWithVector(t) {
  const v = t.slice();
  const W = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const nonzero = () => v.filter(x => x !== 0).length;
  while (nonzero() > 1) {
    let p = -1;
    for (let i = 0; i < 3; i++) if (v[i] !== 0 && (p < 0 || Math.abs(v[i]) < Math.abs(v[p]))) p = i;
    for (let j = 0; j < 3; j++) {
      if (j === p || v[j] === 0) continue;
      const q = Math.trunc(v[j] / v[p]);
      v[j] -= q * v[p];
      W[j] = W[j].map((x, k) => x - q * W[p][k]);
    }
  }
  const piv = v.findIndex(x => x !== 0);
  if (v[piv] < 0) W[piv] = W[piv].map(x => -x);
  const rows = [W[piv], ...[0, 1, 2].filter(i => i !== piv).map(i => W[i])];     // rows · t = (1, 0, 0)
  const inv = invert(rows).map(r => r.map(x => Math.round(x) + 0));                          // columns: t, p, q
  return { p: [inv[0][1], inv[1][1], inv[2][1]], q: [inv[0][2], inv[1][2], inv[2][2]], t: [inv[0][0], inv[1][0], inv[2][0]] };
}

/**
 * Is the direction (unit vector, cartesian) a lattice direction [uvw] within tolDeg?
 * Returns { t:[u,v,w], angle } for the simplest such direction, or null.
 */
export function zoneAxis(L, dir, tolDeg = 0.5, maxIdx = 6) {
  let best = null;
  for (let u = -maxIdx; u <= maxIdx; u++) for (let v = -maxIdx; v <= maxIdx; v++) for (let w = -maxIdx; w <= maxIdx; w++) {
    if (!u && !v && !w) continue;
    if (gcd(gcd(u, v), w) !== 1) continue;
    const c = fracToCart([u, v, w], L);
    const ang = Math.acos(Math.min(1, Math.abs(dot(c, dir)) / norm(c))) * 180 / Math.PI;
    if (ang > tolDeg) continue;
    const size = Math.abs(u) + Math.abs(v) + Math.abs(w);
    if (!best || size < best.size || (size === best.size && ang < best.angle)) best = { t: [u, v, w], angle: ang, size };
  }
  if (!best) return null;
  const c = fracToCart(best.t, L);
  const t = (dot(c, dir) < 0 ? best.t.map(x => -x) : best.t).map(x => x + 0);       // the sign that points towards the viewer
  return { t, angle: best.angle };
}

const proj = (r, b) => [dot(r, b.right), dot(r, b.up), -dot(r, b.fwd)];     // x right, y up, z toward the viewer

/**
 * structure: { lattice, atoms:[{el, f}] }; basis: { right, up, fwd } (cartesian unit vectors of the camera);
 * info(i) → { r, color, alpha } or null for atoms that are hidden; half: [halfWidth, halfHeight] of the window in Å.
 * Returns { zone, cell:{P,Q}|null, centre:[x,y], items:[{x,y,z,r,color,alpha,i}] } in Å, y up, drawn far→near.
 */
export function buildProjection(structure, basis, info, half, opts = {}) {
  const L = structure.lattice, atoms = structure.atoms;
  const d = [-basis.fwd[0], -basis.fwd[1], -basis.fwd[2]];
  const zone = zoneAxis(L, d, opts.tolDeg ?? 0.5);
  const maxItems = opts.maxItems ?? 30000;
  const items = [];
  const centre3 = fracToCart([0.5, 0.5, 0.5], L);
  let cell = null, centre;

  if (zone) {
    const { p, q, t } = completeWithVector(zone.t);
    const M = [p, q, t];
    const L2 = M.map(row => [0, 1, 2].map(k => row[0] * L[0][k] + row[1] * L[1][k] + row[2] * L[2][k]));
    const Minv = invert(M);
    const P = proj(L2[0], basis), Q = proj(L2[1], basis);
    cell = { P: [P[0], P[1]], Q: [Q[0], Q[1]] };
    centre = [0.5 * (P[0] + Q[0]), 0.5 * (P[1] + Q[1])];
    const content = [];
    atoms.forEach((a, i) => {
      const inf = info(i); if (!inf) return;
      const f = [0, 1, 2].map(c => a.f[0] * Minv[0][c] + a.f[1] * Minv[1][c] + a.f[2] * Minv[2][c]).map(x => x - Math.floor(x + 1e-9));
      const r = fracToCart(f, L2), s = proj(r, basis);
      content.push({ x: s[0], y: s[1], z: s[2], ...inf, i });
    });
    // tiles that touch the window around the cell centre
    const Cinv = invert([[P[0], P[1], 0], [Q[0], Q[1], 0], [0, 0, 1]]);
    const hw = half[0] + 1.2 * Math.max(...content.map(c => c.r), 0), hh = half[1] + 1.2 * Math.max(...content.map(c => c.r), 0);
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const px = centre[0] + sx * hw, py = centre[1] + sy * hh;
      const ij = [px * Cinv[0][0] + py * Cinv[1][0], px * Cinv[0][1] + py * Cinv[1][1]];
      lo = [Math.min(lo[0], ij[0]), Math.min(lo[1], ij[1])]; hi = [Math.max(hi[0], ij[0]), Math.max(hi[1], ij[1])];
    }
    const i0 = Math.floor(lo[0]) - 1, i1 = Math.ceil(hi[0]) + 1, j0 = Math.floor(lo[1]) - 1, j1 = Math.ceil(hi[1]) + 1;
    if ((i1 - i0 + 1) * (j1 - j0 + 1) * content.length <= maxItems) {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const dx = i * P[0] + j * Q[0], dy = i * P[1] + j * Q[1];
        for (const c of content) items.push({ ...c, x: c.x + dx, y: c.y + dy });
      }
    } else for (const c of content) items.push({ ...c });                     // window too large for the cell: show one cell
  } else {
    const c0 = proj(centre3, basis);
    centre = [c0[0], c0[1]];
    // replicate a block of cells large enough to fill the window
    const V = Math.abs(dot(L[0], cross(L[1], L[2])));
    const h = [V / norm(cross(L[1], L[2])), V / norm(cross(L[2], L[0])), V / norm(cross(L[0], L[1]))];
    const R = Math.hypot(half[0], half[1]) * 1.05;
    let n = h.map(x => Math.max(1, Math.ceil(R / x)));
    while (atoms.length * (2 * n[0] + 1) * (2 * n[1] + 1) * (2 * n[2] + 1) > maxItems && Math.max(...n) > 1) {
      const k = n.indexOf(Math.max(...n)); n[k]--;
    }
    for (let i = -n[0]; i <= n[0]; i++) for (let j = -n[1]; j <= n[1]; j++) for (let k = -n[2]; k <= n[2]; k++) {
      atoms.forEach((a, ai) => {
        const inf = info(ai); if (!inf) return;
        const r = fracToCart([a.f[0] + i, a.f[1] + j, a.f[2] + k], L), s = proj(r, basis);
        if (Math.abs(s[0] - c0[0]) > half[0] + inf.r || Math.abs(s[1] - c0[1]) > half[1] + inf.r) return;
        if (Math.abs(s[2] - c0[2]) > R) return;                                // keep the block roughly round
        items.push({ x: s[0], y: s[1], z: s[2], ...inf, i: ai });
      });
    }
  }
  items.sort((a, b) => a.z - b.z);
  return { zone, cell, centre, items };
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** SVG of a projection: items in Å → pixels via `scale` px/Å, centred on `centre`. */
export function projectionSVG(items, centre, width, height, pxPerA, bg, stroke) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="${esc(bg)}"/>`];
  for (const it of items) {
    const x = width / 2 + (it.x - centre[0]) * pxPerA, y = height / 2 - (it.y - centre[1]) * pxPerA, r = it.r * pxPerA;
    if (x < -r || y < -r || x > width + r || y > height + r) continue;
    out.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r.toFixed(2)}" fill="${esc(it.color)}"${it.alpha < 1 ? ` fill-opacity="${it.alpha.toFixed(2)}"` : ''} stroke="${esc(stroke)}" stroke-opacity="0.45" stroke-width="1"/>`);
  }
  out.push('</svg>');
  return out.join('\n');
}
