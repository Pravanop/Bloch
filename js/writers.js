import { paramsFromLattice, fracToCart, wrap01 } from './crystal.js';

const f8 = x => (x >= 0 ? ' ' : '') + x.toFixed(10);

/** Group atoms by element (VASP needs contiguous species), keeping first-appearance order. */
function grouped(atoms) {
  const order = [];
  const by = new Map();
  for (const a of atoms) {
    if (!by.has(a.el)) { by.set(a.el, []); order.push(a.el); }
    by.get(a.el).push(a);
  }
  return order.map(el => ({ el, atoms: by.get(el) }));
}

/** Atoms in the order writePOSCAR lists them (grouped by element). */
export const poscarOrder = atoms => grouped(atoms).flatMap(g => g.atoms);

export function writePOSCAR(s) {
  const g = grouped(s.atoms);
  const hasSD = s.atoms.some(a => a.sd);
  const out = [s.title || 'lattice export'];
  out.push('1.0');
  for (const v of s.lattice) out.push('  ' + v.map(f8).join(' '));
  out.push('  ' + g.map(x => x.el).join('  '));
  out.push('  ' + g.map(x => x.atoms.length).join('  '));
  if (hasSD) out.push('Selective dynamics');
  out.push('Direct');
  for (const grp of g) for (const a of grp.atoms) {
    let l = '  ' + a.f.map(f8).join(' ');
    if (hasSD) l += '  ' + (a.sd || [true, true, true]).map(b => (b ? 'T' : 'F')).join(' ');
    out.push(l);
  }
  return out.join('\n') + '\n';
}

export function writeCIF(s) {
  const p = paramsFromLattice(s.lattice);
  const out = [
    'data_lattice', '_symmetry_space_group_name_H-M   \'P 1\'', '_symmetry_Int_Tables_number   1',
    `_cell_length_a   ${p.a.toFixed(6)}`, `_cell_length_b   ${p.b.toFixed(6)}`, `_cell_length_c   ${p.c.toFixed(6)}`,
    `_cell_angle_alpha   ${p.alpha.toFixed(6)}`, `_cell_angle_beta   ${p.beta.toFixed(6)}`, `_cell_angle_gamma   ${p.gamma.toFixed(6)}`,
    'loop_', '_symmetry_equiv_pos_as_xyz', "  'x, y, z'",
    'loop_', '_atom_site_label', '_atom_site_type_symbol', '_atom_site_fract_x', '_atom_site_fract_y', '_atom_site_fract_z', '_atom_site_occupancy',
  ];
  const cnt = {};
  for (const a of s.atoms) {
    cnt[a.el] = (cnt[a.el] || 0) + 1;
    out.push(`${a.el}${cnt[a.el]} ${a.el} ${a.f.map(x => wrap01(x).toFixed(8)).join(' ')} 1`);
  }
  return out.join('\n') + '\n';
}

export function writeXYZ(s) {
  const L = s.lattice.flat().map(x => x.toFixed(8)).join(' ');
  const out = [String(s.atoms.length), `Lattice="${L}" Properties=species:S:1:pos:R:3 pbc="T T T"`];
  for (const a of s.atoms) {
    const r = fracToCart(a.f, s.lattice);
    out.push(`${a.el} ${r.map(x => x.toFixed(8)).join(' ')}`);
  }
  return out.join('\n') + '\n';
}
