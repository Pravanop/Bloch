// File parsers. Each returns { structure, volumetric?, warnings[] }.
//   structure = { title, lattice:[[..]x3], periodic, atoms:[{el, f:[x,y,z], sd?:[bool x3], occ?}] }
//   volumetric = { n:[nx,ny,nz], data:Float32Array (x fastest), label }
import { cleanSymbol, symbolFromZ } from './elements.js';
import { latticeFromParams, invert, cartToFrac, fracToCart, volume, wrap01, sub, norm } from './crystal.js';
import { crystalToCart, transformMoment } from './magnetic.js';

const BOHR = 0.529177210903;

export function parseAny(text, filename = '') {
  const name = filename.split('/').pop();
  const lower = name.toLowerCase();
  if (/\.m?cif$/.test(lower) || /^\s*(#|data_)/.test(text.slice(0, 200)) && /_cell_length_a/.test(text.slice(0, 20000))) return parseCIF(text);
  if (/\.(cube|cub)$/.test(lower)) return parseCube(text);
  if (/\.(xyz|extxyz)$/.test(lower)) return parseXYZ(text);
  if (/^(chgcar|chg|parchg|aeccar|locpot|elfcar)/i.test(name) || /\.(chgcar|locpot)$/i.test(name)) return parsePOSCAR(text, name, true);
  if (/(poscar|contcar|\.vasp|\.poscar)/i.test(name)) return parsePOSCAR(text, name, false);
  // content sniffing
  const lines = text.split(/\r?\n/);
  if (/^\s*\d+\s*$/.test(lines[0]) && lines.length > 2) return parseXYZ(text);
  if (/_cell_length_a/.test(text)) return parseCIF(text);
  return parsePOSCAR(text, name, false);
}

// ---------------------------------------------------------------- CIF

function tokenizeCIF(text) {
  const toks = [];
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line[0] === ';') {
      let s = line.slice(1);
      while (++li < lines.length && lines[li][0] !== ';') s += '\n' + lines[li];
      toks.push({ t: 'v', v: s.trim() });
      continue;
    }
    let i = 0;
    const n = line.length;
    while (i < n) {
      const ch = line[i];
      if (ch === ' ' || ch === '\t') { i++; continue; }
      if (ch === '#') break;
      if (ch === "'" || ch === '"') {
        let j = i + 1;
        while (j < n && !(line[j] === ch && (j + 1 === n || line[j + 1] === ' ' || line[j + 1] === '\t'))) j++;
        toks.push({ t: 'v', v: line.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
      let j = i;
      while (j < n && line[j] !== ' ' && line[j] !== '\t') j++;
      const w = line.slice(i, j);
      const lw = w.toLowerCase();
      if (w[0] === '_') toks.push({ t: 'tag', v: lw });
      else if (lw === 'loop_') toks.push({ t: 'loop' });
      else if (lw.startsWith('data_')) toks.push({ t: 'data', v: w });
      else toks.push({ t: 'v', v: w });
      i = j;
    }
  }
  return toks;
}

function cifNum(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const t = String(s).replace(/\(\d+\)$/, '');
  if (t === '?' || t === '.') return null;
  if (t.includes('/')) { const [p, q] = t.split('/'); return parseFloat(p) / parseFloat(q); }
  const v = parseFloat(t);
  return Number.isNaN(v) ? null : v;
}

function parseSymop(str) {
  const comps = str.replace(/\s+/g, '').toLowerCase().split(',');
  if (comps.length !== 3) return null;
  const R = [], t = [];
  for (const comp of comps) {
    const row = [0, 0, 0];
    let tr = 0;
    const re = /([+-]?)(?:(\d+(?:\.\d*)?|\.\d+)(?:\/(\d+))?\*?)?([xyz])?/g;
    let m;
    while ((m = re.exec(comp)) !== null) {
      if (m[0] === '') { re.lastIndex++; continue; }
      if (m[2] === undefined && m[4] === undefined) continue;
      const sign = m[1] === '-' ? -1 : 1;
      let num = m[2] !== undefined ? parseFloat(m[2]) : 1;
      if (m[3] !== undefined) num /= parseFloat(m[3]);
      if (m[4]) row['xyz'.indexOf(m[4])] += sign * num;
      else tr += sign * num;
    }
    R.push(row); t.push(tr);
  }
  return { R, t };
}

/** Magnetic operator "x+1/2,-y,z,-1": the optional 4th item is the time reversal (+1 or -1). */
function parseMagSymop(str) {
  const parts = String(str).replace(/\s+/g, '').split(',');
  const op = parseSymop(parts.slice(0, 3).join(','));
  if (!op) return null;
  return { ...op, theta: parts.length >= 4 && parseInt(parts[3], 10) < 0 ? -1 : 1 };
}

export function parseCIF(text) {
  const warnings = [];
  const toks = tokenizeCIF(text);
  const items = {};           // tag -> value
  const loops = [];           // { tags:[], rows:[[..]] }
  let i = 0, seenData = false;
  while (i < toks.length) {
    const tk = toks[i];
    if (tk.t === 'data') { if (seenData) break; seenData = true; i++; continue; }
    if (tk.t === 'loop') {
      i++;
      const tags = [];
      while (i < toks.length && toks[i].t === 'tag') tags.push(toks[i++].v);
      const vals = [];
      while (i < toks.length && toks[i].t === 'v') vals.push(toks[i++].v);
      const rows = [];
      for (let k = 0; k + tags.length <= vals.length; k += tags.length) rows.push(vals.slice(k, k + tags.length));
      loops.push({ tags, rows });
      continue;
    }
    if (tk.t === 'tag') {
      if (toks[i + 1] && toks[i + 1].t === 'v') { items[tk.v] = toks[i + 1].v; i += 2; } else i++;
      continue;
    }
    i++;
  }

  const get = (...names) => { for (const n of names) if (items[n] !== undefined) return cifNum(items[n]); return null; };
  const a = get('_cell_length_a'), b = get('_cell_length_b'), c = get('_cell_length_c');
  if (a == null || b == null || c == null) throw new Error('CIF: missing cell lengths');
  const al = get('_cell_angle_alpha') ?? 90, be = get('_cell_angle_beta') ?? 90, ga = get('_cell_angle_gamma') ?? 90;
  const lattice = latticeFromParams(a, b, c, al, be, ga);

  // symmetry operations
  let ops = [];
  for (const lp of loops) {
    const ix = lp.tags.findIndex(t => t === '_symmetry_equiv_pos_as_xyz' || t === '_space_group_symop_operation_xyz');
    if (ix >= 0) { ops = lp.rows.map(r => parseSymop(r[ix])).filter(Boolean); break; }
  }
  if (!ops.length) {
    const single = items['_symmetry_equiv_pos_as_xyz'] || items['_space_group_symop_operation_xyz'];
    if (single) { const o = parseSymop(single); if (o) ops = [o]; }
  }
  // magnetic CIF: the magnetic operators carry a time reversal, and each moment is given as components along a, b, c (µB)
  const moments = new Map();                                    // atom label → Cartesian moment
  const momLoop = loops.find(l => l.tags.includes('_atom_site_moment.label'));
  if (momLoop) {
    const mt = momLoop.tags, ml = mt.indexOf('_atom_site_moment.label');
    const mx = ['x', 'y', 'z'].map(k => mt.indexOf('_atom_site_moment.crystalaxis_' + k));
    if (mx.every(k => k >= 0)) {
      for (const r of momLoop.rows) {
        const c = mx.map(k => cifNum(r[k]));
        if (c.every(v => v != null)) moments.set(r[ml], crystalToCart(c, lattice));
      }
    } else warnings.push('This magnetic CIF gives its moments in a form Bloch does not read (only crystalaxis_x/y/z components are supported).');
  }
  const magOpLoop = loops.find(l => l.tags.includes('_space_group_symop_magn_operation.xyz'));
  if (magOpLoop) {
    const ox = magOpLoop.tags.indexOf('_space_group_symop_magn_operation.xyz');
    const mops = magOpLoop.rows.map(r => parseMagSymop(r[ox])).filter(Boolean);
    let cens = [{ R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], theta: 1 }];
    const cenLoop = loops.find(l => l.tags.includes('_space_group_symop_magn_centering.xyz'));
    if (cenLoop) {
      const cx = cenLoop.tags.indexOf('_space_group_symop_magn_centering.xyz');
      const c = cenLoop.rows.map(r => parseMagSymop(r[cx])).filter(Boolean);
      if (c.length) cens = c;
    }
    if (mops.length) {
      ops = [];
      for (const c of cens) for (const o of mops) ops.push({ R: o.R, t: o.t.map((v, k) => v + c.t[k]), theta: o.theta * c.theta });
    }
  }
  if (loops.some(l => l.tags.some(t => t.startsWith('_atom_site_moment_fourier')))) {
    warnings.push('This magnetic CIF describes a modulated (incommensurate) structure; the Fourier components are not shown.');
  }
  const sg = items['_symmetry_space_group_name_h-m'] || items['_space_group_name_h-m_alt'] || '';
  if (!ops.length) {
    ops = [{ R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] }];
    if (sg && !/^p\s*1$/i.test(sg.trim())) warnings.push(`CIF has no symmetry operators listed for "${sg}"; showing asymmetric unit only.`);
  }

  // atom sites
  const siteLoop = loops.find(l => l.tags.includes('_atom_site_fract_x'));
  if (!siteLoop) throw new Error('CIF: no _atom_site_fract_x loop');
  const T = siteLoop.tags;
  const col = n => T.indexOf(n);
  const cx = col('_atom_site_fract_x'), cy = col('_atom_site_fract_y'), cz = col('_atom_site_fract_z');
  const ct = col('_atom_site_type_symbol'), cl = col('_atom_site_label'), co = col('_atom_site_occupancy');

  const Linv = invert(lattice);
  void Linv;
  const atoms = [];
  let partial = 0;
  for (const row of siteLoop.rows) {
    const el = cleanSymbol(row[ct >= 0 ? ct : cl]);
    const f0 = [cifNum(row[cx]), cifNum(row[cy]), cifNum(row[cz])];
    if (f0.some(v => v == null)) continue;
    const occ = co >= 0 ? (cifNum(row[co]) ?? 1) : 1;
    if (occ < 0.999) partial++;
    const label = cl >= 0 ? row[cl] : undefined;
    const m0 = moments.get(label);
    for (const op of ops) {
      const f = [0, 1, 2].map(r => wrap01(op.R[r][0] * f0[0] + op.R[r][1] * f0[1] + op.R[r][2] * f0[2] + op.t[r]));
      // wrap1 → 0 for values numerically at 1
      for (let k = 0; k < 3; k++) if (f[k] > 1 - 1e-6) f[k] = 0;
      let dup = false;
      for (const o of atoms) {
        if (o.el !== el) continue;
        let d = sub(f, o.f).map(x => x - Math.round(x));
        const r = fracToCart(d, lattice);
        if (r[0] * r[0] + r[1] * r[1] + r[2] * r[2] < 0.05 * 0.05) { dup = true; break; }
      }
      if (dup) continue;
      const at = { el, f, label, occ: occ < 0.999 ? occ : undefined };
      if (m0) { const mag = transformMoment(m0, op.R, op.theta ?? 1, lattice); if (norm(mag) > 1e-9) at.mag = mag; }
      atoms.push(at);
    }
  }
  if (partial) warnings.push(`${partial} site(s) have partial occupancy; all shown at full occupancy.`);

  return {
    structure: { title: items['_chemical_name_mineral'] || items['_chemical_formula_sum'] || 'CIF structure', lattice, periodic: true, atoms },
    warnings,
  };
}

// ---------------------------------------------------------------- POSCAR / CHGCAR

export function parsePOSCAR(text, name = '', wantVolume = false) {
  const warnings = [];
  const lines = text.split(/\r?\n/);
  let li = 0;
  const title = lines[li++].trim();
  let sc = parseFloat(lines[li++]);
  const L = [];
  for (let k = 0; k < 3; k++) L.push(lines[li++].trim().split(/\s+/).slice(0, 3).map(Number));
  if (sc < 0) sc = Math.cbrt(-sc / volume(L));
  const lattice = L.map(v => v.map(x => x * sc));

  let tok = lines[li++].trim().split(/\s+/);
  let symbols, counts;
  if (isNaN(Number(tok[0]))) {
    symbols = tok.map(cleanSymbol);
    counts = lines[li++].trim().split(/\s+/).map(Number);
  } else {
    counts = tok.map(Number);
    const guess = title.split(/\s+/).map(cleanSymbol).filter(s => s !== 'X');
    symbols = counts.map((_, i) => guess[i] || 'X');
    if (guess.length < counts.length) warnings.push('POSCAR has no element line (VASP4); species set to X – edit element names.');
  }
  let line = lines[li++].trim();
  let selective = false;
  if (/^s/i.test(line)) { selective = true; line = lines[li++].trim(); }
  const cartesian = /^[ckCK]/.test(line);
  const Linv = invert(lattice);
  const atoms = [];
  for (let s = 0; s < counts.length; s++) {
    for (let k = 0; k < counts[s]; k++) {
      const t = lines[li++].trim().split(/\s+/);
      let r = [parseFloat(t[0]), parseFloat(t[1]), parseFloat(t[2])];
      let f = cartesian ? cartToFrac(r.map(x => x * sc), Linv) : r;
      const at = { el: symbols[s], f };
      if (selective && t.length >= 6) at.sd = [t[3], t[4], t[5]].map(x => /^t/i.test(x));
      atoms.push(at);
    }
  }
  const out = { structure: { title, lattice, periodic: true, atoms }, warnings };

  if (wantVolume) {
    while (li < lines.length && lines[li].trim() === '') li++;
    const dims = (lines[li++] || '').trim().split(/\s+/).map(Number);
    if (dims.length === 3 && dims.every(Number.isInteger)) {
      const [nx, ny, nz] = dims;
      const N = nx * ny * nz;
      const data = new Float32Array(N);
      let got = 0;
      while (got < N && li < lines.length) {
        const t = lines[li++].trim();
        if (!t) continue;
        const parts = t.split(/\s+/);
        for (let p = 0; p < parts.length && got < N; p++) data[got++] = parseFloat(parts[p]);
      }
      if (got < N) warnings.push(`Volumetric block truncated (${got}/${N} values).`);
      if (/^(chg|parchg|aeccar)/i.test(name.split('/').pop())) {
        const V = volume(lattice);
        for (let q = 0; q < N; q++) data[q] /= V;
      }
      const base = name.split('/').pop();
      const unit = /^(chg|parchg|aeccar)/i.test(base) ? 'e/Å³' : /^locpot/i.test(base) ? 'eV' : '';
      out.volumetric = { n: dims, data, label: name || 'volume', unit };
    } else warnings.push('Could not find volumetric grid after atom positions.');
  }
  return out;
}

// ---------------------------------------------------------------- XYZ / extXYZ

export function parseXYZ(text) {
  const warnings = [];
  const lines = text.split(/\r?\n/);
  const n = parseInt(lines[0]);
  const comment = lines[1] || '';
  const raw = [];
  for (let i = 0; i < n; i++) {
    const t = lines[2 + i].trim().split(/\s+/);
    raw.push({ el: /^\d+$/.test(t[0]) ? symbolFromZ(+t[0]) : cleanSymbol(t[0]), r: [+t[1], +t[2], +t[3]] });
  }
  const m = /Lattice\s*=\s*"([^"]+)"/i.exec(comment);
  let lattice, periodic = false;
  if (m) {
    const v = m[1].trim().split(/\s+/).map(Number);
    lattice = [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)];
    periodic = true;
  } else {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const a of raw) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], a.r[k]); hi[k] = Math.max(hi[k], a.r[k]); }
    const pad = 8;
    lattice = [[hi[0] - lo[0] + 2 * pad, 0, 0], [0, hi[1] - lo[1] + 2 * pad, 0], [0, 0, hi[2] - lo[2] + 2 * pad]];
    for (const a of raw) a.r = [a.r[0] - lo[0] + pad, a.r[1] - lo[1] + pad, a.r[2] - lo[2] + pad];
    warnings.push('XYZ has no lattice: molecule placed in a padded box (non-periodic).');
  }
  const Linv = invert(lattice);
  return {
    structure: { title: comment.replace(/Lattice\s*=\s*"[^"]*"/i, '').trim().slice(0, 80) || 'XYZ', lattice, periodic, atoms: raw.map(a => ({ el: a.el, f: cartToFrac(a.r, Linv) })) },
    warnings,
  };
}

// ---------------------------------------------------------------- Gaussian cube

export function parseCube(text) {
  const warnings = [];
  const lines = text.split(/\r?\n/);
  const title = (lines[0] || '').trim() + ' ' + (lines[1] || '').trim();
  const h = lines[2].trim().split(/\s+/).map(Number);
  let nat = h[0];
  const origin = h.slice(1, 4);
  const dims = [], vox = [];
  let unit = 1;
  for (let k = 0; k < 3; k++) {
    const t = lines[3 + k].trim().split(/\s+/).map(Number);
    if (t[0] < 0) unit = 1;           // Angstrom
    else unit = BOHR;
    dims.push(Math.abs(t[0]));
    vox.push(t.slice(1, 4));
  }
  const bohr = lines[3].trim().split(/\s+/).map(Number)[0] > 0;
  const f = bohr ? BOHR : 1;
  void unit;
  const lattice = vox.map((v, k) => v.map(x => x * dims[k] * f));
  const hasOrbHeader = nat < 0;
  nat = Math.abs(nat);
  const atoms = [];
  const Linv = invert(lattice);
  for (let i = 0; i < nat; i++) {
    const t = lines[6 + i].trim().split(/\s+/).map(Number);
    const r = [(t[2] - origin[0]) * f, (t[3] - origin[1]) * f, (t[4] - origin[2]) * f];
    atoms.push({ el: symbolFromZ(Math.round(t[0])), f: cartToFrac(r, Linv).map(wrap01) });
  }
  let li = 6 + nat + (hasOrbHeader ? 1 : 0);
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  const raw = new Float32Array(N);
  let got = 0;
  while (got < N && li < lines.length) {
    const t = lines[li++].trim();
    if (!t) continue;
    const parts = t.split(/\s+/);
    for (let p = 0; p < parts.length && got < N; p++) raw[got++] = parseFloat(parts[p]);
  }
  if (got < N) warnings.push(`Cube data truncated (${got}/${N}).`);
  // cube order: x slowest, z fastest → convert to x fastest
  const data = new Float32Array(N);
  for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
    data[ix + nx * (iy + ny * iz)] = raw[(ix * ny + iy) * nz + iz];
  }
  return {
    structure: { title: title.trim() || 'cube', lattice, periodic: true, atoms },
    volumetric: { n: dims, data, label: 'cube', unit: 'a.u.' },
    warnings,
  };
}
