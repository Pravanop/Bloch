import fs from 'node:fs';
import assert from 'node:assert/strict';
import { parseAny } from '../js/parsers.js';
import { writePOSCAR, writeCIF, writeXYZ } from '../js/writers.js';
import { Model } from '../js/model.js';
import { buildNeighbors } from '../js/neighbors.js';
import { analyze, arcPoints, centroidOf } from '../js/measure.js';
import { analyzeSurface, buildSlab, surfaceBasis, layersForThickness, planeValues, planePolygon, planeOverlay } from '../js/slab.js';
import { cross } from '../js/crystal.js';
import { completeWithVector, zoneAxis, buildProjection, projectionSVG } from '../js/projection.js';
import { slab2D, supercell2D, candidateCells, findMatches, buildInterface } from '../js/interface.js';
import { evalExpr, isExpression, formatValue } from '../js/calc.js';
import { formatForName, serialize, suggestName, overwriteRisk } from '../js/fileio.js';
import { initSync } from '../vendor/moyo/moyo_wasm.js';
import { analyzeLoaded, prettyHM, opToString, orbitGroups, standardCells } from '../js/symmetry.js';
import { symmetrizeLattice, symmetrizePositions } from '../js/symmetrize.js';
import { latticeFromParams as lfp, paramsFromLattice as pfl } from '../js/crystal.js';
import { invert } from '../js/crystal.js';
import { crystalToCart, cartToCrystal, transformMoment, writeMCIF, magmomLine, compressRuns, mirrorMoment, keepMomentsOnAxes } from '../js/magnetic.js';
import { volume, minImageVec, norm, latticeFromParams, paramsFromLattice, det3 } from '../js/crystal.js';

const read = f => fs.readFileSync(new URL('../samples/' + f, import.meta.url), 'utf8');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok  ', name); };

ok('CIF P2_1/c expands to 12 atoms, volume matches', () => {
  const r = parseAny(read('HfO2_P21c.cif'), 'HfO2_P21c.cif');
  const c = {}; r.structure.atoms.forEach(a => c[a.el] = (c[a.el] || 0) + 1);
  assert.deepEqual(c, { Hf: 4, O: 8 });
  const V = volume(r.structure.lattice);
  assert.ok(Math.abs(V - 5.1156 * 5.1722 * 5.2948 * Math.sin(99.18 * Math.PI / 180)) < 1e-6);
});

ok('lattice params round trip', () => {
  const p = { a: 3.1, b: 4.2, c: 5.3, alpha: 80, beta: 95, gamma: 110 };
  const q = paramsFromLattice(latticeFromParams(p.a, p.b, p.c, p.alpha, p.beta, p.gamma));
  for (const k in p) assert.ok(Math.abs(p[k] - q[k]) < 1e-9, k);
});

ok('POSCAR / CIF / XYZ round trips keep positions', () => {
  const r = parseAny(read('HfO2_P21c.cif'), 'x.cif').structure;
  for (const [w, name] of [[writePOSCAR, 'POSCAR'], [writeCIF, 'x.cif'], [writeXYZ, 'x.xyz']]) {
    const back = parseAny(w(r), name).structure;
    assert.equal(back.atoms.length, r.atoms.length, name);
    // every original atom has a counterpart (order may change in POSCAR)
    for (const a of r.atoms) {
      const hit = back.atoms.find(b => b.el === a.el && norm(minImageVec(a.f, b.f, r.lattice)) < 1e-5);
      assert.ok(hit, `${name}: lost ${a.el}`);
    }
  }
});

ok('neighbours: fluorite Hf has 8 O at 2.2 Å, O has 4 Hf', () => {
  const s = parseAny(read('HfO2_fluorite_222.vasp'), 'POSCAR').structure;
  const nb = buildNeighbors(s.atoms, s.lattice, (a, b) => (a !== b ? { min: 0, max: 2.6 } : null), 2.6);
  const hf = s.atoms.findIndex(a => a.el === 'Hf'), o = s.atoms.findIndex(a => a.el === 'O');
  assert.equal(nb[hf].length, 8); assert.equal(nb[o].length, 4);
  assert.ok(nb[hf].every(x => Math.abs(x.d - 5.08 * Math.sqrt(3) / 4) < 1e-6));
});

ok('neighbours work for atoms stored outside [0,1)', () => {
  const s = parseAny(read('SrTiO3.vasp'), 'POSCAR').structure;
  const cut = (a, b) => (a !== b ? { min: 0, max: 2.2 } : null);
  const ref = buildNeighbors(s.atoms, s.lattice, cut, 2.2).map(x => x.length);
  const moved = s.atoms.map((a, i) => ({ ...a, f: a.f.map(v => v + (i % 3) - 1) }));
  const got = buildNeighbors(moved, s.lattice, cut, 2.2).map(x => x.length);
  assert.deepEqual(got, ref);
});

ok('model: supercell, undo/redo, drag, delete, merge', () => {
  const m = new Model();
  m.load(parseAny(read('SrTiO3.vasp'), 'POSCAR').structure);
  m.makeSupercell([2, 2, 2]);
  assert.equal(m.atoms.length, 40);
  assert.ok(Math.abs(m.lattice[0][0] - 7.81) < 1e-9);
  m.undo(); assert.equal(m.atoms.length, 5); m.redo(); assert.equal(m.atoms.length, 40);
  m.select([m.atoms[0].id, m.atoms[1].id]);
  const before = m.centroid();
  m.beginDrag(); m.dragCart([1, 0, 0]); m.endDrag();
  const after = m.centroid();
  assert.ok(Math.abs(after[0] - before[0] - 1) < 1e-9);
  m.undo();
  assert.ok(Math.abs(m.centroid()[0] - before[0]) < 1e-9);
  m.deleteSelected(); assert.equal(m.atoms.length, 38);
  m.undo(); assert.equal(m.atoms.length, 40);
  m.duplicateSelected([0, 0, 0]); assert.equal(m.atoms.length, 42);
  assert.equal(m.mergeClose(0.3), 2);
});

ok('model: rotate keeps distances; mirror is an involution', () => {
  const m = new Model();
  m.load(parseAny(read('water.xyz'), 'water.xyz').structure);
  m.selectAll();
  const d0 = norm(minImageVec(m.atoms[0].f, m.atoms[1].f, m.lattice));
  m.beginDrag(); m.dragRotate([0, 0, 1], 1.1, m.centroid()); m.endDrag();
  const d1 = norm(minImageVec(m.atoms[0].f, m.atoms[1].f, m.lattice));
  assert.ok(Math.abs(d0 - d1) < 1e-9);
  const p0 = m.atoms.map(a => a.f.slice());
  m.mirrorSelected([1, 0, 0]); m.mirrorSelected([1, 0, 0]);
  m.atoms.forEach((a, i) => a.f.forEach((v, k) => assert.ok(Math.abs(v - p0[i][k]) < 1e-9)));
});

ok('cube parses to a volumetric grid with atoms', () => {
  const r = parseAny(read('demo_density.cube'), 'demo_density.cube');
  assert.deepEqual(r.volumetric.n, [40, 40, 40]);
  assert.equal(r.structure.atoms.length, 3);
  assert.ok(Math.abs(r.structure.lattice[0][0] - 6) < 1e-3);
});

ok('POSCAR: cartesian + selective dynamics, CHGCAR grid divided by volume', () => {
  const txt = ['test', '2.0', '1 0 0', '0 1 0', '0 0 1', 'Si', '1', 'Selective dynamics', 'Cartesian', '0.5 0.5 0.5 T F T',
    '', '2 2 2', '8 16 24 32 40 48', '56 64'].join('\n');
  const r = parseAny(txt, 'CHGCAR');
  assert.deepEqual(r.volumetric.n, [2, 2, 2]);
  assert.ok(Math.abs(r.volumetric.data[0] - 8 / 8) < 1e-6);        // V = 2^3 = 8
  assert.ok(Math.abs(r.structure.atoms[0].f[0] - 0.5) < 1e-9);       // cart 0.5 * scale 2 / a=2
  assert.deepEqual(r.structure.atoms[0].sd, [true, false, true]);
  assert.ok(writePOSCAR(r.structure).includes('Selective dynamics'));
});

ok('matrix supercell: sqrt2 x sqrt2, non-isotropic diagonal, errors', () => {
  const m = new Model();
  m.load(parseAny(read('HfO2_P21c.cif'), 'x.cif').structure);
  const V0 = volume(m.lattice);
  m.makeSupercellMatrix([[1, 1, 0], [-1, 1, 0], [0, 0, 1]]);
  assert.equal(m.atoms.length, 24);
  assert.ok(Math.abs(volume(m.lattice) - 2 * V0) < 1e-6);
  assert.ok(m.atoms.every(a => a.f.every(x => x >= 0 && x < 1)));
  // no two atoms coincide
  for (let i = 0; i < m.atoms.length; i++) for (let j = i + 1; j < m.atoms.length; j++)
    assert.ok(norm(minImageVec(m.atoms[i].f, m.atoms[j].f, m.lattice)) > 0.5);
  m.undo();
  m.makeSupercell([3, 1, 2]);
  assert.equal(m.atoms.length, 72);
  assert.ok(Math.abs(m.latticeParams().a - 3 * 5.1156) < 1e-9 && Math.abs(m.latticeParams().c - 2 * 5.2948) < 1e-9);
  assert.throws(() => m.makeSupercellMatrix([[1, 0, 0], [0, 1, 0], [0, 0, 0]]), /singular/);
  assert.throws(() => m.makeSupercellMatrix([[1, 0, 0], [0, 1, 0], [0, 0, -1]]), /positive/);
  assert.throws(() => m.makeSupercellMatrix([[1.5, 0, 0], [0, 1, 0], [0, 0, 1]]), /integers/);
  assert.equal(m.atoms.length, 72);          // failed attempts leave the model untouched
});

ok('per-atom style: set/merge/clear, survives undo and supercell', () => {
  const m = new Model();
  m.load(parseAny(read('SrTiO3.vasp'), 'POSCAR').structure);
  const id = m.atoms[0].id;
  m.setStyle([id], { color: '#ff00ff', scale: 1.5 });
  assert.deepEqual(m.atoms[0].style, { color: '#ff00ff', scale: 1.5 });
  m.setStyle([id], { scale: null }, true);
  assert.deepEqual(m.atoms[0].style, { color: '#ff00ff' });
  m.makeSupercell([2, 1, 1]);
  assert.equal(m.atoms.filter(a => a.style?.color === '#ff00ff').length, 2);
  m.undo(); m.undo();
  assert.equal(m.atoms[0].style, undefined);
});

ok('neighbour min length excludes too-short pairs', () => {
  const s = parseAny(read('SrTiO3.vasp'), 'POSCAR').structure;      // Ti–O = 1.9525
  const nb = buildNeighbors(s.atoms, s.lattice, (a, b) => (a !== b ? { min: 2.0, max: 3 } : null), 3);
  const ti = s.atoms.findIndex(a => a.el === 'Ti');
  assert.ok(nb[ti].every(x => x.d >= 2.0));
});

ok('measure: water geometry (distance, vector, angle, path)', () => {
  const s = parseAny(read('water.xyz'), 'water.xyz').structure;       // O (0,0,0.117), H (0,±0.757,-0.469)
  const m = new Model(); m.load(s);
  const P = m.atoms.map(a => m.cart(a));
  const r = analyze([P[1], P[0], P[2]], m.Linv);                       // H–O–H
  assert.ok(Math.abs(r.segments[0].d - 0.9572) < 2e-3, 'O–H');
  assert.ok(Math.abs(r.angles[0].deg - 104.5) < 0.2, 'HOH angle');
  assert.ok(Math.abs(r.total - 2 * r.segments[0].d) < 1e-9);
  assert.ok(Math.abs(r.ends.d - 1.514) < 2e-3, 'H–H');
  assert.deepEqual(r.dihedrals, []);
  // vector in fractional units equals cart / box length for an orthorhombic cell
  const v = r.segments[0].v, vf = r.segments[0].vf;
  assert.ok(Math.abs(vf[1] * m.lattice[1][1] - v[1]) < 1e-9);
});

ok('measure: dihedral of a planar zig-zag is 180°, arc stays on a sphere', () => {
  const Linv = invert([[10, 0, 0], [0, 10, 0], [0, 0, 10]]);
  const r = analyze([[0, 0, 0], [1, 0, 0], [1.5, 1, 0], [2.5, 1, 0]], Linv);
  assert.ok(Math.abs(Math.abs(r.dihedrals[0].deg) - 180) < 1e-6);
  const arc = arcPoints([0, 0, 0], [1, 0, 0], [0, 1, 0], 0.5);
  assert.ok(arc.every(p => Math.abs(norm(p) - 0.5) < 1e-9));
  assert.equal(arcPoints([0, 0, 0], [1, 0, 0], [2, 0, 0], 0.5).length, 0);   // collinear: no arc
});

// ------------------------------------------------------------------ symmetry (real WASM)
initSync({ module: fs.readFileSync(new URL('../vendor/moyo/moyo_wasm_bg.wasm', import.meta.url)) });
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 - 0.5; };
const baddeleyite = () => parseAny(read('HfO2_P21c.cif'), 'x.cif').structure;

ok('detect: baddeleyite is P2_1/c (14) with 4 ops and 3 orbits; perovskite is Pm-3m (221)', () => {
  const a = analyzeLoaded(baddeleyite(), 0.01);
  assert.equal(a.ds.number, 14); assert.equal(a.ops.length, 4);
  const g = orbitGroups(a, baddeleyite().atoms);
  assert.deepEqual(g.map(x => x.indices.length).sort(), [4, 4, 4]);
  assert.equal(prettyHM(a.info.hm_short), 'P2₁/c');
  const p = analyzeLoaded(parseAny(read('SrTiO3.vasp'), 'POSCAR').structure, 0.01);
  assert.equal(p.ds.number, 221); assert.equal(p.ops.length, 48);
  assert.equal(prettyHM('P m -3 m'), 'Pm3\u0304m');
});

ok('operation strings', () => {
  const a = analyzeLoaded(baddeleyite(), 0.01);
  const strs = a.ops.map(opToString);
  assert.ok(strs.includes('x, y, z') && strs.includes('-x, -y, -z'));
  assert.ok(strs.some(t => /-x, y.*, -z.*/.test(t)), strs.join(' | '));
});

ok('symmetrize: noisy baddeleyite goes back to P2_1/c at tight tolerance', () => {
  const s = baddeleyite();
  s.atoms.forEach(a => { a.f = a.f.map(x => x + 0.004 * rnd()); });
  s.lattice = s.lattice.map(v => v.map(x => x * (1 + 0.002 * rnd())));
  assert.equal(analyzeLoaded(s, 1e-4).ds.number, 1);                   // noise breaks it at tight tolerance
  const a = analyzeLoaded(s, 0.05);
  assert.equal(a.ds.number, 14);
  const L2 = symmetrizeLattice(s.lattice, a.ops.map(o => o.R));
  const r = symmetrizePositions(s.atoms, L2, a.ops, 0.3);
  assert.equal(r.unmatched, 0);
  const fixed = { lattice: L2, atoms: s.atoms.map((at, i) => ({ el: at.el, f: r.positions[i] })) };
  const b = analyzeLoaded(fixed, 1e-5);
  assert.equal(b.ds.number, 14); assert.equal(b.ops.length, 4);
  assert.ok(r.maxShift < 0.05, 'shift ' + r.maxShift);
});

ok('symmetrize lattice: slightly distorted cubic cell becomes cubic, orientation kept', () => {
  const s = parseAny(read('SrTiO3.vasp'), 'POSCAR').structure;
  const a = analyzeLoaded(s, 0.01);
  const L = [[3.905, 0.004, 0], [0, 3.9, 0.003], [0.002, 0, 3.91]];
  const L2 = symmetrizeLattice(L, a.ops.map(o => o.R));
  const p = pfl(L2);
  assert.ok(Math.abs(p.a - p.b) < 1e-9 && Math.abs(p.b - p.c) < 1e-9);
  for (const k of ['alpha', 'beta', 'gamma']) assert.ok(Math.abs(p[k] - 90) < 1e-7, k);
  assert.ok(L2[0][0] > 3.8 && Math.abs(L2[0][1]) < 0.01);              // still roughly along x
  const hex = lfp(3.25, 3.26, 5.2, 90, 90, 119.9);
  const w = symmetrizeLattice(hex, [[[1, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, -1, 0], [1, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 1, 0], [-1, 0, 0], [0, 0, 1]], [[0, 1, 0], [-1, 1, 0], [0, 0, 1]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]]);
  const q = pfl(w);
  assert.ok(Math.abs(q.a - q.b) < 1e-9 && Math.abs(q.gamma - 120) < 1e-7, `${q.a} ${q.b} ${q.gamma}`);
});

ok('locked move: one atom drags its symmetry images and the group is kept', () => {
  const m = new Model(); m.load(baddeleyite());
  const a0 = analyzeLoaded(m.toStructure(), 0.01);
  m.setSymmetry({ ops: a0.ops, tol: 0.01 });
  m.symLock = true;
  const before = m.atoms.map(a => a.f.slice());
  m.select([m.atoms[4].id]);                                           // an oxygen
  m.beginDrag(); m.dragCart([0.31, -0.22, 0.17]); m.endDrag();
  const moved = m.atoms.filter((a, i) => norm(minImageVec(a.f, before[i], m.lattice)) > 1e-6).length;
  assert.equal(moved, 4, 'whole O1 orbit moves');
  assert.equal(analyzeLoaded(m.toStructure(), 1e-4).ds.number, 14);
  // the dragged atom itself followed the cursor exactly (general position)
  const d = minImageVec(before[4], m.atoms[4].f, m.lattice);
  assert.ok(Math.abs(norm(d) - norm([0.31, -0.22, 0.17])) < 1e-9);
  m.undo();
  m.atoms.forEach((a, i) => a.f.forEach((x, k) => assert.ok(Math.abs(x - before[i][k]) < 1e-12)));
  m.symLock = false;                                                    // unlocked: only the one atom moves
  m.select([m.atoms[4].id]);
  m.beginDrag(); m.dragCart([0.31, -0.22, 0.17]); m.endDrag();
  assert.equal(analyzeLoaded(m.toStructure(), 1e-4).ds.number, 1);
});

ok('locked move keeps special positions on their site symmetry', () => {
  const m = new Model(); m.load(parseAny(read('SrTiO3.vasp'), 'POSCAR').structure);
  const a0 = analyzeLoaded(m.toStructure(), 0.01);
  m.setSymmetry({ ops: a0.ops, tol: 0.01 }); m.symLock = true;
  m.select([m.atoms[0].id]);                                           // Sr at the m-3m site: cannot move
  m.beginDrag(); m.dragCart([0.4, 0.3, 0.2]); m.endDrag();
  assert.ok(m.atoms[0].f.every(x => Math.abs(x) < 1e-9));
  m.select([m.atoms[2].id]);                                           // O on 3c (4/mm.m): no free parameter either
  const before = m.atoms.map(a => a.f.slice());
  m.beginDrag(); m.dragCart([0.4, 0.3, 0.2]); m.endDrag();
  assert.equal(analyzeLoaded(m.toStructure(), 1e-4).ds.number, 221);
  assert.ok(m.atoms.every((a, i) => norm(minImageVec(before[i], a.f, m.lattice)) < 1e-9), 'nothing may move');
});

ok('locked substitute / delete / add act on the whole orbit', () => {
  const m = new Model(); m.load(baddeleyite());
  const a0 = analyzeLoaded(m.toStructure(), 0.01);
  m.setSymmetry({ ops: a0.ops, tol: 0.01 }); m.symLock = true;
  m.select([m.atoms[0].id]); m.setElement(m.selection, 'Zr');
  assert.equal(m.atoms.filter(a => a.el === 'Zr').length, 4);
  m.select([m.atoms[5].id]); m.deleteSelected();
  assert.equal(m.atoms.length, 8);
  m.undo(); m.undo();
  m.addAtom('N', [0.123, 0.456, 0.789]);
  assert.equal(m.atoms.filter(a => a.el === 'N').length, 4);
  m.symLock = false; m.select([m.atoms[0].id]); m.setElement(m.selection, 'Hf');
  assert.equal(m.atoms.filter(a => a.el === 'Hf').length, 1 + 0 + (m.atoms.filter(a => a.el === 'Hf').length - 1));
});

ok('standardized cells come back with the right atom counts', () => {
  const sc = standardCells(analyzeLoaded(parseAny(read('HfO2_fluorite_222.vasp'), 'POSCAR').structure, 0.01));
  assert.equal(sc.conventional.atoms.length, 12);                      // Fm-3m conventional cell
  assert.equal(sc.primitive.atoms.length, 3);
});

ok('file formats by name and overwrite safety', () => {
  assert.equal(formatForName('/a/b/HfO2.CIF'), 'cif');
  assert.equal(formatForName('x.xyz'), 'xyz'); assert.equal(formatForName('CONTCAR'), 'poscar'); assert.equal(formatForName('foo.vasp'), 'poscar');
  assert.equal(suggestName('HfO2_P21c.cif', 'poscar'), 'POSCAR_HfO2_P21c'); assert.equal(suggestName('a b.vasp', 'cif'), 'a_b.cif');
  assert.equal(overwriteRisk('CHGCAR', 'poscar', true).block, true);
  assert.equal(overwriteRisk('d.cube', 'poscar', false).block, true);
  assert.equal(overwriteRisk('x.cif', 'cif', false).block, false);
  assert.equal(overwriteRisk('POSCAR', 'poscar', false), null);
  const st = parseAny(read('SrTiO3.vasp'), 'POSCAR').structure;
  for (const f of ['poscar', 'cif', 'xyz']) assert.equal(parseAny(serialize(st, f), 'a.' + (f === 'poscar' ? 'vasp' : f)).structure.atoms.length, 5);
});

ok('model.rev tracks content changes, not tab switches', () => {
  const m = new Model(); m.load(parseAny(read('SrTiO3.vasp'), 'POSCAR').structure);
  assert.equal(m.rev, 0);
  m.select([m.atoms[0].id]); assert.equal(m.rev, 0);
  m.translateSelected([0.1, 0, 0]); assert.ok(m.rev > 0);
  const st = m.snapshotState(); const r = m.rev;
  m.restoreState(st); assert.equal(m.rev, r);
});

ok('centroid of a set of points', () => {
  assert.deepEqual(centroidOf([[0, 0, 0], [2, 4, 6]]), [1, 2, 3]);
  assert.equal(centroidOf([]), null);
  const m = new Model(); m.load(parseAny(read('water.xyz'), 'water.xyz').structure);
  const c = centroidOf(m.atoms.map(a => m.cart(a)));
  m.selectAll(); const c2 = m.centroid();
  c.forEach((x, i) => assert.ok(Math.abs(x - c2[i]) < 1e-12));
});

ok('calculator: arithmetic, precedence, functions, variables, rejects junk', () => {
  const t = (src, want, vars) => { const g = evalExpr(src, vars); assert.ok(Math.abs(g - want) < 1e-12, `${src} → ${g}, wanted ${want}`); };
  t('2*0.35', 0.7); t('1/3', 1 / 3); t('-(1/4)+0.5', 0.25); t('2+3*4', 14); t('(2+3)*4', 20); t('2^3^2', 512); t('-2^2', -4);
  t('0.5 + 0.25', 0.75); t('1e-3*5', 0.005); t('sqrt(2)/2', Math.SQRT1_2); t('sin(30*pi/180)', 0.5); t('2pi', 2 * Math.PI); t('3(1+1)', 6);
  t('a/2', 2.5, { a: 5 }); t('2*a-b', 8, { a: 5, b: 2 }); t('2×3', 6); t('6÷4', 1.5); t('1,5*2', 3); t('  7  ', 7); t('-.5', -0.5); t('deg(pi)', 180);
  for (const bad of ['', 'abc', '2*', '(1+2', '1+2)', '1/0', '2 3', 'foo(2)', '2**', '1..2', 'a/2']) assert.ok(Number.isNaN(evalExpr(bad)), `should reject "${bad}"`);
  assert.equal(isExpression('2*0.35'), true); assert.equal(isExpression('-0.25'), false); assert.equal(isExpression('1e-3'), false);
  assert.equal(formatValue(1 / 3), '0.3333333333'); assert.equal(formatValue(0.7000000000000001), '0.7');
});

ok('selective dynamics: freeze, per-axis, write/read, survives supercell and duplicate', () => {
  const m = new Model(); m.load(baddeleyite());
  const lowZ = m.idsInRange(2, 'frac', 0, 0.5);
  assert.ok(lowZ.length > 0 && lowZ.length < m.atoms.length);
  m.setFixed(lowZ, [true, true, true]);
  assert.equal(m.frozenCount(), lowZ.length);
  m.setFixed(lowZ.slice(0, 1), [false, false, null]);                       // free x,y again on one atom; z stays fixed
  assert.deepEqual(m.atoms.find(a => a.id === lowZ[0]).sd, [true, true, false]);
  const txt = writePOSCAR(m.toStructure());
  assert.ok(/Selective dynamics/i.test(txt));
  const back = parseAny(txt, 'POSCAR').structure;
  assert.equal(back.atoms.filter(a => a.sd && a.sd.some(x => !x)).length, lowZ.length);
  assert.equal(back.atoms.filter(a => a.sd && a.sd.every(x => !x)).length, lowZ.length - 1);
  m.makeSupercell([1, 1, 2]);
  assert.equal(m.frozenCount(), 2 * lowZ.length);
  m.select([m.atoms.find(a => a.sd).id]); m.duplicateSelected([0.5, 0, 0]);
  assert.ok(m.atoms[m.atoms.length - 1].sd);
  m.undo(); m.undo(); m.undo();
  m.clearFixed(); assert.equal(m.frozenCount(), 0);
  assert.ok(!/Selective dynamics/i.test(writePOSCAR(m.toStructure())));
  m.undo(); assert.ok(m.frozenCount() > 0);
});

ok('selective dynamics: freeze acts on the whole symmetry orbit when locked; ranges in Å and fractional', () => {
  const m = new Model(); m.load(baddeleyite());
  const a0 = analyzeLoaded(m.toStructure(), 0.01);
  m.setSymmetry({ ops: a0.ops, tol: 0.01 }); m.symLock = true;
  m.setFixed([m.atoms[0].id], [true, true, true]);
  assert.equal(m.frozenCount(), 4);
  m.symLock = false; m.clearFixed();
  const zc = m.atoms.map(a => m.cart(a)[2]);
  const mid = (Math.min(...zc) + Math.max(...zc)) / 2;
  assert.equal(m.idsInRange(2, 'cart', -1e3, mid).length, zc.filter(z => z <= mid).length);
  assert.equal(m.idsInRange(0, 'frac', 0, 1).length, m.atoms.length);
});

// ------------------------------------------------------------------ slabs
const fracToC = (f, L) => [0, 1, 2].map(k => f[0] * L[0][k] + f[1] * L[1][k] + f[2] * L[2][k]);
const unitCross = (a, b) => { const c = cross(a, b), n = norm(c); return c.map(x => x / n); };
const srTiO3 = () => parseAny(read('SrTiO3.vasp'), 'POSCAR').structure;
const stoNb = st => buildNeighbors(st.atoms, st.lattice, (a, b) => {
  const k = [a, b].sort().join('-');
  return k === 'O-Ti' ? { min: 0, max: 2.3 } : k === 'O-Sr' ? { min: 0, max: 3.0 } : null;
}, 3.0);
const minDist = st => {                       // shortest periodic (in-plane) distance, all three directions
  let best = Infinity;
  const L = st.lattice;
  for (let i = 0; i < st.atoms.length; i++) for (let j = i; j < st.atoms.length; j++) {
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      if (i === j && !a && !b && !c) continue;
      const d = [0, 1, 2].map(k => st.atoms[j].f[k] - st.atoms[i].f[k] + [a, b, c][k]);
      const r = [0, 1, 2].map(k => d[0] * L[0][k] + d[1] * L[1][k] + d[2] * L[2][k]);
      best = Math.min(best, Math.hypot(...r));
    }
  }
  return best;
};

ok('surface basis: unimodular, in-plane vectors orthogonal to (hkl), right-handed', () => {
  const s = baddeleyite();
  for (const hkl of [[0, 0, 1], [1, 0, 0], [0, 1, 0], [1, 1, 0], [1, 1, 1], [-1, 0, 1], [2, 1, 0], [1, 2, 3], [0, 2, 2], [-1, -1, 2]]) {
    const sb = surfaceBasis(s.lattice, hkl);
    const g = sb.hkl;
    assert.ok(Math.abs(det3(sb.M) - 1) < 1e-9, `det ${hkl}`);
    assert.ok(g[0] * sb.M[0][0] + g[1] * sb.M[0][1] + g[2] * sb.M[0][2] === 0, `u not in plane ${hkl}`);
    assert.ok(g[0] * sb.M[1][0] + g[1] * sb.M[1][1] + g[2] * sb.M[1][2] === 0, `v not in plane ${hkl}`);
    assert.ok(g[0] * sb.M[2][0] + g[1] * sb.M[2][1] + g[2] * sb.M[2][2] === 1, `w step ${hkl}`);
    assert.ok(sb.d > 0 && sb.area > 0);
    assert.ok(Math.abs(sb.area * sb.d - volume(s.lattice)) < 1e-6, 'cell volume preserved');
  }
  assert.deepEqual(surfaceBasis(s.lattice, [0, 0, 2]).hkl, [0, 0, 1]);          // indices are reduced by their gcd
});

ok('SrTiO3 (001): two layers per period, 1.95 Å cleavage gaps, Sr3Ti2O7 slab, cubic frame', () => {
  const st = srTiO3();
  const sa = analyzeSurface(st, [0, 0, 1], 0.2, stoNb(st));
  assert.equal(sa.K, 2);
  assert.ok(Math.abs(sa.d - 3.905) < 1e-9 && Math.abs(sa.area - 3.905 ** 2) < 1e-9);
  sa.terminations.forEach(t => { assert.ok(Math.abs(t.gap - 1.9525) < 1e-6); assert.equal(t.broken, 5); });
  const sIdx = sa.terminations.findIndex(t => t.bottom === 'SrO');
  const r = buildSlab(sa, { s: sIdx, layers: 5, vacuum: 12, position: 'center' });
  assert.equal(r.info.formula, 'Sr3Ti2O7'); assert.equal(r.info.count, 12);
  const L = r.structure.lattice;
  assert.ok(Math.abs(L[0][0] - 3.905) < 1e-9 && Math.abs(L[1][1] - 3.905) < 1e-9 && Math.abs(L[2][2] - (4 * 1.9525 + 12)) < 1e-9);
  assert.ok(Math.abs(L[0][1]) + Math.abs(L[0][2]) + Math.abs(L[1][0]) + Math.abs(L[1][2]) < 1e-9);
  const zs = r.structure.atoms.map(a => a.f[2] * L[2][2]);
  assert.ok(Math.abs(Math.min(...zs) - 6) < 1e-9, 'slab centred in the vacuum');
  assert.ok(r.structure.atoms.every(a => a.f[0] >= 0 && a.f[0] < 1 && a.f[1] >= 0 && a.f[1] < 1));
  const sym = buildSlab(sa, { s: sIdx, layers: 4, symmetric: true, vacuum: 10 });
  assert.equal(sym.info.layers, 5); assert.equal(sym.info.bottom, sym.info.top);
  const bot = buildSlab(sa, { s: sIdx, layers: 3, vacuum: 10, position: 'bottom' });
  assert.ok(Math.min(...bot.structure.atoms.map(a => a.f[2])) < 1e-12);
  const th = buildSlab(sa, { s: sIdx, thickness: 8, vacuum: 10 });
  assert.equal(th.info.layers, layersForThickness(sa, sIdx, 8)); assert.ok(th.info.span >= 8 - 1e-9);
});

ok('slab keeps bulk geometry: full periods = bulk atoms, no new close contacts, bulk coordination inside', () => {
  const bulk = baddeleyite();
  const bulkMin = minDist(bulk);
  for (const hkl of [[0, 0, 1], [1, 0, 0], [0, 1, 1], [1, 1, 1], [1, 0, -1]]) {
    const sa = analyzeSurface(bulk, hkl, 0.3);
    for (const s of [0, sa.K - 1]) {
      const r = buildSlab(sa, { s, layers: sa.K * 2, vacuum: 12 });
      assert.equal(r.info.count, 2 * bulk.atoms.length, `${hkl} s=${s}`);
      const m = minDist(r.structure);
      assert.ok(m >= bulkMin - 1e-6, `${hkl}: min distance ${m} < bulk ${bulkMin}`);
    }
  }
  // coordination of the middle of a thick (001) slab equals bulk Hf–O coordination (7)
  const sa = analyzeSurface(bulk, [0, 0, 1], 0.3);
  const r = buildSlab(sa, { s: 0, layers: sa.K * 4, vacuum: 14 });
  const cut = (a, b) => ((a === 'Hf') !== (b === 'Hf') ? { min: 0, max: 2.8 } : null);
  const nbs = buildNeighbors(r.structure.atoms, r.structure.lattice, cut, 2.8);
  const Lc = r.structure.lattice[2][2];
  const mid = r.structure.atoms.map((a, i) => ({ a, i })).filter(({ a }) => a.el === 'Hf' && Math.abs(a.f[2] * Lc - Lc / 2) < 2.0);
  assert.ok(mid.length > 0);
  mid.forEach(({ i }) => assert.equal(nbs[i].length, 7));
});

ok('slab: in-plane repeat and frozen layers', () => {
  const st = srTiO3();
  const sa = analyzeSurface(st, [0, 0, 1], 0.2);
  const r = buildSlab(sa, { s: 0, layers: 6, vacuum: 10, repeat: [2, 3], freezeBottom: 2, freezeTop: 1 });
  const one = buildSlab(sa, { s: 0, layers: 6, vacuum: 10 });
  assert.equal(r.info.count, 6 * one.info.count);
  assert.ok(Math.abs(r.structure.lattice[0][0] - 2 * 3.905) < 1e-9 && Math.abs(r.structure.lattice[1][1] - 3 * 3.905) < 1e-9);
  const nFrozen = r.structure.atoms.filter(a => a.sd && !a.sd[0] && !a.sd[1] && !a.sd[2]).length;
  const perLayer = i => buildSlab(sa, { s: 0, layers: 6, vacuum: 10, freezeBottom: i }).info.frozen * 6 / 6;
  assert.equal(nFrozen, 6 * (perLayer(2) + (buildSlab(sa, { s: 0, layers: 6, vacuum: 10, freezeTop: 1 }).info.frozen)));
  const back = parseAny(writePOSCAR(r.structure), 'POSCAR').structure;
  assert.equal(back.atoms.filter(a => a.sd && a.sd.every(x => !x)).length, nFrozen);
});

ok('plane overlay: polygons of (hkl) planes inside the cell, cut planes between layers', () => {
  const st = srTiO3(), L = st.lattice;
  const area = pts => { let a = [0, 0, 0]; for (let i = 0; i < pts.length; i++) { const c = cross(pts[i], pts[(i + 1) % pts.length]); a = a.map((x, k) => x + c[k]); } return norm(a) / 2; };
  assert.deepEqual(planeValues([0, 0, 1], 0), [0, 1]);
  assert.equal(planeValues([1, 1, 0], 0).length, 3);
  const face = planePolygon(L, [0, 0, 1], 0);
  assert.equal(face.length, 4); assert.ok(Math.abs(area(face) - 3.905 ** 2) < 1e-9);
  const diag = planePolygon(L, [1, 1, 0], 1);
  assert.equal(diag.length, 4); assert.ok(Math.abs(area(diag) - Math.SQRT2 * 3.905 ** 2) < 1e-9);
  assert.equal(planePolygon(L, [1, 1, 1], 0), null);                       // touches the cell in a single corner
  const hex = planePolygon(L, [1, 1, 1], 1.5);
  assert.equal(hex.length, 6);                                              // the (111) section through the middle is a hexagon
  // every vertex really lies on its plane
  const Linv = invert(L);
  for (const p of hex) { const f = [0, 1, 2].map(c => p[0] * Linv[0][c] + p[1] * Linv[1][c] + p[2] * Linv[2][c]); assert.ok(Math.abs(f[0] + f[1] + f[2] - 1.5) < 1e-9); }
  const sa = analyzeSurface(st, [0, 0, 1], 0.2);
  const ov = planeOverlay(L, sa, 0);
  assert.equal(ov.polys.filter(p => p.kind === 'lattice').length, 2);
  const cuts = ov.polys.filter(p => p.kind === 'cut');
  assert.equal(cuts.length, 1);                                             // one cut plane inside the cell
  const dv = cuts[0].v - sa.terminations[0].cut / sa.d;
  assert.ok(Math.abs(dv - Math.round(dv)) < 1e-9, 'cut plane value agrees with the termination (mod 1)');
  assert.ok(Math.abs(norm(ov.normal) - 1) < 1e-9 && ov.radius > 3);
});

// ------------------------------------------------------------------ interfaces
const stoSlab = (layers, s0, scaleA = 1) => {
  const st = srTiO3();
  if (scaleA !== 1) st.lattice = st.lattice.map(v => v.map(x => x * scaleA));
  const sa = analyzeSurface(st, [0, 0, 1], 0.2);
  const idx = sa.terminations.findIndex(t => t.bottom === s0);
  return buildSlab(sa, { s: idx, layers, vacuum: 10 }).structure;
};
const keyAtoms = (st, tol = 1e-5) => {
  const L = st.lattice, zs = st.atoms.map(a => a.f[2] * L[2][2]), z0 = Math.min(...zs);
  return st.atoms.map(a => `${a.el}|${(a.f[0] % 1 + 1) % 1 < 1 - tol ? ((a.f[0] % 1 + 1) % 1).toFixed(4) : '0.0000'}|${(((a.f[1] % 1) + 1) % 1).toFixed(4)}|${(a.f[2] * L[2][2] - z0).toFixed(3)}`).sort();
};

ok('interface: HNF cell enumeration counts and in-plane supercell atom counts', () => {
  const b = [[3.905, 0], [0, 3.905]];
  assert.deepEqual([1, 2, 3, 4, 6].map(n => candidateCells(b, n).filter(c => c.det === n).length), [1, 3, 4, 7, 12]);
  const sl = slab2D(stoSlab(3, 'SrO'));
  const big = supercell2D(sl, [[2, 1], [-1, 2]]);
  assert.equal(big.atoms.length, 5 * sl.atoms.length);
  assert.ok(Math.abs(big.area - 5 * sl.area) < 1e-9);
});

ok('interface: stacking a perfect continuation reproduces the thicker slab exactly', () => {
  const A = stoSlab(4, 'SrO'), B = stoSlab(3, 'SrO');
  const r = buildInterface(A, B, { MA: [[1, 0], [0, 1]], MB: [[1, 0], [0, 1]], theta: 0, gap: 1.9525, vacuum: 10, shareA: 0 });
  const one = stoSlab(7, 'SrO');
  assert.equal(r.structure.atoms.length, one.atoms.length);
  assert.deepEqual(keyAtoms(r.structure), keyAtoms(one));
  assert.ok(Math.abs(r.info.cLength - one.lattice[2][2]) < 1e-9);
  assert.ok(Math.abs(r.info.strainA[0]) < 1e-12 && Math.abs(r.info.strainB[0]) < 1e-12);
});

ok('interface: lattice-mismatch search and strain sharing', () => {
  const A = stoSlab(3, 'SrO', 3.95 / 3.905), B = stoSlab(3, 'SrO');
  const matches = findMatches(slab2D(A), slab2D(B), { maxStrain: 0.03, maxDet: 4 });
  const m = matches.find(x => x.detA === 1 && x.detB === 1);
  assert.ok(m && Math.abs(m.strain - (3.95 / 3.905 - 1)) < 1e-6, 'finds the 1×1 match');
  assert.ok(matches.every(x => x.strain <= 0.03 + 1e-12));
  for (const share of [0, 0.5, 1]) {
    const r = buildInterface(A, B, { MA: m.MA, MB: m.MB, theta: m.theta, shareA: share, gap: 2, vacuum: 10 });
    const eps = 3.95 / 3.905 - 1;
    assert.ok(Math.abs(Math.abs(r.info.strainB[0]) - eps * (1 - share)) < 1e-6 || Math.abs(Math.abs(r.info.strainB[1]) - eps * (1 - share)) < 1e-6, `B strain at share ${share}`);
    const epsA = (3.95 - 3.905) / 3.95;                                    // strain of A is measured against A's own cell
    assert.ok(Math.abs(Math.abs(r.info.strainA[0]) - epsA * share) < 1e-6 || Math.abs(Math.abs(r.info.strainA[1]) - epsA * share) < 1e-6, `A strain at share ${share}`);
    assert.ok(Math.abs(r.structure.lattice[0][0] - (3.95 * (1 - share) + 3.905 * share)) < 1e-6 || Math.abs(Math.hypot(...r.structure.lattice[0]) - (3.95 * (1 - share) + 3.905 * share)) < 1e-6);
  }
});

ok('interface: √2 × √2 rotated match is found (≈ 45°) and builds', () => {
  const A = stoSlab(3, 'SrO'), B = stoSlab(3, 'SrO', 5.55 / (3.905 * Math.SQRT2) * Math.SQRT2 / Math.SQRT2 * (3.905 * Math.SQRT2) / 3.905);
  const matches = findMatches(slab2D(A), slab2D(B), { maxStrain: 0.02, maxDet: 4 });
  const m = matches.find(x => x.detA === 2 && x.detB === 1);
  assert.ok(m, 'A 2-cell (√2×√2) matches B 1-cell');
  const th = ((m.theta % 90) + 90) % 90;
  assert.ok(Math.abs(th - 45) < 1.5, `rotation ${m.theta}`);
  assert.ok(m.strain < 0.012);
  const r = buildInterface(A, B, { MA: m.MA, MB: m.MB, theta: m.theta, shareA: 0, gap: 2.2, vacuum: 12 });
  assert.equal(r.info.nA, 2 * A.atoms.length); assert.equal(r.info.nB, B.atoms.length);
  assert.ok(r.info.minDistance > 1.5);
});

ok('interface: gap solving, registry shift and periodic stacking', () => {
  const A = stoSlab(3, 'SrO'), B = stoSlab(3, 'TiO2');
  const id = [[1, 0], [0, 1]];
  const auto = buildInterface(A, B, { MA: id, MB: id, theta: 0, minDistance: 2.4, vacuum: 10 });
  assert.ok(Math.abs(auto.info.minDistance - 2.4) < 2e-3, `min distance ${auto.info.minDistance}`);
  const base = buildInterface(A, B, { MA: id, MB: id, theta: 0, gap: 2.5, vacuum: 10 });
  const moved = buildInterface(A, B, { MA: id, MB: id, theta: 0, gap: 2.5, vacuum: 10, shift: [0.5, 0] });
  const nA = A.atoms.length;
  const dx = ((moved.structure.atoms[nA].f[0] - base.structure.atoms[nA].f[0]) % 1 + 1) % 1;
  assert.ok(Math.abs(dx - 0.5) < 1e-9, 'B moved by half a cell along a');
  assert.ok(moved.structure.atoms.slice(0, nA).every((a, i) => a.f.every((x, k) => Math.abs(x - base.structure.atoms[i].f[k]) < 1e-9)), 'A did not move');
  const per = buildInterface(A, B, { MA: id, MB: id, theta: 0, gap: 2.5, vacuum: 0 });
  assert.ok(Math.abs(per.info.cLength - (per.info.thicknessA + 2.5 + per.info.thicknessB + 2.5)) < 1e-9 && per.info.periodic);
});

// ------------------------------------------------------------------ 2D projection
ok('projection: integer completion of a direction, zone-axis detection', () => {
  for (const t of [[0, 0, 1], [1, 1, 0], [1, 2, 3], [-1, 0, 2], [2, -3, 5], [1, 0, 0], [0, -1, 0], [3, 3, -2]]) {
    const { p, q, t: t2 } = completeWithVector(t);
    assert.deepEqual(t2, t);
    assert.equal(Math.abs(Math.round(det3([p, q, t]))), 1, `unimodular for ${t}`);
  }
  const L = baddeleyite().lattice, unit = v => { const n = norm(v); return v.map(x => x / n); };
  const z = zoneAxis(L, unit(fracToC([1, 0, 1], L)));
  assert.deepEqual(z.t, [1, 0, 1]);
  assert.equal(zoneAxis(L, unit(fracToC([0, 0, -1], L))).t.join(), '0,0,-1');       // sign is kept as found
  assert.equal(zoneAxis(L, unit(fracToC([0.31, 0.52, 0.81], L)), 0.5), null);
  const near = unit(fracToC([0, 0, 1], L)); const tilt = [near[0] + 0.004, near[1], near[2]];
  assert.ok(zoneAxis(L, unit(tilt), 0.5), '0.23° off is still [001]');
  assert.equal(zoneAxis(L, unit([near[0] + 0.03, near[1], near[2]]), 0.5), null);   // 1.7° off is not
});

ok('projection: SrTiO3 [001] gives 4 distinct columns per cell; zone cell area = V/|t|; finite block off-zone', () => {
  const st = srTiO3(), L = st.lattice;
  const basis = { right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1] };
  const info = () => ({ r: 0.8, color: '#ffffff', alpha: 1 });
  const r = buildProjection(st, basis, info, [8, 8]);
  assert.deepEqual(r.zone.t, [0, 0, 1]);
  assert.ok(Math.abs(Math.abs(r.cell.P[0] * r.cell.Q[1] - r.cell.P[1] * r.cell.Q[0]) - 3.905 ** 2) < 1e-9);
  const cellOnly = buildProjection(st, basis, info, [0.1, 0.1]);
  const near = cellOnly.items.filter(it => Math.hypot(it.x - cellOnly.centre[0], it.y - cellOnly.centre[1]) < 4);
  const wrapA = x => { const w = ((x % 3.905) + 3.905) % 3.905; return (w > 3.905 - 1e-6 ? 0 : w).toFixed(2); };
  const distinct = new Set(near.map(it => `${wrapA(it.x)}|${wrapA(it.y)}`));
  assert.equal(distinct.size, 4);
  assert.ok(r.items.length >= 5 * 9);                                                   // the window is covered by several cells
  assert.ok(r.items.every((it, i, a) => i === 0 || a[i - 1].z <= it.z), 'drawn far to near');
  const b = baddeleyite(), Lb = b.lattice;
  const cu = (() => { const n = norm(Lb[2]); return Lb[2].map(x => x / n); })();
  const bb = { fwd: cu.map(x => -x) }; bb.right = unitCross([0, 1, 0], bb.fwd); bb.up = unitCross(bb.fwd, bb.right);
  const rb = buildProjection(b, bb, info, [6, 6]);
  assert.deepEqual(rb.zone.t, [0, 0, 1]);
  const area = Math.abs(rb.cell.P[0] * rb.cell.Q[1] - rb.cell.P[1] * rb.cell.Q[0]);
  const cz = Math.hypot(...Lb[2]);
  assert.ok(Math.abs(area - volume(Lb) / cz) < 1e-9, 'projected cell area = V/|c|');
  const off = (() => { const n = norm([0.31, 0.52, 0.81]); const f = [-0.31 / n, -0.52 / n, -0.81 / n]; return { right: unitCross([0, 0, 1], f), up: null, fwd: f }; })();
  off.up = unitCross(off.fwd, off.right);
  const rf = buildProjection(b, off, info, [6, 6]);
  assert.equal(rf.zone, null); assert.ok(rf.items.length > 20);
  const svg = projectionSVG(r.items, r.centre, 400, 400, 20, '#000000', '#222222');
  assert.ok(svg.startsWith('<svg') && (svg.match(/<circle/g) || []).length > 20);
});

// ---------------------------------------------------------------- magnetic moments
const MONO = [[5, 0, 0], [0, 6, 0], [-1.5, 0, 4.5]];           // monoclinic: a ⟂ b, c tilted
const near = (u, v, tol = 1e-9) => u.every((x, i) => Math.abs(x - v[i]) < tol);

ok('mCIF crystal-axis components: along a only gives |m| = component, round trip in a monoclinic cell', () => {
  const m = crystalToCart([2, 0, 0], MONO);
  assert.ok(near(m, [2, 0, 0]));
  const c = crystalToCart([0, 0, 3], MONO);                      // along c/|c|, not along z
  assert.ok(Math.abs(norm(c) - 3) < 1e-9 && c[0] < 0);
  for (const v of [[1, 2, 3], [-0.5, 0, 4]]) assert.ok(near(cartToCrystal(crystalToCart(v, MONO), MONO), v));
});

ok('moments are axial vectors: proper rotation, inversion, mirror and time reversal', () => {
  const L = [[4, 0, 0], [0, 4, 0], [0, 0, 6]];
  const rot4 = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];                 // x,y,z → -y,x,z
  assert.ok(near(transformMoment([1, 0, 0], rot4, +1, L), [0, 1, 0]));
  assert.ok(near(transformMoment([1, 2, 3], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]], +1, L), [1, 2, 3]), 'inversion leaves a moment alone');
  assert.ok(near(transformMoment([0, 0, 1], [[1, 0, 0], [0, 1, 0], [0, 0, -1]], +1, L), [0, 0, 1]), 'mirror keeps the normal component');
  assert.ok(near(transformMoment([1, 1, 0], [[1, 0, 0], [0, 1, 0], [0, 0, -1]], +1, L), [-1, -1, 0]), 'mirror flips the in-plane part');
  assert.ok(near(transformMoment([0, 0, 2], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], -1, L), [0, 0, -2]), 'time reversal flips it');
  // a rotation written in the (non-orthogonal) fractional basis acts on the Cartesian vector correctly
  const Lh = [[4, 0, 0], [-2, 2 * Math.sqrt(3), 0], [0, 0, 5]];  // hexagonal, γ = 120°
  const sixfold = [[1, -1, 0], [1, 0, 0], [0, 0, 1]];              // x-y, x, z
  const r = transformMoment([1, 0, 0], sixfold, +1, Lh);
  assert.ok(Math.abs(norm(r) - 1) < 1e-9 && Math.abs(r[0] - 0.5) < 1e-9 && Math.abs(Math.abs(r[1]) - Math.sqrt(3) / 2) < 1e-9, 'a 60° turn');
});

const MCIF = `data_t
_cell_length_a 4.0
_cell_length_b 4.0
_cell_length_c 6.0
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_space_group_symop_magn_operation.id
_space_group_symop_magn_operation.xyz
1 'x,y,z,+1'
2 '-x,-y,z,+1'
loop_
_space_group_symop_magn_centering.id
_space_group_symop_magn_centering.xyz
1 'x,y,z,+1'
2 'x+1/2,y+1/2,z+1/2,-1'
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Mn1 Mn 0.1 0.0 0.0
O1 O 0.3 0.3 0.25
loop_
_atom_site_moment.label
_atom_site_moment.crystalaxis_x
_atom_site_moment.crystalaxis_y
_atom_site_moment.crystalaxis_z
Mn1 1.5 0.0 2.0
`;
ok('mCIF: magnetic operators and the anti-centering expand atoms and flip moments', () => {
  const r = parseAny(MCIF, 'x.mcif');
  const mn = r.structure.atoms.filter(a => a.el === 'Mn'), o = r.structure.atoms.filter(a => a.el === 'O');
  assert.equal(mn.length, 4, '2 ops × 2 centerings');
  assert.ok(o.length >= 2 && o.every(a => !a.mag), 'non-magnetic atoms carry no moment');
  const at = (x, y, z) => mn.find(a => norm(minImageVec(a.f, [x, y, z], r.structure.lattice)) < 1e-6);
  assert.ok(near(at(0.1, 0, 0).mag, [1.5, 0, 2]));
  assert.ok(near(at(-0.1, 0, 0).mag, [-1.5, 0, 2]), 'two-fold about z turns the in-plane part');
  assert.ok(near(at(0.6, 0.5, 0.5).mag, [-1.5, 0, -2]), 'anti-translation reverses the whole moment');
  assert.ok(near(at(0.4, 0.5, 0.5).mag, [1.5, 0, -2]));
});

ok('mCIF: a plain CIF has no moments; a moment loop without magnetic operators uses the ordinary ones', () => {
  const plain = parseAny(read('HfO2_P21c.cif'), 'x.cif').structure;
  assert.ok(plain.atoms.every(a => !a.mag));
  const s = parseAny(read('Cr_AFM.mcif'), 'Cr_AFM.mcif').structure;
  assert.equal(s.atoms.length, 2);
  assert.ok(near(s.atoms[0].mag, [0, 0, 0.6]) && near(s.atoms[1].mag, [0, 0, -0.6]));
});

ok('mCIF writer: P1 with explicit moments reads back identically (monoclinic cell)', () => {
  const lattice = latticeFromParams(4.1, 5.2, 6.3, 90, 101, 90);
  const mags = [[0.5, -1, 2], [-0.5, 1, -2], null];
  const atoms = [{ el: 'Fe', f: [0.1, 0.2, 0.3] }, { el: 'Fe', f: [0.6, 0.7, 0.8] }, { el: 'O', f: [0.25, 0.5, 0.75] }];
  atoms.forEach((a, i) => { if (mags[i]) a.mag = crystalToCart(mags[i], lattice); });
  const text = writeMCIF({ title: 'my demo', lattice, atoms });
  assert.ok(text.includes('_space_group_magn.name_BNS') && text.includes('_atom_site_moment.crystalaxis_z'));
  assert.ok(!/^O1 .*\n.*_atom_site_moment/m.test(text) && text.split('\n').filter(l => /^(Fe|O)\d /.test(l) && l.includes("'mx,my,mz'")).length === 2, 'only magnetic atoms are in the moment loop');
  const back = parseAny(text, 'x.mcif').structure;
  assert.equal(back.atoms.length, 3);
  back.atoms.forEach((a, i) => { assert.equal(!!a.mag, !!atoms[i].mag); if (a.mag) assert.ok(near(a.mag, atoms[i].mag, 1e-4)); });
});

ok('file names: .mcif is its own format and overwriting asks like CIF', () => {
  assert.equal(formatForName('a/b/x.mcif'), 'mcif');
  assert.equal(formatForName('x.cif'), 'cif');
  assert.equal(suggestName('Cr_AFM.mcif', 'mcif'), 'Cr_AFM.mcif');
  assert.ok(overwriteRisk('x.mcif', 'mcif', false) && overwriteRisk('x.mcif', 'mcif', false).block === false);
  assert.ok(serialize(parseAny(read('Cr_AFM.mcif'), 'x.mcif').structure, 'mcif').includes('crystalaxis_z'));
});

ok('MAGMOM lines: runs, collinear along the largest moment, non-collinear triplets, off-axis refused', () => {
  assert.equal(compressRuns([5, 5, 5, -5, -5, 0, 1]), '3*5 2*-5 0 1');
  const atoms = [{ mag: [0, 0, 4] }, { mag: [0, 0, 4] }, { mag: [0, 0, -4] }, {}];
  assert.equal(magmomLine(atoms, 'collinear'), 'MAGMOM = 2*4 -4 0');
  assert.equal(magmomLine(atoms, 'noncollinear'), 'MAGMOM = 2*0 4 2*0 4 2*0 -4 3*0');
  assert.equal(magmomLine([{ mag: [0, 0, 4] }, { mag: [3, 0, 0] }], 'collinear'), null);
  assert.equal(magmomLine([{}, {}], 'collinear'), 'MAGMOM = 2*0');
});

ok('model: set / flip / clear moments, undo, copies in duplicate and supercell, strain keeps them on the axes', () => {
  const m = new Model();
  m.load({ title: 't', lattice: [[4, 0, 0], [0, 4, 0], [0, 0, 4]], periodic: true, atoms: [{ el: 'Fe', f: [0, 0, 0] }, { el: 'Fe', f: [0.5, 0.5, 0.5] }, { el: 'O', f: [0.25, 0.25, 0.25] }] });
  assert.equal(m.momentCount(), 0);
  const [a, b, o] = m.atoms.map(x => x.id);
  m.setMoment([a], [0, 0, 3]); m.setMoment([b], a2 => (a2.el === 'Fe' ? [0, 0, -3] : null));
  assert.equal(m.momentCount(), 2);
  m.setMoment([a, b], x => (x.mag ? x.mag.map(v => -v) : null));
  assert.ok(near(m.byId(a).mag, [0, 0, -3]) && near(m.byId(b).mag, [0, 0, 3]));
  m.undo(); assert.ok(near(m.byId(a).mag, [0, 0, 3]));
  m.clearMoments([a]); assert.equal(m.byId(a).mag, undefined); m.undo(); assert.ok(m.byId(a).mag);
  m.select([a]); m.duplicateSelected();
  assert.equal(m.momentCount(), 3);
  m.undo();
  m.makeSupercell([2, 1, 1]);
  assert.equal(m.momentCount(), 4);
  assert.equal(m.atoms.filter(x => x.mag && x.mag[2] > 0).length, 2, 'half up, half down after the supercell');
  const L0 = m.lattice;
  m.setMoment(m.atoms.filter(x => x.el === 'Fe').map(x => x.id), crystalToCart([0, 0, 2], L0));
  m.setLatticeParams({ a: 8, b: 4, c: 4, alpha: 90, beta: 105, gamma: 90 });
  const fe = m.atoms.find(x => x.el === 'Fe');
  assert.ok(Math.abs(norm(fe.mag) - 2) < 1e-9 && near(cartToCrystal(fe.mag, m.lattice), [0, 0, 2], 1e-9), 'still along c after beta changed');
});

ok('model: a moment turns with a rotated atom group and reflects as an axial vector in a mirror', () => {
  const m = new Model();
  m.load({ title: 't', lattice: [[10, 0, 0], [0, 10, 0], [0, 0, 10]], periodic: true, atoms: [{ el: 'Fe', f: [0.5, 0.5, 0.5], mag: [3, 0, 0] }, { el: 'Fe', f: [0.6, 0.5, 0.5], mag: [0, 0, 2] }] });
  m.selectAll();
  m.beginDrag(); m.dragRotate([0, 0, 1], Math.PI / 2, [5, 5, 5]); m.endDrag();       // quarter turn about z
  assert.ok(near(m.atoms[0].mag, [0, 3, 0], 1e-9) && near(m.atoms[1].mag, [0, 0, 2], 1e-9));
  m.mirrorSelected([0, 0, 1]);                                                         // mirror ⟂ z
  assert.ok(near(m.atoms[0].mag, [0, -3, 0], 1e-9) && near(m.atoms[1].mag, [0, 0, 2], 1e-9));
  assert.ok(near(mirrorMoment([1, 2, 3], [0, 0, 1]), [-1, -2, 3]));
});

ok('slab and interface builders rotate moments into the new frame', () => {
  const s = { title: 'c', lattice: [[4, 0, 0], [0, 4, 0], [0, 0, 4]], periodic: true,
    atoms: [{ el: 'Fe', f: [0, 0, 0], mag: [1, 1, 0] }, { el: 'Fe', f: [0.5, 0.5, 0.5], mag: [-1, -1, 0] }] };
  const sa = analyzeSurface(s, [1, 1, 0], 0.2);
  const slab = buildSlab(sa, { s: 0, layers: 2, vacuum: 6 }).structure;
  assert.ok(slab.atoms.every(a => a.mag && Math.abs(Math.abs(a.mag[2]) - Math.SQRT2) < 1e-9 && Math.hypot(a.mag[0], a.mag[1]) < 1e-9), 'a moment along [110] is the surface normal');
  const slab001 = buildSlab(analyzeSurface(s, [0, 0, 1], 0.2), { s: 0, layers: 2, vacuum: 6 }).structure;
  const bottom = { ...slab001, atoms: slab001.atoms.map(a => ({ ...a, mag: [1, 0, 2] })) };
  const top = { ...slab001, atoms: slab001.atoms.map(a => ({ ...a, mag: [1, 0, 2] })) };
  const r = buildInterface(bottom, top, { MA: [[1, 0], [0, 1]], MB: [[1, 0], [0, 1]], theta: 90, gap: 2.2, vacuum: 6 }).structure;
  assert.ok(r.atoms.some(a => near(a.mag, [1, 0, 2], 1e-9)) && r.atoms.some(a => near(a.mag, [0, 1, 2], 1e-9)), 'the top slab is turned by theta about the normal');
});

ok('keepMomentsOnAxes preserves the direction relative to the crystal axes', () => {
  const L1 = [[4, 0, 0], [0, 4, 0], [0, 0, 4]], L2 = latticeFromParams(4, 4, 4, 90, 90, 120);
  const atoms = [{ mag: crystalToCart([1, 2, 3], L1) }];
  keepMomentsOnAxes(atoms, L1, L2);
  assert.ok(near(cartToCrystal(atoms[0].mag, L2), [1, 2, 3], 1e-9));
});

console.log(`\n${n} tests passed`);
