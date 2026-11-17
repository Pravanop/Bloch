// Choosing a file format by name, and deciding when overwriting a file would lose information.
import { writePOSCAR, writeCIF, writeXYZ } from './writers.js';
import { writeMCIF } from './magnetic.js';

/** 'poscar' | 'cif' | 'mcif' | 'xyz' by file name (VASP names like POSCAR, CONTCAR, *.vasp and unknown names → poscar). */
export function formatForName(name) {
  const n = (name || '').split(/[\\/]/).pop().toLowerCase();
  if (/\.mcif$/.test(n)) return 'mcif';
  if (/\.cif$/.test(n)) return 'cif';
  if (/\.(xyz|extxyz)$/.test(n)) return 'xyz';
  return 'poscar';
}

export function serialize(structure, format) {
  return format === 'cif' ? writeCIF(structure) : format === 'mcif' ? writeMCIF(structure) : format === 'xyz' ? writeXYZ(structure) : writePOSCAR(structure);
}

/** Default file name for Save As. */
export function suggestName(name, format) {
  const base = (name || 'structure').replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '_') || 'structure';
  return format === 'cif' ? `${base}.cif` : format === 'mcif' ? `${base}.mcif` : format === 'xyz' ? `${base}.xyz` : `POSCAR_${base}`;
}

/**
 * What would overwriting the original file with a structure-only file lose?
 * Returns null (nothing), or { block: true, why } (must not overwrite), or { block: false, why } (ask first).
 */
export function overwriteRisk(originalName, format, hasVolumetric) {
  const n = (originalName || '').split(/[\\/]/).pop();
  if (hasVolumetric || /^(chgcar|chg|parchg|aeccar|locpot|elfcar)/i.test(n) || /\.(cube|cub)$/i.test(n)) {
    return { block: true, why: 'This file holds volumetric (density/potential) data, which Bloch does not write back. Use Save As to write the structure to a new file.' };
  }
  if ((format === 'cif' || format === 'mcif') && /\.m?cif$/i.test(n)) {
    return { block: false, why: `Bloch saves ${format === 'mcif' ? 'magnetic ' : ''}CIF files in P1: every atom is listed and the symmetry operators, atom labels and occupancies are dropped. Overwrite the original anyway?` };
  }
  return null;
}
