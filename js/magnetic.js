// Magnetic moments (in Bohr magnetons). An atom carries `mag: [mx, my, mz]` in Cartesian axes.
// This file holds the geometry (mCIF "crystal axes" <-> Cartesian, how symmetry operations act on a moment),
// the mCIF writer, and the VASP MAGMOM line. Nothing here touches the DOM.
import { invert, fracToCart, cartToFrac, norm, det3, mulMat, paramsFromLattice, wrap01, dot } from './crystal.js';

const transpose = M => [0, 1, 2].map(j => [M[0][j], M[1][j], M[2][j]]);
const mulVec = (M, v) => M.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const clean = v => v.map(x => (Math.abs(x) < 1e-12 ? 0 : x));

/** Unit vectors along a, b, c. mCIF gives a moment as its components along these (not orthogonal in general). */
export const unitAxes = L => L.map(v => { const n = norm(v); return [v[0] / n, v[1] / n, v[2] / n]; });
/** Components along a/|a|, b/|b|, c/|c| (µB) → Cartesian. */
export const crystalToCart = (c, L) => clean(fracToCart(c, unitAxes(L)));
/** Cartesian → components along a/|a|, b/|b|, c/|c| (µB). */
export const cartToCrystal = (m, L) => clean(cartToFrac(m, invert(unitAxes(L))));

/** The rotation part R of a space-group operation (acting on fractional coordinates) as a Cartesian matrix. */
export function cartRotation(R, L) {
  const Lt = transpose(L);                      // cart = Lt · frac
  return mulMat(mulMat(Lt, R), invert(Lt));
}

/**
 * The moment of the image of an atom under (R | t) with time-reversal theta (+1 or -1).
 * A moment is an axial vector: m' = theta · det(R) · R_cart · m.
 */
export function transformMoment(m, R, theta, L) {
  const d = Math.round(det3(R));
  return clean(mulVec(cartRotation(R, L), m).map(x => x * theta * d));
}

export const hasMoment = a => !!(a.mag && norm(a.mag) > 1e-9);
export const momentCount = atoms => atoms.reduce((n, a) => n + (hasMoment(a) ? 1 : 0), 0);

/** Keep every moment attached to the crystal axes when the cell changes shape (strain, symmetrization). */
export function keepMomentsOnAxes(atoms, oldL, newL) {
  for (const a of atoms) if (a.mag) a.mag = crystalToCart(cartToCrystal(a.mag, oldL), newL);
}

/** Pseudovector through a mirror plane with unit normal u: the component along u stays, the others flip. */
export function mirrorMoment(m, u) {
  const d = dot(m, u);
  return clean(m.map((x, k) => -x + 2 * d * u[k]));
}

// ---------------------------------------------------------------- mCIF writer

const num = (x, d) => { const s = x.toFixed(d); return /^-0\.?0*$/.test(s) ? s.slice(1) : s; };

/** Magnetic CIF in P1 (BNS 1.1): every atom listed, every moment explicit, in µB along a/|a|, b/|b|, c/|c|. */
export function writeMCIF(s) {
  const p = paramsFromLattice(s.lattice);
  const out = [
    `data_${(s.title || 'bloch').replace(/[^\w.-]+/g, '_').slice(0, 40) || 'bloch'}`,
    "_audit_creation_method 'Bloch'",
    `_cell_length_a ${p.a.toFixed(6)}`, `_cell_length_b ${p.b.toFixed(6)}`, `_cell_length_c ${p.c.toFixed(6)}`,
    `_cell_angle_alpha ${p.alpha.toFixed(6)}`, `_cell_angle_beta ${p.beta.toFixed(6)}`, `_cell_angle_gamma ${p.gamma.toFixed(6)}`,
    '_space_group_magn.number_BNS 1.1', "_space_group_magn.name_BNS 'P 1'",
    'loop_', '_space_group_symop_magn_operation.id', '_space_group_symop_magn_operation.xyz', "1 'x,y,z,+1'",
    'loop_', '_space_group_symop_magn_centering.id', '_space_group_symop_magn_centering.xyz', "1 'x,y,z,+1'",
    'loop_', '_atom_site_label', '_atom_site_type_symbol', '_atom_site_fract_x', '_atom_site_fract_y', '_atom_site_fract_z', '_atom_site_occupancy',
  ];
  const cnt = {}, labels = [];
  for (const a of s.atoms) {
    cnt[a.el] = (cnt[a.el] || 0) + 1;
    const label = `${a.el}${cnt[a.el]}`;
    labels.push(label);
    out.push(`${label} ${a.el} ${a.f.map(x => wrap01(x).toFixed(8)).join(' ')} 1`);
  }
  const mag = s.atoms.map((a, i) => [a, labels[i]]).filter(([a]) => hasMoment(a));
  if (mag.length) {
    out.push('loop_', '_atom_site_moment.label', '_atom_site_moment.crystalaxis_x', '_atom_site_moment.crystalaxis_y', '_atom_site_moment.crystalaxis_z', '_atom_site_moment.symmform');
    for (const [a, label] of mag) out.push(`${label} ${cartToCrystal(a.mag, s.lattice).map(x => num(x, 5)).join(' ')} 'mx,my,mz'`);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- VASP MAGMOM

/** "4*5 4*-5 8*0": consecutive equal numbers collapsed the way INCAR allows. */
export function compressRuns(values) {
  const out = [];
  for (let i = 0; i < values.length;) {
    let j = i;
    while (j < values.length && values[j] === values[i]) j++;
    out.push(j - i > 1 ? `${j - i}*${values[i]}` : String(values[i]));
    i = j;
  }
  return out.join(' ');
}
const r3 = x => { const v = Math.round(x * 1000) / 1000; return v === 0 ? 0 : v; };

/**
 * INCAR MAGMOM line for atoms in the order they will be written to the POSCAR (already grouped by element).
 * mode 'collinear': one signed number per atom along the common axis (returns null if the moments are not collinear).
 * mode 'noncollinear': three Cartesian numbers per atom (for LNONCOLLINEAR = .TRUE.). Atoms without a moment get 0.
 */
export function magmomLine(atoms, mode = 'collinear') {
  if (mode === 'noncollinear') return 'MAGMOM = ' + compressRuns(atoms.flatMap(a => (a.mag || [0, 0, 0]).map(r3)));
  let ref = null, big = 0;
  for (const a of atoms) if (a.mag && norm(a.mag) > big + 1e-9) { big = norm(a.mag); ref = a.mag.map(x => x / big); }
  if (!ref) return 'MAGMOM = ' + compressRuns(atoms.map(() => 0));
  const vals = [];
  for (const a of atoms) {
    const m = a.mag || [0, 0, 0], along = dot(m, ref);
    if (Math.sqrt(Math.max(0, dot(m, m) - along * along)) > 0.05) return null;    // a moment off the common axis
    vals.push(r3(along));
  }
  return 'MAGMOM = ' + compressRuns(vals);
}
