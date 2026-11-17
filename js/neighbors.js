// Periodic neighbour search with a spatial hash.
import { cross, dot, fracToCart } from './crystal.js';

/**
 * Returns nb[i] = [{ j, u:[ux,uy,uz], d }]: atom i (at its stored position) is bonded to atom j
 * displaced by lattice translation u from j's stored position.
 * cutoff(elA, elB) → { min, max } bond-length window, or null for no bond.
 */
export function buildNeighbors(atoms, lattice, cutoff, maxCut) {
  const n = atoms.length;
  const nb = Array.from({ length: n }, () => []);
  if (!n || !(maxCut > 0)) return nb;
  const [a, b, c] = lattice;
  const V = Math.abs(dot(a, cross(b, c)));
  const h = [V / Math.hypot(...cross(b, c)), V / Math.hypot(...cross(c, a)), V / Math.hypot(...cross(a, b))];
  const R = h.map(x => Math.ceil(maxCut / x));
  const eps = h.map(x => maxCut / x + 1e-6);

  const o = new Array(n), w = new Array(n), p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = atoms[i].f;
    o[i] = [Math.floor(f[0]), Math.floor(f[1]), Math.floor(f[2])];
    w[i] = [f[0] - o[i][0], f[1] - o[i][1], f[2] - o[i][2]];
    p[i] = fracToCart(w[i], lattice);
  }

  const key = (x, y, z) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  const grid = new Map();
  const img = [];                      // {j, s, x, y, z}
  for (let j = 0; j < n; j++) {
    for (let sx = -R[0]; sx <= R[0]; sx++) {
      const fx = w[j][0] + sx; if (fx < -eps[0] || fx > 1 + eps[0]) continue;
      for (let sy = -R[1]; sy <= R[1]; sy++) {
        const fy = w[j][1] + sy; if (fy < -eps[1] || fy > 1 + eps[1]) continue;
        for (let sz = -R[2]; sz <= R[2]; sz++) {
          const fz = w[j][2] + sz; if (fz < -eps[2] || fz > 1 + eps[2]) continue;
          const q = fracToCart([fx, fy, fz], lattice);
          const idx = img.length;
          img.push({ j, s: [sx, sy, sz], x: q[0], y: q[1], z: q[2] });
          const k = key(Math.floor(q[0] / maxCut), Math.floor(q[1] / maxCut), Math.floor(q[2] / maxCut));
          let arr = grid.get(k); if (!arr) grid.set(k, arr = []);
          arr.push(idx);
        }
      }
    }
  }

  const memo = new Map();
  const cut = (ea, eb) => {
    const k = ea < eb ? ea + '|' + eb : eb + '|' + ea;
    let v = memo.get(k);
    if (v === undefined) { v = cutoff(ea, eb) || null; memo.set(k, v); }
    return v;
  };

  for (let i = 0; i < n; i++) {
    const [px, py, pz] = p[i];
    const cx = Math.floor(px / maxCut), cy = Math.floor(py / maxCut), cz = Math.floor(pz / maxCut);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const arr = grid.get(key(cx + dx, cy + dy, cz + dz));
      if (!arr) continue;
      for (const idx of arr) {
        const m = img[idx];
        if (m.j === i && m.s[0] === 0 && m.s[1] === 0 && m.s[2] === 0) continue;
        const ddx = m.x - px, ddy = m.y - py, ddz = m.z - pz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < 0.04) continue;
        const cm = cut(atoms[i].el, atoms[m.j].el);
        if (cm && d2 < cm.max * cm.max && d2 >= cm.min * cm.min) {
          nb[i].push({
            j: m.j,
            u: [m.s[0] - o[m.j][0] + o[i][0], m.s[1] - o[m.j][1] + o[i][1], m.s[2] - o[m.j][2] + o[i][2]],
            d: Math.sqrt(d2),
          });
        }
      }
    }
  }
  return nb;
}
