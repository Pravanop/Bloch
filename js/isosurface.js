// Periodic marching cubes on a (possibly triclinic) voxel grid.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/BufferGeometryUtils.js';
import { edgeTable, triTable } from 'three/addons/MarchingCubes.js';

const CORNERS = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
const EDGES = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
const MAX_TRIS = 4_000_000;

export function volumeStats(vol) {
  let min = Infinity, max = -Infinity, sum = 0;
  const d = vol.data;
  for (let i = 0; i < d.length; i++) { const v = d[i]; if (v < min) min = v; if (v > max) max = v; sum += v; }
  return { min, max, mean: sum / d.length };
}

/** Returns Float32Array of fractional-coordinate triangle vertices (9 floats / triangle). */
function march(vol, level, negate) {
  const [nx, ny, nz] = vol.n;
  const d = vol.data;
  const sgn = negate ? -1 : 1;
  const lv = level;
  let buf = new Float32Array(1 << 16), len = 0;
  const push = (x, y, z) => {
    if (len + 3 > buf.length) { const nb = new Float32Array(buf.length * 2); nb.set(buf); buf = nb; }
    buf[len++] = x; buf[len++] = y; buf[len++] = z;
  };
  const val = new Float64Array(8);
  const vx = new Float64Array(12 * 3);
  const idx = (x, y, z) => (x % nx) + nx * ((y % ny) + ny * (z % nz));
  let tris = 0;
  for (let iz = 0; iz < nz; iz++) for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    let ci = 0;
    for (let c = 0; c < 8; c++) {
      const k = CORNERS[c];
      const v = sgn * d[idx(ix + k[0], iy + k[1], iz + k[2])];
      val[c] = v;
      if (v < lv) ci |= (1 << c);
    }
    const em = edgeTable[ci];
    if (em === 0) continue;
    for (let e = 0; e < 12; e++) {
      if (!(em & (1 << e))) continue;
      let a = EDGES[e][0], b = EDGES[e][1];
      let ka = CORNERS[a], kb = CORNERS[b];
      // canonical order so neighbouring cells produce bit-identical vertices
      if (ka[2] > kb[2] || (ka[2] === kb[2] && (ka[1] > kb[1] || (ka[1] === kb[1] && ka[0] > kb[0])))) {
        const t = a; a = b; b = t; const tk = ka; ka = kb; kb = tk;
      }
      const va = val[a], vb = val[b];
      const mu = vb === va ? 0.5 : (lv - va) / (vb - va);
      vx[e * 3] = (ix + ka[0] + mu * (kb[0] - ka[0])) / nx;
      vx[e * 3 + 1] = (iy + ka[1] + mu * (kb[1] - ka[1])) / ny;
      vx[e * 3 + 2] = (iz + ka[2] + mu * (kb[2] - ka[2])) / nz;
    }
    for (let t = ci * 16; triTable[t] !== -1; t += 3) {
      for (let q = 0; q < 3; q++) { const e = triTable[t + q]; push(vx[e * 3], vx[e * 3 + 1], vx[e * 3 + 2]); }
      if (++tris > MAX_TRIS) return { pos: buf.subarray(0, len), truncated: true };
    }
  }
  return { pos: buf.subarray(0, len), truncated: false };
}

/**
 * Build smooth geometry for one iso-level.
 * shifts: array of [i,j,k] cell translations to tile.
 */
export function buildIsoGeometry(vol, lattice, level, negate, shifts) {
  const { pos, truncated } = march(vol, level, negate);
  const nTri3 = pos.length;              // floats
  const out = new Float32Array(nTri3 * shifts.length);
  let o = 0;
  const [a, b, c] = lattice;
  for (const s of shifts) {
    for (let i = 0; i < nTri3; i += 3) {
      const f0 = pos[i] + s[0], f1 = pos[i + 1] + s[1], f2 = pos[i + 2] + s[2];
      out[o++] = f0 * a[0] + f1 * b[0] + f2 * c[0];
      out[o++] = f0 * a[1] + f1 * b[1] + f2 * c[1];
      out[o++] = f0 * a[2] + f1 * b[2] + f2 * c[2];
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  g = mergeVertices(g, 1e-4);
  g.computeVertexNormals();
  return { geometry: g, truncated };
}
