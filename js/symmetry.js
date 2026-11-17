// Space-group detection via moyo (spglib's Rust sibling) compiled to WebAssembly.
import init, { analyze_cell, space_group_type, hall_symbol_entry } from '../vendor/moyo/moyo_wasm.js';
import { ATOMIC_NUMBER, symbolFromZ } from './elements.js';

let loading = null;
/** Load the WASM module once (browser: fetches next to moyo_wasm.js; Node tests call initSync themselves). */
export function loadSymmetry() { return loading || (loading = init()); }

const atomicNumber = el => ATOMIC_NUMBER[el] || (el === 'D' ? 1 : 118 + (el.charCodeAt(0) % 20));

/** structure: { lattice: rows, atoms:[{el,f}] }. Returns the analysis, or throws a readable Error. */
export async function analyzeStructure(structure, symprec) {
  await loadSymmetry();
  return analyzeLoaded(structure, symprec);
}

export function analyzeLoaded(structure, symprec) {
  const L = structure.lattice;
  const cell = {
    lattice: { basis: [...L[0], ...L[1], ...L[2]] },
    positions: structure.atoms.map(a => a.f.map(x => x - Math.floor(x))),
    numbers: structure.atoms.map(a => atomicNumber(a.el)),
  };
  let ds;
  try { ds = analyze_cell(JSON.stringify(cell), symprec, 'Standard'); }
  catch (err) { throw new Error(String(err?.message || err)); }
  const ops = ds.operations.map(o => {
    const r = o.rotation;                                   // column-major: R[i][j] = r[i + 3j]
    return { R: [[r[0], r[3], r[6]], [r[1], r[4], r[7]], [r[2], r[5], r[8]]], t: o.translation.slice() };
  });
  const info = space_group_type(ds.number);
  const hall = hall_symbol_entry(ds.hall_number);
  return { ds, ops, info, hall, symprec, n: structure.atoms.length };
}

/** "P 2_1/c" → "P2₁/c", "P m -3 m" → "Pm3̄m" */
export function prettyHM(s) {
  const sub = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅' };
  return s.replace(/\s+/g, '').replace(/_(\d)/g, (_, d) => sub[d] || d).replace(/-(\d)/g, '$1̄');
}

const FRACS = [[0, 1], [1, 2], [1, 3], [2, 3], [1, 4], [3, 4], [1, 6], [5, 6], [1, 8], [3, 8], [5, 8], [7, 8], [1, 12], [5, 12], [7, 12], [11, 12]];
function fracText(t) {
  t -= Math.floor(t + 1e-9);
  for (const [p, q] of FRACS) if (Math.abs(t - p / q) < 1e-3) return p ? `${p}/${q}` : '';
  return t.toFixed(3);
}
/** Operation as a coordinate triplet, e.g. "-x+1/2, y, -z" */
export function opToString(op) {
  return [0, 1, 2].map(i => {
    let s = '';
    ['x', 'y', 'z'].forEach((v, j) => {
      const c = op.R[i][j];
      if (!c) return;
      s += (c < 0 ? '-' : s ? '+' : '') + (Math.abs(c) === 1 ? '' : Math.abs(c)) + v;
    });
    const f = fracText(op.t[i]);
    if (f) s += (s ? '+' : '') + f;
    return s || '0';
  }).join(', ');
}

/** Group atoms into symmetry-equivalent sets (orbits), in display order. */
export function orbitGroups(res, atoms) {
  const { orbits, wyckoffs, site_symmetry_symbols: sites } = res.ds;
  const by = new Map();
  orbits.forEach((rep, i) => {
    if (!by.has(rep)) by.set(rep, { rep, indices: [], el: atoms[rep].el, letter: wyckoffs[rep], site: sites[rep] });
    by.get(rep).indices.push(i);
  });
  return [...by.values()].sort((a, b) => a.el.localeCompare(b.el) || a.letter.localeCompare(b.letter) || a.rep - b.rep);
}

const hsl = (h, s, l) => {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
};
/** Distinct colour per orbit (golden-angle hues). */
export const orbitColor = k => hsl((k * 137.508 + 12) % 360, 68, 58);

/** Standardized cells from an analysis: { conventional, primitive } as { lattice: rows, atoms:[{el,f}] }. */
export function standardCells(res) {
  const conv = c => ({
    lattice: [c.lattice.basis.slice(0, 3), c.lattice.basis.slice(3, 6), c.lattice.basis.slice(6, 9)],
    atoms: c.positions.map((f, i) => ({ el: symbolFromZ(c.numbers[i]), f: f.map(x => x - Math.floor(x + 1e-9)) })),
  });
  return { conventional: conv(res.ds.std_cell), primitive: conv(res.ds.prim_std_cell) };
}
