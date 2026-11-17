import { keyText, localizeKeys } from './keys.js';
import { Model } from './model.js';
import { View, PRESETS, LOOKS, POLY_DEFAULT, DEFAULTS, pairKey } from './view.js';
import { Tools } from './tools.js';
import { parseAny } from './parsers.js';
import { writePOSCAR, writeCIF, writeXYZ, poscarOrder } from './writers.js';
import { writeMCIF, magmomLine, crystalToCart, cartToCrystal, unitAxes } from './magnetic.js';
import { SYMBOLS, cleanSymbol, elementInfo } from './elements.js';
import { dot, minImageVec, norm, angleDeg, dihedralDeg, cartToFrac, fracToCart, volume, det3, mulMat, cellHeights, paramsFromLattice } from './crystal.js';
import { volumeStats } from './isosurface.js';
import { evalExpr, isExpression, formatValue } from './calc.js';
import { analyzeSurface, buildSlab, layersForThickness, planeOverlay } from './slab.js';
import { slab2D, findMatches, buildInterface } from './interface.js';
import { buildProjection, projectionSVG } from './projection.js';
import { formatForName, serialize, suggestName, overwriteRisk } from './fileio.js';
import { analyze, arcPoints, bisectorPoint, centroidOf } from './measure.js';
import { analyzeStructure, prettyHM, opToString, orbitGroups, orbitColor, standardCells } from './symmetry.js';
import { symmetrizeLattice, symmetrizePositions } from './symmetrize.js';

const $ = id => document.getElementById(id);
const model = new Model();
const view = new View($('viewport'), model);
const tools = new Tools(view, model);
const S = () => view.settings;
const pj = { open: false, scale: 30, pan: [0, 0], last: null, raf: 0 };        // 2D projection pane state
window.bloch = window.lattice = { model, view, tools };       // handy for console poking

const SAMPLES = [
  ['HfO₂ baddeleyite (P2₁/c, CIF)', 'samples/HfO2_P21c.cif'],
  ['HfO₂ fluorite 2×2×2 (POSCAR)', 'samples/HfO2_fluorite_222.vasp'],
  ['SrTiO₃ perovskite (POSCAR)', 'samples/SrTiO3.vasp'],
  ['Water molecule in box (xyz)', 'samples/water.xyz'],
  ['Gaussian density demo (cube)', 'samples/demo_density.cube'],
  ['Cr antiferromagnet (magnetic CIF)', 'samples/Cr_AFM.mcif'],
];

// ------------------------------------------------------------------ helpers
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
view.addEventListener('warn', e => toast(e.detail, 5000));
const fmt = (x, d = 3) => (Math.abs(x) < 5e-10 ? 0 : x).toFixed(d);
/** Variables available inside Å fields: the cell lengths a, b, c. */
const cellVars = () => { const p = model.latticeParams(); return { a: p.a, b: p.b, c: p.c }; };
const mathVars = el => (el.dataset.math === 'len' && !(el.id.startsWith('mv-') && $('mv-unit').value === 'frac') ? cellVars() : {});
/** Value of a number field; understands simple maths (see calc.js). NaN if it can't be read. */
const num = id => evalExpr($(id).value, mathVars($(id)));
// live feedback while typing, and replace the expression by its result once the field is committed
document.addEventListener('input', e => {
  const el = e.target;
  if (!el.matches?.('input.math')) return;
  const expr = isExpression(el.value), v = evalExpr(el.value, mathVars(el));
  el.classList.toggle('expr', expr && !Number.isNaN(v));
  el.classList.toggle('bad', el.value.trim() !== '' && Number.isNaN(v));
  el.title = expr && !Number.isNaN(v) ? `= ${formatValue(v)}` : el.title.replace(/^= .*$/, '') || el.title;
});
document.addEventListener('change', e => {
  const el = e.target;
  if (!el.matches?.('input.math')) return;
  const raw = el.value.trim(); if (raw === '') return;
  const v = evalExpr(raw, mathVars(el));
  el.classList.remove('expr', 'bad');
  if (Number.isNaN(v)) { el.classList.add('bad'); toast(`Can't read "${raw}" as a number`); }
  else el.value = formatValue(v);
}, true);
const slug = () => (model.title || 'structure').replace(/[^\w.-]+/g, '_').slice(0, 40) || 'structure';
const on = (id, ev, fn) => $(id).addEventListener(ev, fn);

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const textBlob = s => new Blob([s], { type: 'text/plain' });

// ------------------------------------------------------------------ preferences (survive restarts)
const PREF_KEYS = ['shading', 'shininess', 'specular', 'metalness', 'ambient', 'keyLight', 'outline', 'outlineWidth', 'outlineColor',
  'palette', 'bg', 'cellColor', 'cellRadius', 'style', 'atomScale', 'bondRadius', 'lineRadius', 'bondStyle', 'bondColor', 'showCell', 'bondTol', 'showBonds', 'perspective',
  'magShow', 'magScale', 'magRadius', 'magOrigin', 'magColorMode', 'magColor', 'magNegColor'];
const store = {                 // falls back to the pre-rename "lattice." keys once
  get(k, d) { try { const v = localStorage.getItem('bloch.' + k) ?? localStorage.getItem('lattice.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bloch.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const prefs = store.get('prefs', {});
view.globalColors = store.get('colors', {});
const saveColors = () => store.set('colors', view.globalColors);
/** Change look settings of this tab, remember them for future tabs, refresh the controls. */
function look(patch) {
  view.applySettings(patch);
  for (const k of PREF_KEYS) if (k in patch) prefs[k] = patch[k];
  store.set('prefs', prefs);
  syncLookUI();
}
/** Settings for a brand-new tab: factory defaults + the user's remembered look. */
function makeSettings() {
  const s = structuredClone(DEFAULTS);
  for (const k of PREF_KEYS) if (k in prefs) s[k] = structuredClone(prefs[k]);
  return s;
}

// ------------------------------------------------------------------ documents (tabs)
// One Model and one View are shared; a tab is a saved copy of {model state, view settings, camera, measurement}.
const docs = [];
let activeDoc = null, docSeq = 0;
let userLoads = 0;           // lets the start-up sample yield to a file that arrives first

const isDirty = d => (d === activeDoc ? model.rev : d.state?.rev) !== d.savedRev;
function saveActive() {
  if (!activeDoc) return;
  activeDoc.state = model.snapshotState();
  activeDoc.settings = view.settings;
  activeDoc.camera = view.getCameraState();
  activeDoc.mItems = mItems;
  activeDoc.nearest = $('mb-nearest').checked;
}
function clearTransient() {
  clearTimeout(symTimer); symSeq++; sym = null;
  view.setMeasure(null); view.setPreviewLattice(null);
}
const syncPerspUI = () => { $('btn-proj').textContent = S().perspective ? 'Persp' : 'Ortho'; $('s-persp').checked = S().perspective; };
const syncEmptyHint = () => { $('empty-hint').hidden = model.atoms.length > 0 || !!model.volumetric; };
function afterDocChange() {
  syncEmptyHint();
  syncLookUI(); buildRangeGrid(); syncVolumeUI(); syncPerspUI(); renderMeasure(); renderTabs(); syncMoments();
  if (pj.open) requestAnimationFrame(() => { pjFit(); schedulePj(); });
  if (typeof refreshSlab === 'function' && currentTab === 'build') scheduleSlab(0);
}

/** Show a parsed structure in a new tab (or in place of the untouched start-up sample). */
function openDoc(res, name, opts = {}) {
  const reuse = activeDoc && activeDoc.pristine && !isDirty(activeDoc) && opts.replace && !opts.boot;
  if (!reuse) saveActive();
  const doc = reuse ? activeDoc : { id: ++docSeq };
  if (!reuse) docs.push(doc);
  doc.name = name; doc.pristine = !!opts.boot; doc.state = null;
  doc.path = opts.path || null; doc.handle = null; doc.riskOk = false;
  doc.savedRev = opts.dirty ? -1 : 0;
  activeDoc = doc;
  clearTransient();
  const s = opts.settings || makeSettings();
  s.iso = null;
  if (res.volumetric) {
    const st = volumeStats(res.volumetric);
    res.volumetric.stats = st;
    const absMax = Math.max(Math.abs(st.min), Math.abs(st.max));
    const hasNeg = st.min < -0.02 * absMax;
    res.volumetric.hasNeg = hasNeg;
    s.atomOpacity = Math.min(s.atomOpacity ?? 1, 0.4);
    s.iso = { on: true, level: (hasNeg ? 0.25 : 0.1) * absMax, posColor: $('iso-pos').value, negColor: $('iso-negc').value, opacity: +$('iso-op').value, showNeg: hasNeg };
  }
  view.useSettings(s);
  if (s.perspective !== (view.camera === view.persp)) view.setProjection(s.perspective);
  selPair = null; selPoly = null; mItems = []; scReset();
  if (!res.structure.title) res.structure.title = name;
  model.load(res.structure, res.volumetric || null);
  if (opts.camera) view.setCameraState(opts.camera);
  afterDocChange();
  for (const w of res.warnings || []) toast(w, 6000);
  if (model.momentCount() && !res.volumetric) {   // a magnetic structure: show the moment controls
    setTab('look');
    $('card-mag').classList.remove('collapsed');
    requestAnimationFrame(() => $('card-maglook').scrollIntoView({ block: 'nearest' }));
  }
  if (res.volumetric) {                       // show the density controls and let the density be seen through the atoms
    setTab('look');
    $('card-density').classList.remove('collapsed');
    requestAnimationFrame(() => $('card-density').scrollIntoView({ block: 'nearest' }));
  }
}
function activateDoc(doc) {
  if (!doc || doc === activeDoc) return;
  saveActive();
  clearTransient();
  activeDoc = doc;
  view.useSettings(doc.settings);
  model.restoreState(doc.state);
  view.setCameraState(doc.camera);
  mItems = doc.mItems || []; $('mb-nearest').checked = !!doc.nearest;
  selPair = null; selPoly = null; scReset();
  afterDocChange();
}
function closeDoc(doc) {
  if (!doc) return;
  if (isDirty(doc) && !window.confirm(`"${doc.name}" has edits that are not saved (use Save). Close it anyway?`)) return;
  const i = docs.indexOf(doc);
  docs.splice(i, 1);
  if (doc !== activeDoc) { renderTabs(); return; }
  activeDoc = null;                                // the closing tab must not be saved
  if (!docs.length) { newEmptyDoc(); return; }
  activateDoc(docs[Math.min(i, docs.length - 1)]);
}
function newEmptyDoc() {
  openDoc({ structure: { title: 'Untitled', lattice: [[6, 0, 0], [0, 6, 0], [0, 0, 6]], periodic: true, atoms: [] } }, 'Untitled');
}
function duplicateDoc() {
  if (!activeDoc) return;
  const st = model.toStructure();
  const copy = structuredClone({ title: st.title, lattice: st.lattice, periodic: st.periodic, atoms: st.atoms });
  openDoc({ structure: copy, volumetric: model.volumetric }, activeDoc.name + ' copy', { settings: structuredClone(S()), camera: view.getCameraState(), dirty: true });
}
function cycleDoc(dir) {
  if (docs.length < 2) return;
  activateDoc(docs[(docs.indexOf(activeDoc) + dir + docs.length) % docs.length]);
}
function renderTabs() {
  if (typeof fillIfaceSelectors === 'function' && $('if-a')) fillIfaceSelectors();
  const list = $('doctabs-list'); list.innerHTML = '';
  const seen = {};
  docs.forEach(d => {
    seen[d.name] = (seen[d.name] || 0) + 1;
    const dirty = isDirty(d);
    const el = document.createElement('div');
    el.className = 'doctab' + (d === activeDoc ? ' active' : '');
    el.title = d.name;
    el.innerHTML = '<span class="t"></span>' + (dirty ? '<span class="dirty" title="Edited since opening"></span>' : '') + '<button class="x" title="' + (window.blochHost ? keyText('Close tab (⌘W)') : 'Close tab') + '">×</button>';
    el.querySelector('.t').textContent = seen[d.name] > 1 ? `${d.name} (${seen[d.name]})` : d.name;
    el.onclick = e => { if (e.target.closest('.x')) closeDoc(d); else activateDoc(d); };
    el.onauxclick = e => { if (e.button === 1) closeDoc(d); };
    list.appendChild(el);
    if (d === activeDoc) requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  });
  document.title = `${activeDoc ? activeDoc.name + (isDirty(activeDoc) ? ' •' : '') + ' – ' : ''}Bloch`;
  $('btn-save').classList.toggle('dirty', !!activeDoc && isDirty(activeDoc));
}
model.addEventListener('history', renderTabs);
model.addEventListener('change', syncEmptyHint);
model.addEventListener('change', e => { if (e.detail?.kind !== 'move') renderTabs(); });
on('tab-add', 'click', e => { e.stopPropagation(); $('tab-menu').classList.toggle('open'); });
window.addEventListener('click', () => $('tab-menu').classList.remove('open'));
on('tab-menu', 'click', e => {
  const a = e.target.dataset.tabact; if (!a) return;
  if (a === 'open') openFilesDialog(); else if (a === 'new') newEmptyDoc(); else if (a === 'dup') duplicateDoc(); else if (a === 'colors') openColorsDialog();
});

// ------------------------------------------------------------------ loading
function loadText(name, text, opts = {}) {
  userLoads++;
  try {
    openDoc(parseAny(text, name), name, { replace: true, ...opts });
    toast(`Opened ${name}`);
  } catch (err) { console.error(err); toast('Could not read ' + name + ': ' + err.message, 6000); }
}
async function openFile(file) { loadText(file.name, await file.text()); }
window.blochHost?.onOpenFile(f => loadText(f.name, f.text, { path: f.path }));
if (window.blochHost) document.body.classList.add('electron');

async function openSample(path, opts = {}) {
  const seq = userLoads;
  try {
    const r = await fetch(path);
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
    const text = await r.text();
    if (opts.boot && seq !== userLoads) return;
    openDoc(parseAny(text, path.split('/').pop()), path.split('/').pop(), { replace: !opts.boot, ...opts });
  } catch (err) { console.error(err); toast('Could not load sample: ' + err.message, 5000); }
}

/** Open: the Mac app uses the native dialog (no file-type filter, so POSCAR/CONTCAR are selectable); browsers use the file input. */
const openFilesDialog = () => (window.blochHost?.openDialog ? window.blochHost.openDialog() : $('file-in').click());
on('btn-open', 'click', openFilesDialog);
on('file-in', 'change', e => { for (const f of e.target.files) openFile(f); e.target.value = ''; });
for (const [name, path] of SAMPLES) {
  const o = document.createElement('option'); o.value = path; o.textContent = name; $('sel-samples').appendChild(o);
}
on('sel-samples', 'change', e => { if (e.target.value) openSample(e.target.value); e.target.value = ''; });
['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); document.body.classList.add('dragover'); }));
['dragleave', 'drop'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); document.body.classList.remove('dragover'); }));
window.addEventListener('drop', e => { for (const f of e.dataTransfer.files) openFile(f); });

// ------------------------------------------------------------------ export
on('btn-export', 'click', e => { e.stopPropagation(); $('export-menu').classList.toggle('open'); });
window.addEventListener('click', () => $('export-menu').classList.remove('open'));
on('export-menu', 'click', async e => {
  const k = e.target.dataset.exp; if (!k) return;
  const st = model.toStructure();
  if (k === 'poscar') download(textBlob(writePOSCAR(st)), `POSCAR_${slug()}`);
  else if (k === 'cif') download(textBlob(writeCIF(st)), `${slug()}.cif`);
  else if (k === 'xyz') download(textBlob(writeXYZ(st)), `${slug()}.xyz`);
  else if (k === 'mcif') { if (!model.momentCount()) return toast('No magnetic moments yet: select atoms and set them under Edit ▸ Magnetic moments'); download(textBlob(writeMCIF(st)), `${slug()}.mcif`); }
  else if (k === 'saveas') saveDoc(true);
  else download(await view.screenshot(2, k === 'png-t'), `${slug()}.png`);
});

// ------------------------------------------------------------------ save / save as
const baseName = p => (p || '').split(/[\\/]/).pop();
/** Ask where to save. Returns { path?, handle?, name, download? } or null if cancelled. */
async function pickSaveTarget(defaultName) {
  if (window.blochHost?.pickSave) return window.blochHost.pickSave({ defaultName });
  if (window.showSaveFilePicker) {
    try { const handle = await window.showSaveFilePicker({ suggestedName: defaultName }); return { handle, name: handle.name }; } catch { return null; }
  }
  return { download: true, name: defaultName };
}
async function writeTarget(t, text) {
  if (t.path && window.blochHost?.writeFile) {
    const r = await window.blochHost.writeFile({ path: t.path, text });
    if (!r.ok) throw new Error(r.error);
  } else if (t.handle) {
    const w = await t.handle.createWritable(); await w.write(text); await w.close();
  } else download(textBlob(text), t.name);
}
async function saveDoc(asNew = false) {
  const doc = activeDoc; if (!doc) return;
  let target = doc.path ? { path: doc.path, name: baseName(doc.path) } : doc.handle ? { handle: doc.handle, name: doc.handle.name } : null;
  if (target && !asNew) {
    const risk = overwriteRisk(target.name, formatForName(target.name), !!model.volumetric);
    if (risk?.block) { toast(risk.why, 7000); asNew = true; }
    else if (risk && !doc.riskOk) { if (!window.confirm(risk.why)) return; doc.riskOk = true; }
  }
  if (!target || asNew) {
    const fmt0 = target ? formatForName(target.name) : formatForName(doc.name);
    target = await pickSaveTarget(suggestName(doc.name, fmt0));
    if (!target) return;
    doc.riskOk = true;                         // they chose this file themselves: no second warning
  }
  const format = formatForName(target.name);
  try {
    await writeTarget(target, serialize(model.toStructure(), format));
  } catch (err) { console.error(err); return toast('Could not save: ' + err.message, 6000); }
  if (target.path) doc.path = target.path; if (target.handle) doc.handle = target.handle;
  if (!target.download) { doc.name = target.name; doc.savedRev = model.rev; }
  renderTabs();
  toast(target.download ? `Downloaded ${target.name}` : `Saved ${target.name}`);
  if (format !== 'mcif' && model.momentCount()) setTimeout(() => toast('Magnetic moments are not stored in this format. Save as .mcif to keep them.', 6000), 1800);
}
on('btn-save', 'click', () => saveDoc(false));

// ------------------------------------------------------------------ top bar & view bar
on('btn-undo', 'click', () => model.undo());
on('btn-redo', 'click', () => model.redo());
model.addEventListener('history', () => { $('btn-undo').disabled = !model.canUndo; $('btn-redo').disabled = !model.canRedo; });
on('btn-help', 'click', () => { $('help').hidden = false; });
on('help-close', 'click', () => { $('help').hidden = true; });
on('help', 'click', e => { if (e.target === $('help')) $('help').hidden = true; });

let flip = false;
const sign = e => (flip !== !!(e && e.shiftKey) ? -1 : 1);
document.querySelectorAll('[data-view]').forEach(b => b.onclick = e => view.viewAlong(+b.dataset.view, sign(e)));
document.querySelectorAll('[data-norm]').forEach(b => b.onclick = e => view.viewNormal(+b.dataset.norm, sign(e)));
on('vb-flip', 'click', () => { flip = !flip; $('vb-flip').classList.toggle('active', flip); });
on('vb-iso', 'click', () => view.viewIso());
on('btn-fit', 'click', () => view.fit());
function setPersp(p) {
  view.applySettings({ perspective: p });
  prefs.perspective = p; store.set('prefs', prefs);          // remembered for new tabs and the next start
  $('btn-proj').textContent = p ? 'Persp' : 'Ortho';
  $('s-persp').checked = p;
}
on('btn-proj', 'click', () => setPersp(!S().perspective));
on('axes-gizmo', 'click', e => {
  const g = e.target.closest('[data-axis]'); if (!g) return;
  view.viewAlong(+g.dataset.axis, +g.dataset.sign);
});

document.querySelectorAll('.tool[data-tool]').forEach(b => b.onclick = () => tools.setMode(b.dataset.tool));
tools.addEventListener('mode', e => document.querySelectorAll('.tool[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === e.detail)));
on('chk-visible', 'change', e => { tools.visibleOnly = e.target.checked; });

// ------------------------------------------------------------------ region bar, lock and view rotation
function syncToolUI() {
  $('region-bar').hidden = tools.mode !== 'region';
  document.querySelectorAll('#region-bar [data-shape]').forEach(b => b.classList.toggle('active', b.dataset.shape === tools.shape));
  document.querySelectorAll('#region-bar [data-rop]').forEach(b => b.classList.toggle('active', b.dataset.rop === tools.regionOp));
}
tools.addEventListener('mode', syncToolUI);
document.querySelectorAll('#region-bar [data-shape]').forEach(b => b.onclick = () => tools.setShape(b.dataset.shape));
document.querySelectorAll('#region-bar [data-rop]').forEach(b => b.onclick = () => { tools.regionOp = b.dataset.rop; syncToolUI(); });

let rotStep = +store.get('rotStep', 15) || 15, rotSpace = 'screen';
const rotAxes = () => (rotSpace === 'crystal'
  ? [{ lbl: 'a', ax: () => model.lattice[0], b: [['−', -1], ['+', 1]] }, { lbl: 'b', ax: () => model.lattice[1], b: [['−', -1], ['+', 1]] }, { lbl: 'c', ax: () => model.lattice[2], b: [['−', -1], ['+', 1]] }]
  : [{ lbl: 'X · tilt', ax: () => view.cameraBasis().right, b: [['▲', -1], ['▼', 1]] },
     { lbl: 'Y · turn', ax: () => view.cameraBasis().up, b: [['◀', -1], ['▶', 1]] },
     { lbl: 'Z · roll', ax: () => view.cameraBasis().fwd.map(x => -x), b: [['⟲', 1], ['⟳', -1]] }]);
function rotateStep(i, sgn) { view.rotateView(rotAxes()[i].ax(), sgn * rotStep * Math.PI / 180); }
function buildRotGrid() {
  const g = $('rp-grid'); g.innerHTML = '';
  rotAxes().forEach((r, i) => {
    g.insertAdjacentHTML('beforeend', `<span class="rp-axis">${r.lbl}</span>`);
    r.b.forEach(([txt, sgn]) => {
      const b = document.createElement('button');
      b.textContent = txt; b.title = `${rotStep}° ${sgn > 0 ? '+' : '−'}`;
      b.onclick = () => rotateStep(i, sgn);
      g.appendChild(b);
    });
  });
}
function syncRotUI() {
  $('rp-step').value = rotStep;
  document.querySelectorAll('#rp-lock button').forEach(b => b.classList.toggle('active', b.dataset.lock === tools.rotLock));
  document.querySelectorAll('#rp-space button').forEach(b => b.classList.toggle('active', b.dataset.space === rotSpace));
  $('rp-hint').textContent = tools.rotLock === 'free' ? '' : `drag locked to ${tools.rotLock.toUpperCase()}`;
  $('vb-rot').classList.toggle('locked', tools.rotLock !== 'free');
  $('vb-rot').textContent = tools.rotLock === 'free' ? '⟳ Rotate ▾' : `⟳ Rotate · ${tools.rotLock.toUpperCase()} ▾`;
  buildRotGrid();
}
on('vb-rot', 'click', e => { e.stopPropagation(); $('rot-pop').hidden = !$('rot-pop').hidden; });
window.addEventListener('click', e => { if (!e.target.closest('.rot-wrap')) $('rot-pop').hidden = true; });
on('rp-lock', 'click', e => { if (e.target.dataset.lock) tools.setLock(e.target.dataset.lock); });
on('rp-space', 'click', e => { if (e.target.dataset.space) { rotSpace = e.target.dataset.space; syncRotUI(); } });
on('rp-step', 'change', () => { rotStep = Math.max(0.1, num('rp-step') || 15); store.set('rotStep', rotStep); syncRotUI(); });
on('rp-chips', 'click', e => { if (e.target.dataset.step) { rotStep = +e.target.dataset.step; store.set('rotStep', rotStep); syncRotUI(); } });
tools.addEventListener('lock', syncRotUI);

// ------------------------------------------------------------------ tabs & collapsible cards
let currentTab = 'edit';
function setTab(name) {
  currentTab = name;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach(t => { t.hidden = t.id !== 'tab-' + name; });
  if (name === 'build') { if (buildPane === 'slab') refreshSlab(); else { fillIfaceSelectors(); refreshIface(); } } else view.setPlaneOverlay(null);
  if (name === 'edit') buildAtomTable();
  if (name === 'nb') { updateBondCounts(); refreshPairDetail(); refreshPolyTable(); }
  renderSC();
}
on('tabs', 'click', e => { if (e.target.dataset.tab) setTab(e.target.dataset.tab); });
on('nb-seg', 'click', e => {
  const k = e.target.dataset.nb; if (!k) return;
  document.querySelectorAll('#nb-seg button').forEach(b => b.classList.toggle('active', b.dataset.nb === k));
  $('nb-bonds').hidden = k !== 'bonds'; $('nb-poly').hidden = k !== 'poly';
});

const collapsed = new Set(store.get('collapsed', ['card-ops', 'card-symz', 'card-range', 'card-tidy']));
document.querySelectorAll('.card').forEach((card, i) => {
  const h = card.querySelector(':scope > h3'); if (!h) return;
  const id = card.id || (h.firstChild?.textContent || '').trim() + i;
  card.dataset.cid = id;
  if (collapsed.has(id)) card.classList.add('collapsed');
  h.addEventListener('click', e => {
    if (e.target.closest('button, input, select')) return;
    card.classList.toggle('collapsed');
    card.classList.contains('collapsed') ? collapsed.add(id) : collapsed.delete(id);
    store.set('collapsed', [...collapsed]);
  });
});

// ------------------------------------------------------------------ EDIT: selection panel
const selIds = () => model.selection;
function selectionSummary(force = false) {
  const atoms = model.selectedAtoms;
  $('sel-count').textContent = atoms.length;
  const cnt = {};
  for (const a of atoms) cnt[a.el] = (cnt[a.el] || 0) + 1;
  const txt = Object.entries(cnt).map(([e, n]) => `${n} ${e}`).join(', ');
  $('sel-summary').textContent = atoms.length ? txt : keyText('Click an atom · Shift-drag a box · Option-drag a lasso · double-click selects a bonded cluster.');
  const c = model.centroid(atoms);
  const disabled = !atoms.length;
  $('card-modify').querySelectorAll('button, input, select').forEach(el => { if (!['nudge', 'snap'].includes(el.id)) el.disabled = disabled; });
  if (c) {
    const f = cartToFrac(c, model.Linv);
    const set = (id, v) => { if (force || document.activeElement !== $(id)) $(id).value = fmt(v, 4); };
    set('pos-x', c[0]); set('pos-y', c[1]); set('pos-z', c[2]);
    set('frac-x', f[0]); set('frac-y', f[1]); set('frac-z', f[2]);
  } else ['pos-x', 'pos-y', 'pos-z', 'frac-x', 'frac-y', 'frac-z'].forEach(id => { $(id).value = ''; });
  measure();
  syncSelStyle();
}

function measure() {
  const ids = selIds();
  const el = $('measure');
  const r = id => model.byId(id);
  const L = model.lattice;
  const vec = (a, b) => minImageVec(a.f, b.f, L);
  if (ids.length === 2) {
    const v = vec(r(ids[0]), r(ids[1]));
    el.textContent = `d = ${fmt(norm(v), 4)}   (Δ ${fmt(v[0], 3)}, ${fmt(v[1], 3)}, ${fmt(v[2], 3)})`;
  } else if (ids.length === 3) {
    const a = vec(r(ids[1]), r(ids[0])), b = vec(r(ids[1]), r(ids[2]));
    el.textContent = `∠ ${r(ids[0]).el}–${r(ids[1]).el}–${r(ids[2]).el} = ${fmt(angleDeg(a, b), 2)}°   (${fmt(norm(a), 3)}, ${fmt(norm(b), 3)})`;
  } else if (ids.length === 4) {
    const b1 = vec(r(ids[0]), r(ids[1])), b2 = vec(r(ids[1]), r(ids[2])), b3 = vec(r(ids[2]), r(ids[3]));
    el.textContent = `dihedral = ${fmt(dihedralDeg(b1, b2, b3), 2)}°`;
  } else el.textContent = ids.length > 4 ? 'Select 2–4 atoms (in click order) to measure distance / angle / dihedral.' : '';
}

function elementChips() {
  const box = $('el-chips'); box.innerHTML = '';
  for (const el of model.elements()) {
    const n = model.atoms.filter(a => a.el === el).length;
    const c = document.createElement('span'); c.className = 'chip';
    c.innerHTML = `<i style="background:${view.colorOf(el)}"></i>${el} <span class="muted">${n}</span>`;
    c.onclick = e => model.selectElement(el, e.shiftKey ? 'add' : 'set');
    box.appendChild(c);
  }
}

model.addEventListener('selection', () => { selectionSummary(); markAtomRows(); syncFreeze(); });
on('sel-all', 'click', () => model.selectAll());
on('sel-none', 'click', () => model.selectNone());
on('sel-inv', 'click', () => model.invertSelection());
on('sel-grow', 'click', () => {
  const ids = new Set(model.selection);
  for (const a of model.selectedAtoms) {
    const i = model.atoms.indexOf(a);
    for (const n of view.nb[i] || []) ids.add(model.atoms[n.j].id);
  }
  model.select([...ids]);
});

on('act-delete', 'click', () => model.deleteSelected());
on('act-dup', 'click', () => model.duplicateSelected([0.6, 0.6, 0.6]));
on('act-focus', 'click', () => view.focusSelection());
on('act-look', 'click', () => { setTab('look'); $('card-selstyle').classList.remove('collapsed'); $('card-selstyle').scrollIntoView({ block: 'nearest' }); });
function setElement() {
  const raw = $('el-set').value.trim();
  const el = cleanSymbol(raw);
  if (!raw || (el === 'X' && raw.toUpperCase() !== 'X')) return toast(`"${raw}" is not an element`);
  model.setElement(model.selection, el);
}
on('act-setel', 'click', setElement);
on('el-set', 'keydown', e => { if (e.key === 'Enter') setElement(); });
const readTriple = ids => { const v = ids.map(num); if (v.some(Number.isNaN)) { selectionSummary(true); return null; } return v; };
for (const id of ['pos-x', 'pos-y', 'pos-z']) on(id, 'change', () => {
  const v = model.selection.length && readTriple(['pos-x', 'pos-y', 'pos-z']);
  if (v) model.moveSelectionTo(v);
});
for (const id of ['frac-x', 'frac-y', 'frac-z']) on(id, 'change', () => {
  const v = model.selection.length && readTriple(['frac-x', 'frac-y', 'frac-z']);
  if (v) model.moveSelectionTo(fracToCart(v, model.lattice));
});
on('act-move', 'click', () => {
  const d = [num('mv-x') || 0, num('mv-y') || 0, num('mv-z') || 0];
  if ($('mv-unit').value === 'frac') model.translateSelectedFrac(d); else model.translateSelected(d);
});
function rotateSelection(sign) {
  const c = model.centroid(); if (!c) return;
  const ax = $('rot-axis').value;
  const unit = v => { const n = norm(v); return [v[0] / n, v[1] / n, v[2] / n]; };
  const axis = ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : ax === 'z' ? [0, 0, 1]
    : ax === 'view' ? view.cameraBasis().fwd.map(x => -x) : unit(model.lattice['abc'.indexOf(ax)]);
  const step = Math.abs(num('rot-angle')) || 15;
  model.beginDrag(); model.dragRotate(axis, sign * step * Math.PI / 180, c); model.endDrag();
}
on('act-rot-pos', 'click', () => rotateSelection(1));
on('act-rot-neg', 'click', () => rotateSelection(-1));
on('rot-chips', 'click', e => { if (e.target.dataset.step) $('rot-angle').value = e.target.dataset.step; });
document.querySelectorAll('[data-mirror]').forEach(b => b.onclick = () => {
  const n = [0, 0, 0]; n[+b.dataset.mirror] = 1; model.mirrorSelected(n);
});
on('snap', 'change', () => { const v = Math.max(0, num('snap') || 0); view.setSnap(v); tools.snap = v; });

// -- freeze (selective dynamics)
const AX = ['x', 'y', 'z'];
function syncFreeze() {
  const ids = model.selection;
  const st = model.fixedState(ids);
  AX.forEach((ax, i) => {
    const cb = $('sd-' + ax);
    cb.checked = st[i] === 'all'; cb.indeterminate = st[i] === 'mixed';
    cb.disabled = !ids.length;
  });
  const frozen = model.frozenCount();
  $('sd-count').textContent = frozen;
  $('sd-freeze').disabled = !ids.length; $('sd-free').disabled = !ids.length;
  $('sd-sel-frozen').disabled = !frozen; $('sd-clear').disabled = !frozen;
}
on('sd-freeze', 'click', () => model.setFixed(model.selection, [true, true, true]));
on('sd-free', 'click', () => model.setFixed(model.selection, [false, false, false]));
AX.forEach((ax, i) => on('sd-' + ax, 'change', e => { const f = [null, null, null]; f[i] = e.target.checked; model.setFixed(model.selection, f); }));
on('sd-sel-frozen', 'click', () => model.select(model.atoms.filter(a => a.sd && a.sd.some(x => !x)).map(a => a.id)));
on('sd-clear', 'click', () => { if (!window.confirm('Remove the freeze flags from every atom in this structure?')) return; model.clearFixed(); });
function selectRange(mode) {
  const lo = num('rng-min'), hi = num('rng-max');
  if (Number.isNaN(lo) || Number.isNaN(hi)) return toast('Enter a from and a to value');
  const ids = model.idsInRange(+$('rng-axis').value, $('rng-space').value, Math.min(lo, hi), Math.max(lo, hi));
  model.select(ids, mode);
  toast(`${ids.length} atom${ids.length === 1 ? '' : 's'} in range`);
}
on('rng-select', 'click', () => selectRange('set'));
on('rng-add', 'click', () => selectRange('add'));
on('s-frozen', 'change', e => look({ showFrozen: e.target.checked }));

on('act-add', 'click', () => {
  const raw = $('add-el').value.trim(); const el = cleanSymbol(raw);
  if (el === 'X' && raw.toUpperCase() !== 'X') return toast(`"${raw}" is not an element`);
  const c = model.centroid();
  let r;
  if (c) { const b = view.cameraBasis(); r = [c[0] + b.right[0] * 1.3, c[1] + b.right[1] * 1.3, c[2] + b.right[2] * 1.3]; }
  else r = fracToCart([0.5, 0.5, 0.5], model.lattice);
  model.addAtom(el, cartToFrac(r, model.Linv));
});

// ------------------------------------------------------------------ CELL: lattice, supercell, range, tidy
function fillLattice() {
  const p = model.latticeParams();
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = fmt(v, 4); };
  set('lat-a', p.a); set('lat-b', p.b); set('lat-c', p.c); set('lat-al', p.alpha); set('lat-be', p.beta); set('lat-ga', p.gamma);
}
on('act-lat', 'click', () => {
  const p = { a: num('lat-a'), b: num('lat-b'), c: num('lat-c'), alpha: num('lat-al'), beta: num('lat-be'), gamma: num('lat-ga') };
  if (Object.values(p).some(v => !(v > 0))) return toast('Lattice parameters must be positive numbers');
  model.setLatticeParams(p);
});

// -- supercell builder: one integer matrix M drives steppers, matrix grid, preview and apply
const IDENT = () => [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
let scM = IDENT();
function scReset() { scM = IDENT(); }
function buildMatrixUI() {
  const g = $('sc-matrix'); g.innerHTML = '';
  g.insertAdjacentHTML('beforeend', '<span></span><span class="mh">a</span><span class="mh">b</span><span class="mh">c</span>');
  ['a′', 'b′', 'c′'].forEach((lbl, i) => {
    g.insertAdjacentHTML('beforeend', `<span class="ml">${lbl} =</span>`);
    for (let j = 0; j < 3; j++) {
      const inp = document.createElement('input');
      inp.type = 'number'; inp.step = '1'; inp.dataset.i = i; inp.dataset.j = j;
      if (i === j) inp.className = 'diag';
      inp.onchange = () => { const v = Math.round(parseFloat(inp.value)); scM[i][j] = Number.isFinite(v) ? v : 0; renderSC(); };
      g.appendChild(inp);
    }
  });
}
function renderSC() {
  const L = model.lattice;
  document.querySelectorAll('.sc-axis').forEach(el => {
    const i = +el.dataset.ax, inp = el.querySelector('.sc-n');
    if (document.activeElement !== inp) inp.value = scM[i][i];
  });
  $('sc-matrix').querySelectorAll('input').forEach(inp => {
    if (document.activeElement !== inp) inp.value = scM[+inp.dataset.i][+inp.dataset.j];
  });
  const flat = scM.flat();
  const identity = flat.every((v, k) => v === (k % 4 === 0 ? 1 : 0));
  const d = Math.round(det3(scM));
  const box = $('sc-preview');
  const newL = mulMat(scM, L);
  const lens = newL.map(norm);
  document.querySelectorAll('.sc-axis').forEach(el => { el.querySelector('.sc-len').textContent = `→ ${fmt(lens[+el.dataset.ax], 2)} Å`; });
  let valid = true;
  const warn = msg => { valid = false; box.innerHTML = `<span>⚠</span><span>${msg}</span>`; };
  if (flat.some(v => !Number.isInteger(v))) warn('Matrix entries must be integers.');
  else if (d === 0) warn('Singular matrix: the three new vectors are coplanar (det = 0).');
  else if (d < 0) warn(`Determinant ${d} is negative, so the new cell would be left-handed. Swap two rows or flip a sign.`);
  else {
    const p = paramsFromLattice(newL);
    const tags = ['a', 'b', 'c'];
    box.innerHTML =
      `<div class="sc-stats"><div class="stat hot"><span class="k">cells</span><span class="v">${d}×</span></div>` +
      `<div class="stat"><span class="k">atoms</span><span class="v">${model.atoms.length * d}</span></div>` +
      `<div class="stat"><span class="k">volume</span><span class="v">${fmt(volume(L) * d, 1)}<small>Å³</small></span></div></div>` +
      `<div class="sc-lat">${tags.map((x, i) => `<div><span class="ax-tag ax-${x}">${x}′</span><span>${fmt([p.a, p.b, p.c][i], 2)}<small> Å</small></span></div>`).join('')}</div>` +
      `<div class="sc-ang"><span>α <b>${fmt(p.alpha, 1)}°</b></span><span>β <b>${fmt(p.beta, 1)}°</b></span><span>γ <b>${fmt(p.gamma, 1)}°</b></span></div>` +
      (identity ? '<div class="sc-note">Adjust a, b, c (or the matrix) to preview a supercell.</div>' : '');
  }
  box.classList.toggle('err', !valid);
  $('act-sc').disabled = !valid || identity;
  view.setPreviewLattice(valid && !identity && currentTab === 'cell' ? newL : null);
}
document.querySelectorAll('.sc-axis').forEach(el => {
  const i = +el.dataset.ax;
  el.querySelectorAll('.step').forEach(b => b.onclick = () => { scM[i][i] = Math.max(1, scM[i][i] + +b.dataset.d); renderSC(); });
  el.querySelector('.sc-n').onchange = e => { scM[i][i] = Math.max(1, Math.round(parseFloat(e.target.value)) || 1); renderSC(); };
});
on('sc-reset', 'click', () => { scReset(); renderSC(); });
on('sc-auto', 'click', () => {
  const T = Math.max(1, num('sc-target') || 10), h = cellHeights(model.lattice);
  scM = IDENT(); h.forEach((hi, i) => { scM[i][i] = Math.max(1, Math.ceil(T / hi - 1e-9)); });
  renderSC();
});
on('sc-preset', 'change', e => {
  if (!e.target.value) return;
  const v = e.target.value.split(',').map(Number);
  scM = [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)];
  e.target.value = ''; renderSC();
});
on('act-sc', 'click', () => {
  try {
    if (model.atoms.length * Math.abs(det3(scM)) > 30000) throw new Error('That supercell would exceed 30,000 atoms');
    model.makeSupercellMatrix(scM);
    toast(`Supercell built: ${model.atoms.length} atoms`);
    scReset(); renderSC(); view.fit();
  } catch (err) { toast(err.message, 5000); }
});

function buildRangeGrid() {
  const g = $('range-grid'); g.innerHTML = '';
  ['a', 'b', 'c'].forEach((ax, k) => {
    g.insertAdjacentHTML('beforeend', `<span class="ax-tag ax-${ax}">${ax}</span>`);
    for (let j = 0; j < 2; j++) {
      const inp = document.createElement('input');
      inp.type = 'number'; inp.step = '0.05'; inp.value = S().range[k][j];
      inp.onchange = () => {
        const r = S().range.map(x => x.slice());
        r[k][j] = parseFloat(inp.value);
        if (r[k][0] > r[k][1]) r[k][1 - j] = r[k][j];
        view.applySettings({ range: r }); buildRangeGrid();
      };
      g.appendChild(inp);
    }
  });
}
document.querySelectorAll('[data-cells]').forEach(b => b.onclick = () => {
  const n = +b.dataset.cells;
  view.applySettings({ range: [[0, n], [0, n], [0, n]] }); buildRangeGrid(); view.fit();
});
on('range-edge', 'click', () => { view.applySettings({ range: [[-0.1, 1.1], [-0.1, 1.1], [-0.1, 1.1]] }); buildRangeGrid(); });
on('s-wrap', 'change', e => view.applySettings({ wrapDisplay: e.target.checked }));
on('s-complete', 'change', e => view.applySettings({ completeBonds: e.target.checked }));
on('act-wrap', 'click', () => model.wrapAll());
on('act-centre', 'click', () => model.centreSelectionInCell());
on('act-merge', 'click', () => {
  const n = model.mergeClose(num('merge-tol') || 0.3);
  toast(n ? `Removed ${n} overlapping atom${n > 1 ? 's' : ''}` : 'No overlapping atoms');
});

// ------------------------------------------------------------------ MEASURE
let mItems = [];            // [{ id, t }] atom id + lattice shift of the clicked image, in click order
let mMode = 'path';         // 'path' (distances, angles) | 'centroid'
let mElement = 'O';         // element for "Add atom here"
const atomName = id => { const a = model.byId(id); return a ? `${a.el}${model.atoms.indexOf(a) + 1}` : '?'; };
function mPositions() {
  mItems = mItems.filter(it => model.byId(it.id));
  const out = [];
  mItems.forEach((it, k) => {
    const a = model.byId(it.id);
    if (!$('mb-nearest').checked || k === 0) out.push(fracToCart([a.f[0] + it.t[0], a.f[1] + it.t[1], a.f[2] + it.t[2]], model.lattice));
    else {
      const prev = model.byId(mItems[mMode === 'centroid' ? 0 : k - 1].id);
      const v = minImageVec(prev.f, a.f, model.lattice), q = out[mMode === 'centroid' ? 0 : k - 1];
      out.push([q[0] + v[0], q[1] + v[1], q[2] + v[2]]);
    }
  });
  return out;
}
const f3 = (v, d = 3) => v.map(x => fmt(x, d));
const xyzTiles = (v, names, d = 3) => `<div class="mb-xyz">${v.map((x, i) => `<div><span>${names[i]}</span>${fmt(x, d)}</div>`).join('')}</div>`;


/** Centroid mode: average the picked atoms, mark it with a ✕ and offer to use the point. */
function renderCentroid(pos) {
  const n = pos.length, c = centroidOf(pos);
  const byKey = new Map(view.instances.map(o => [o.id + '|' + o.t.join(','), o]));
  const vis = { points: [], lines: [], arcs: [], labels: [] };
  pos.forEach((p, k) => {
    const inst = byKey.get(mItems[k].id + '|' + mItems[k].t.join(','));
    vis.points.push({ pos: p, r: inst ? inst.r : 0.5 });
    if (n <= 12) vis.labels.push({ pos: p, text: String(k + 1), cls: 'badge' });
    if (n <= 24) vis.lines.push([p, c]);
  });
  if (c) { vis.labels.push({ pos: c, text: '✕', cls: 'cross' }); vis.labels.push({ pos: c, text: 'centroid', cls: 'cap' }); }
  view.setMeasure(n ? vis : null);

  let h = '';
  if (n === 0) {
    h = '<div class="mb-hint">Click atoms in the 3D view; their <b>average position</b> is marked with a <b>✕</b>.<br>Then copy it, add an atom there, or move the selected atoms to it.</div>';
  } else {
    const cnt = {};
    mItems.forEach(it => { const a = model.byId(it.id); cnt[a.el] = (cnt[a.el] || 0) + 1; });
    h += n <= 10
      ? '<div class="mb-chain">' + mItems.map((it, k) => `<span class="mb-atom"><i>${k + 1}</i><span style="color:${view.atomColor(model.byId(it.id))}">${atomName(it.id)}</span></span>`).join('') + '</div>'
      : '<div class="mb-chain">' + Object.entries(cnt).map(([e, k]) => `<span class="mb-atom"><span style="color:${view.colorOf(e)}">${e}</span> ×${k}</span>`).join('') + '</div>';
    h += `<div class="mb-cap">Centroid of ${n} atom${n > 1 ? 's' : ''} · cartesian</div>${xyzTiles(c, ['x', 'y', 'z'], 4)}`;
    h += `<div class="mb-cap" style="margin-top:7px">Fractional</div>${xyzTiles(cartToFrac(c, model.Linv), ['a', 'b', 'c'], 4)}`;
    h += `<div class="row wrap" style="margin-top:9px"><button id="mb-copy-xyz">Copy x y z</button><button id="mb-copy-frac">Copy a b c</button></div>`;
    h += `<div class="mb-sec"><h4><span>Use this point</span></h4>` +
      `<div class="row"><input id="mb-el" list="el-list" value="${mElement}" size="3"><button id="mb-add" class="primary">Add atom here</button></div>` +
      `<div class="row wrap" style="margin-top:6px"><button id="mb-move" ${model.selection.length ? '' : 'disabled'} title="Shift the selected atoms so their centre lands here">Move selection here</button><button id="mb-pickall">Select these atoms</button></div></div>`;
  }
  if (model.selection.length && n === 0) h += `<div class="row" style="margin-top:8px"><button id="mb-sel">Use the ${model.selection.length} selected atom${model.selection.length > 1 ? 's' : ''}</button></div>`;
  $('mb-body').innerHTML = h;
  schedulePj();
}
const centroidNow = () => { const p = mPositions(); return p.length ? centroidOf(p) : null; };

function renderMeasure() {
  const active = tools.mode === 'measure';
  $('measure-box').hidden = !active;
  if (!active) { view.setMeasure(null); schedulePj(); return; }
  const pos = mPositions(), n = pos.length;
  document.querySelectorAll('#mb-seg button').forEach(b => b.classList.toggle('active', b.dataset.mm === mMode));
  if (mMode === 'centroid') return renderCentroid(pos);
  const an = analyze(pos, model.Linv);
  const el = k => model.byId(mItems[k].id).el;
  const col = k => view.atomColor(model.byId(mItems[k].id));
  const name = k => atomName(mItems[k].id);

  // ---- 3D overlay
  const vis = { points: [], lines: [], arcs: [], labels: [] };
  pos.forEach((p, k) => {
    const inst = view.instances.find(o => o.id === mItems[k].id && o.t.every((x, i) => x === mItems[k].t[i]));
    vis.points.push({ pos: p, r: inst ? inst.r : 0.5 });
    vis.labels.push({ pos: p, text: String(k + 1), cls: 'badge' });
  });
  an.segments.forEach(sg => {
    vis.lines.push([pos[sg.i], pos[sg.j]]);
    vis.labels.push({ pos: pos[sg.i].map((x, c) => (x + pos[sg.j][c]) / 2), text: fmt(sg.d, 3) });
  });
  an.angles.forEach(a => {
    if (a.deg == null) return;
    const V = pos[a.j], u = pos[a.i].map((x, c) => x - V[c]), w = pos[a.k].map((x, c) => x - V[c]);
    const r = Math.max(0.3, Math.min(0.9, 0.35 * Math.min(Math.hypot(...u), Math.hypot(...w))));
    const arc = arcPoints(V, u, w, r);
    if (arc.length) vis.arcs.push(arc);
    vis.labels.push({ pos: bisectorPoint(V, u, w, r + 0.35), text: `${fmt(a.deg, 1)}°`, cls: 'ang' });
  });
  view.setMeasure(n ? vis : null);

  // ---- box
  let h = '';
  if (n) {
    h += '<div class="mb-chain">' + mItems.map((_, k) => `<span class="mb-atom"><i>${k + 1}</i><span style="color:${col(k)}">${name(k)}</span></span>`).join('<span class="sep2">–</span>') + '</div>';
  }
  if (n === 0) {
    h += '<div class="mb-hint">Click atoms in the 3D view, in order.<br><b>2</b> atoms → distance &amp; vector<br><b>3</b> → bond angle<br><b>4</b> → dihedral<br>Keep clicking to chain a path.</div>';
  } else if (n === 1) {
    const a = model.byId(mItems[0].id);
    h += '<div class="mb-cap">Position</div>' + xyzTiles(pos[0], ['x', 'y', 'z']);
    h += '<div class="mb-cap" style="margin-top:6px">Fractional</div>' + xyzTiles(cartToFrac(pos[0], model.Linv), ['a', 'b', 'c'], 4);
    h += `<div class="mb-hint" style="margin-top:8px">Click another atom to measure a distance.</div>`;
    void a;
  } else {
    const big = n === 2 ? an.segments[0].d : an.total;
    h += `<div class="mb-big">${fmt(big, 4)}</div><div class="mb-cap">${n === 2 ? 'Distance' : 'Total path length'}</div>`;
    if (n === 2) {
      const sg = an.segments[0];
      h += `<div class="mb-sec"><h4><span>Vector  <span class="nm">${name(0)} → ${name(1)}</span></span></h4>${xyzTiles(sg.v, ['Δx', 'Δy', 'Δz'])}</div>`;
      h += `<div class="mb-sec"><h4><span>In lattice units</span></h4>${xyzTiles(sg.vf, ['Δa', 'Δb', 'Δc'], 4)}</div>`;
    } else {
      if (an.angles.length) {
        h += '<div class="mb-sec"><h4><span>Angles</span></h4>' + an.angles.map(a =>
          `<div class="mb-row"><span class="lbl">∠ ${a.i + 1}–${a.j + 1}–${a.k + 1} <span style="opacity:.7">(${el(a.i)}–${el(a.j)}–${el(a.k)})</span></span><b>${a.deg == null ? '—' : fmt(a.deg, 2) + '°'}</b></div>`).join('') + '</div>';
      }
      h += '<div class="mb-sec"><h4><span>Bond lengths</span></h4>' + an.segments.map(sg =>
        `<div class="mb-row"><span class="lbl">${sg.i + 1}→${sg.j + 1} <span style="opacity:.7">(${el(sg.i)}–${el(sg.j)})</span></span><b>${fmt(sg.d, 4)}</b></div>` +
        `<div class="mb-row sub"><span>Δ ${f3(sg.v, 3).join('  ')}</span></div>`).join('') + '</div>';
      if (an.ends) {
        h += `<div class="mb-sec"><h4><span>End to end  <span class="nm">${name(0)} → ${name(n - 1)}</span></span></h4><div class="mb-row"><span class="lbl">distance</span><b>${fmt(an.ends.d, 4)}</b></div>${xyzTiles(an.ends.v, ['Δx', 'Δy', 'Δz'])}</div>`;
      }
      if (an.dihedrals.length) {
        h += '<div class="mb-sec"><h4><span>Dihedrals</span></h4>' + an.dihedrals.map(dh =>
          `<div class="mb-row"><span class="lbl">${dh.i + 1}–${dh.j + 1}–${dh.k + 1}–${dh.l + 1}</span><b>${dh.deg == null ? '—' : fmt(dh.deg, 2) + '°'}</b></div>`).join('') + '</div>';
      }
    }
  }
  if (model.selection.length && n === 0) h += `<div class="row" style="margin-top:8px"><button id="mb-sel">Measure the ${model.selection.length} selected atom${model.selection.length > 1 ? 's' : ''}</button></div>`;
  $('mb-body').innerHTML = h;
  schedulePj();
}
/** What the Copy button puts on the clipboard: just the headline number (distance, or total path length). */
function measureText() {
  const pos = mPositions();
  if (mMode === 'centroid') { const c = centroidOf(pos); return c ? c.map(x => fmt(x, 4)).join(' ') : ''; }
  if (pos.length < 2) return '';
  const an = analyze(pos, model.Linv);
  return fmt(pos.length === 2 ? an.segments[0].d : an.total, 4);
}
tools.addEventListener('measure-pick', e => {
  const inst = e.detail;
  const same = it => it.id === inst.id && it.t.every((x, i) => x === inst.t[i]);
  if (mMode === 'centroid') {                    // a set: clicking a picked atom again takes it out
    const at = mItems.findIndex(same);
    if (at >= 0) mItems.splice(at, 1); else mItems.push({ id: inst.id, t: inst.t.slice() });
    renderMeasure();
    return;
  }
  const last = mItems[mItems.length - 1];
  if (last && same(last)) return;                // ignore double clicks on one atom
  mItems.push({ id: inst.id, t: inst.t.slice() });
  renderMeasure();
});
tools.addEventListener('mode', () => renderMeasure());
document.querySelector('#measure-box .mb-title').addEventListener('click', () => $('measure-box').classList.toggle('compact'));
on('mb-clear', 'click', () => { mItems = []; renderMeasure(); });
on('mb-nearest', 'change', () => renderMeasure());
on('mb-copy', 'click', async () => {
  const txt = measureText();
  if (!txt) return toast(mMode === 'centroid' ? 'Pick atoms first' : 'Pick two atoms first');
  try { await navigator.clipboard.writeText(txt); toast(`Copied ${txt}`); } catch { toast('Clipboard not available'); }
});
const clip = async (txt, what) => { try { await navigator.clipboard.writeText(txt); toast(`Copied ${what}: ${txt}`); } catch { toast('Clipboard not available'); } };
on('mb-body', 'click', e => {
  const id = e.target.id;
  if (id === 'mb-sel') { mItems = model.selection.map(i => ({ id: i, t: [0, 0, 0] })); renderMeasure(); return; }
  const c = centroidNow();
  if (!c) return;
  if (id === 'mb-copy-xyz') clip(c.map(x => fmt(x, 4)).join(' '), 'position');
  else if (id === 'mb-copy-frac') clip(cartToFrac(c, model.Linv).map(x => fmt(x, 4)).join(' '), 'fractional');
  else if (id === 'mb-pickall') model.select([...new Set(mItems.map(it => it.id))]);
  else if (id === 'mb-move') { model.moveSelectionTo(c); toast('Moved the selection to the centroid'); }
  else if (id === 'mb-add') {
    const raw = ($('mb-el').value || '').trim(), el = cleanSymbol(raw);
    if (el === 'X' && raw.toUpperCase() !== 'X') return toast(`"${raw}" is not an element`);
    mElement = el;
    model.addAtom(el, cartToFrac(c, model.Linv));
    toast(`Added ${el} at the centroid`);
  }
});
on('mb-body', 'input', e => { if (e.target.id === 'mb-el') mElement = e.target.value; });
on('mb-seg', 'click', e => { const m = e.target.dataset.mm; if (m) { mMode = m; renderMeasure(); } });

// ------------------------------------------------------------------ SYMMETRY
let sym = null;                 // { res, groups } | { error } | null
let symSeq = 0, symTimer = 0, symBusy = false;
const symTol = () => Math.pow(10, +$('sym-tol').value);
const fmtTol = t => (t < 0.001 ? t.toExponential(1) : t.toFixed(3)) + ' Å';

function symStale() { $('sym-state').textContent = sym?.res ? '· needs re-check' : ''; }
function scheduleSym(delay = 350) {
  if (!$('sym-live').checked) { if (sym?.res) symStale(); return; }
  clearTimeout(symTimer);
  symTimer = setTimeout(() => runSym(), delay);
}
async function runSym(force = false) {
  const seq = ++symSeq;
  if (!model.atoms.length) { sym = null; model.setSymmetry(null); renderSym(); return null; }
  if (model.atoms.length > 2500 && !force) { sym = { error: `${model.atoms.length} atoms: press Analyze to run the symmetry search.` }; renderSym(); return null; }
  symBusy = true; $('sym-state').textContent = '· analyzing…';
  try {
    const res = await analyzeStructure(model.toStructure(), symTol());
    if (seq !== symSeq) return null;
    sym = { res, groups: orbitGroups(res, model.atoms) };
    model.setSymmetry({ ops: res.ops, tol: symTol() });
  } catch (err) {
    if (seq !== symSeq) return null;
    sym = { error: err.message || String(err) };
    model.setSymmetry(null);
  }
  symBusy = false;
  applyOrbitColors();
  renderSym();
  return sym;
}

function applyOrbitColors() {
  if (!$('sym-color').checked || !sym?.res) { if (view.colorMap) view.setColorMap(null); return; }
  const map = new Map();
  sym.groups.forEach((g, k) => g.indices.forEach(i => map.set(model.atoms[i].id, orbitColor(k))));
  view.setColorMap(map);
}

function renderSym() {
  const chip = $('st-sym');
  $('sym-state').textContent = '';
  $('sg-tiles').innerHTML = ''; $('wy-table').innerHTML = ''; $('ops-list').innerHTML = ''; $('ops-count').textContent = '0';
  $('sym-msg').className = 'muted';
  const lockBox = $('sym-lock');
  if (!sym) { $('sg-symbol').textContent = '—'; $('sg-no').textContent = ''; chip.hidden = true; lockBox.disabled = true; updateLockUI(); return; }
  if (sym.error) {
    $('sg-symbol').textContent = '—'; $('sg-no').textContent = '';
    $('sym-msg').textContent = sym.error; $('sym-msg').classList.add('err');
    chip.hidden = true; lockBox.disabled = true; updateLockUI(); return;
  }
  const { res, groups } = sym;
  const hm = prettyHM(res.info.hm_short);
  $('sg-symbol').textContent = hm;
  $('sg-no').textContent = `No. ${res.ds.number}`;
  const tile = (k, v) => `<div class="stat"><span class="k">${k}</span><span class="v">${v}</span></div>`;
  $('sg-tiles').innerHTML = tile('system', res.info.crystal_system) + tile('point group', res.info.geometric_crystal_class) + tile('Pearson', res.ds.pearson_symbol) +
    tile('operations', res.ops.length) + tile('Hall', res.hall.hall_symbol) + tile('equiv. sets', groups.length);
  $('sym-msg').textContent = res.ops.length > 1
    ? `Found at tolerance ${fmtTol(res.symprec)} · ${model.atoms.length} atoms in ${groups.length} equivalent set${groups.length > 1 ? 's' : ''}.`
    : `No symmetry beyond P1 at ${fmtTol(res.symprec)}. Raise the tolerance to accept small distortions.`;
  $('wy-table').innerHTML = groups.map((g, k) =>
    `<div class="wy-row" data-k="${k}"><i style="background:${orbitColor(k)}"></i><b style="color:${view.colorOf(g.el)}">${g.el}</b>` +
    `<span><span class="mult">${g.indices.length}${g.letter}</span> <span class="muted">site symmetry ${g.site}</span></span><span class="n">${g.indices.length} atom${g.indices.length > 1 ? 's' : ''}</span></div>`).join('');
  $('ops-count').textContent = res.ops.length;
  $('ops-list').innerHTML = res.ops.map((o, i) => `<span>${i + 1}</span><b>${opToString(o)}</b>`).join('');
  chip.hidden = false;
  chip.textContent = (model.symLock ? '🔒 ' : '') + (res.ops.length > 1 ? `${hm} · ${res.ds.number}` : 'P1 · no symmetry');
  chip.classList.toggle('p1', res.ops.length <= 1);
  chip.classList.toggle('locked', model.symLock);
  lockBox.disabled = res.ops.length <= 1;
  if (res.ops.length <= 1 && model.symLock) setLock(false);
  updateLockUI();
}

function setLock(on) {
  if (on && !(model.sym && model.sym.ops.length > 1)) {
    toast(sym?.res ? 'No symmetry found at this tolerance, so there is nothing to lock.' : 'Symmetry is still being analyzed…');
    if (!sym) runSym();
    on = false;
  }
  model.symLock = on;
  updateLockUI();
  if (sym?.res) renderSym();
}
function updateLockUI() {
  const on = model.symLock && !!model.sym;
  $('sym-lock').checked = model.symLock;
  $('btn-lock').classList.toggle('active', model.symLock);
  const banner = $('lock-banner');
  banner.hidden = !on;
  if (on && sym?.res) $('lock-banner-text').textContent = `Symmetry lock on (${prettyHM(sym.res.info.hm_short)}, ${model.sym.ops.length} operations): edits move all equivalent atoms.`;
  $('st-sym').classList.toggle('locked', on);
}
on('sym-lock', 'change', e => setLock(e.target.checked));
on('lock-off', 'click', () => setLock(false));
on('btn-lock', 'click', () => setLock(!model.symLock));
on('st-sym', 'click', () => { setTab('cell'); $('card-sg').classList.remove('collapsed'); $('card-sg').scrollIntoView({ block: 'start' }); });
on('sym-run', 'click', () => runSym(true));
on('sym-live', 'change', e => { if (e.target.checked) scheduleSym(0); });
on('sym-tol', 'input', e => { $('o-sym-tol').textContent = fmtTol(symTol()); });
on('sym-tol', 'change', () => runSym(true));
$('o-sym-tol').textContent = fmtTol(symTol());
on('sym-color', 'change', () => applyOrbitColors());
on('wy-table', 'click', e => {
  const row = e.target.closest('.wy-row'); if (!row || !sym?.groups) return;
  const g = sym.groups[+row.dataset.k];
  model.select(g.indices.map(i => model.atoms[i].id), e.shiftKey ? 'add' : 'set');
});
on('sym-sel-eq', 'click', () => {
  if (!model.selection.length) return toast('Select an atom first');
  if (!model.sym) return toast('Run the symmetry analysis first');
  model.select(model.orbitIds(model.selection));
});

const showSymz = (html, err = false) => { const b = $('symz-msg'); b.hidden = false; b.classList.toggle('err', err); b.innerHTML = html; };
on('symz-run', 'click', async () => {
  await runSym(true);
  if (!sym?.res || sym.res.ops.length <= 1) return showSymz('No symmetry found at this tolerance, so there is nothing to enforce. Raise the tolerance and try again.', true);
  const { res } = sym, tol = symTol();
  const p0 = paramsFromLattice(model.lattice);
  const L2 = $('symz-lattice').checked ? symmetrizeLattice(model.lattice, res.ops.map(o => o.R)) : model.lattice;
  const r = symmetrizePositions(model.atoms, L2, res.ops, Math.min(0.6, Math.max(0.2, 10 * tol)));
  if (r.unmatched) return showSymz(`${r.unmatched} operation images found no partner atom, so the structure was left unchanged. Try a larger tolerance.`, true);
  model.applySymmetrized(L2, r.positions);
  const p1 = paramsFromLattice(L2);
  const dl = Math.max(Math.abs(p1.a - p0.a), Math.abs(p1.b - p0.b), Math.abs(p1.c - p0.c));
  const da = Math.max(Math.abs(p1.alpha - p0.alpha), Math.abs(p1.beta - p0.beta), Math.abs(p1.gamma - p0.gamma));
  let chk = null;
  try { chk = await analyzeStructure(model.toStructure(), Math.max(1e-5, tol / 50)); } catch { /* ignore */ }
  const ok = chk && chk.ds.number === res.ds.number;
  showSymz(`<b>${prettyHM(res.info.hm_short)}</b> (No. ${res.ds.number}) enforced.<br>Largest atom shift <b>${fmt(r.maxShift, 4)} Å</b>` +
    ($('symz-lattice').checked ? ` · cell edges moved ≤ ${fmt(dl, 4)} Å, angles ≤ ${fmt(da, 3)}°` : '') +
    `<br>${ok ? `Verified: still ${prettyHM(chk.info.hm_short)} at ${fmtTol(chk.symprec)}.` : '⚠ Could not verify at a tight tolerance; check the result.'}`, !ok);
  runSym(true);
});
async function standardize(which) {
  await runSym(true);
  if (!sym?.res) return showSymz('Symmetry analysis failed, so no standard cell can be built.', true);
  const cell = standardCells(sym.res)[which];
  if (model.momentCount()) toast('Magnetic moments are not carried into a standardized cell.', 6500);
  model.replaceStructure(cell);
  view.fit();
  showSymz(`Replaced by the standard <b>${which}</b> cell of ${prettyHM(sym.res.info.hm_short)}: ${cell.atoms.length} atoms. Per-atom colours were reset. Undo restores the original.`);
  runSym(true);
}
on('std-conv', 'click', () => standardize('conventional'));
on('std-prim', 'click', () => standardize('primitive'));

// ------------------------------------------------------------------ BUILD: surface slab
let slabSA = null, slabTerm = 0, slabKey = '', slabTimer = 0, lastOrientKey = '';
/** Draw the (hkl) planes, the termination cut and the normal; turn the view when the plane (or tab) changes. */
let buildPane = 'slab';
function drawPlane(forceOrient = false) {
  if (currentTab !== 'build' || buildPane !== 'slab' || !slabSA || !$('sl-show').checked) { view.setPlaneOverlay(null); return; }
  const ov = planeOverlay(model.lattice, slabSA, slabTerm);
  const hk = slabSA.sb.hkl.join(' ');
  ov.label = `(${hk})`; ov.normalLabel = `normal [${hk}]`;
  view.setPlaneOverlay(ov);
  const key = slabSA.sb.hkl.join(',') + '|' + (activeDoc?.id ?? 0);
  if ($('sl-orient').checked && (forceOrient || key !== lastOrientKey)) { lastOrientKey = key; view.orientToNormal(ov.normal, ov.inPlane); }
}
on('sl-show', 'change', () => drawPlane());
on('sl-orient-now', 'click', () => drawPlane(true));
const slabHKL = () => ['sl-h', 'sl-k', 'sl-l'].map(id => Math.round(num(id)));
const subscripts = f => f.replace(/(\d+)/g, '<sub>$1</sub>');
function scheduleSlab(delay = 120) { clearTimeout(slabTimer); slabTimer = setTimeout(refreshSlab, delay); }

function slabOptions() {
  const mode = $('sl-mode').value, v = num('sl-n');
  return {
    s: slabTerm,
    ...(mode === 'thick' ? { thickness: v } : { layers: v }),
    symmetric: $('sl-sym').checked,
    vacuum: Math.max(0, num('sl-vac') || 0),
    position: $('sl-pos').value,
    repeat: [num('sl-nx') || 1, num('sl-ny') || 1],
    freezeBottom: num('sl-fb') || 0, freezeTop: num('sl-ft') || 0,
  };
}
function refreshSlab() {
  if (currentTab !== 'build') return;
  const info = $('sl-info'), terms = $('sl-terms'), res = $('sl-result');
  const hkl = slabHKL();
  $('sl-build').disabled = true;
  if (hkl.some(x => !Number.isFinite(x)) || hkl.every(x => x === 0)) { slabSA = null; view.setPlaneOverlay(null); info.className = 'preview-box err'; info.textContent = 'Enter three integers (h k l), not all zero.'; terms.innerHTML = ''; res.textContent = ''; return; }
  if (!model.atoms.length) { slabSA = null; view.setPlaneOverlay(null); info.className = 'preview-box err'; info.textContent = 'This tab has no atoms to cut.'; terms.innerHTML = ''; res.textContent = ''; return; }
  const tol = Math.max(0.01, num('sl-tol') || 0.2);
  try { slabSA = analyzeSurface(model.toStructure(), hkl, tol, view.nb); }
  catch (err) { slabSA = null; view.setPlaneOverlay(null); info.className = 'preview-box err'; info.textContent = err.message; terms.innerHTML = ''; res.textContent = ''; return; }
  const sa = slabSA, p = paramsFromLattice([sa.fr.u, sa.fr.v, [0, 0, 1]]);
  info.className = 'preview-box';
  info.innerHTML = `<div class="sc-stats"><div class="stat hot"><span class="k">plane</span><span class="v">(${sa.sb.hkl.join(' ')})</span></div>` +
    `<div class="stat"><span class="k">spacing d</span><span class="v">${fmt(sa.d, 3)}<small>Å</small></span></div>` +
    `<div class="stat"><span class="k">layers / period</span><span class="v">${sa.K}</span></div></div>` +
    `<div class="sc-ang"><span>a′ <b>${fmt(p.a, 3)}</b></span><span>b′ <b>${fmt(p.b, 3)}</b></span><span>γ <b>${fmt(p.gamma, 1)}°</b></span></div>` +
    `<div class="sc-note">Surface cell area ${fmt(sa.area, 2)} Å². Layer tolerance ${fmt(tol, 2)} Å.</div>`;

  // default termination: fewest broken bonds per area, else the widest gap; keep the user's pick while inputs are unchanged
  const key = [sa.sb.hkl.join(','), tol, model.atoms.length, model.rev].join('|');
  if (key !== slabKey) {
    slabKey = key;
    const have = sa.terminations.every(t => t.broken != null);
    slabTerm = sa.terminations.reduce((best, t, i, arr) => {
      const b = arr[best];
      const better = have ? (t.broken < b.broken - 1e-9 || (Math.abs(t.broken - b.broken) < 1e-9 && t.gap > b.gap)) : t.gap > b.gap;
      return better ? i : best;
    }, 0);
  }
  const have = sa.terminations.every(t => t.broken != null);
  const bestBroken = have ? Math.min(...sa.terminations.map(t => t.broken)) : null;
  terms.innerHTML = sa.terminations.map((t, i) =>
    `<div class="sl-term ${i === slabTerm ? 'active' : ''}" data-i="${i}"><input type="radio" name="sl-term" ${i === slabTerm ? 'checked' : ''}>` +
    `<span class="fm">${subscripts(t.bottom)}<small>at the bottom${t.top !== t.bottom ? ` · top ${t.top}` : ''}</small></span>` +
    `<span class="meta">${have && t.broken === bestBroken ? '<span class="star">★ </span>' : ''}gap ${fmt(t.gap, 2)} Å${have ? `<br>${fmt(t.broken, t.broken % 1 ? 1 : 0)} bonds/cell · ${fmt(t.broken / sa.area, 3)} /Å²` : ''}</span></div>`).join('');
  $('sl-n-note').textContent = $('sl-mode').value === 'thick'
    ? `≈ ${layersForThickness(sa, slabTerm, num('sl-n') || 0)} layers`
    : `≈ ${fmt(layersToSpan(sa, slabTerm, Math.max(1, Math.round(num('sl-n') || 1))), 1)} Å`;
  updateSlabResult();
  drawPlane();
}
function layersToSpan(sa, s, n) {
  const h = m => ({ lo: sa.clusters[m % sa.K].lo + Math.floor(m / sa.K) * sa.d, hi: sa.clusters[m % sa.K].hi + Math.floor(m / sa.K) * sa.d });
  return h(s + n - 1).hi - h(s).lo;
}
function updateSlabResult() {
  const res = $('sl-result');
  if (!slabSA) return;
  try {
    const r = buildSlab(slabSA, slabOptions());
    const i = r.info, big = i.count > 5000;
    res.className = 'preview-box' + (big ? ' err' : '');
    res.innerHTML = `<b>${subscripts(i.formula)}</b> · ${i.count} atoms · ${i.layers} layers<br>slab ${fmt(i.span, 2)} Å thick · cell c = ${fmt(i.cLength, 2)} Å<br>bottom <b>${subscripts(i.bottom)}</b> → top <b>${subscripts(i.top)}</b>` +
      (i.frozen ? `<br>${i.frozen} atoms frozen (F F F)` : '') + (big ? '<br>⚠ More than 5,000 atoms.' : '');
    $('sl-build').disabled = false;
  } catch (err) { res.className = 'preview-box err'; res.textContent = err.message; $('sl-build').disabled = true; }
}
on('sl-terms', 'click', e => {
  const row = e.target.closest('.sl-term'); if (!row) return;
  slabTerm = +row.dataset.i;
  document.querySelectorAll('#sl-terms .sl-term').forEach((r, i) => { r.classList.toggle('active', i === slabTerm); r.querySelector('input').checked = i === slabTerm; });
  $('sl-n-note').textContent = '';
  refreshSlab();
});
on('sl-chips', 'click', e => {
  const v = e.target.dataset.hkl; if (!v) return;
  const [h, k, l] = v.split(',');
  $('sl-h').value = h; $('sl-k').value = k; $('sl-l').value = l;
  refreshSlab();
});
['sl-h', 'sl-k', 'sl-l', 'sl-tol', 'sl-mode', 'sl-n', 'sl-sym', 'sl-vac', 'sl-pos', 'sl-nx', 'sl-ny', 'sl-fb', 'sl-ft'].forEach(id => {
  on(id, 'change', () => scheduleSlab(0));
  on(id, 'input', () => scheduleSlab(250));
});
on('sl-mode', 'change', () => { $('sl-n').value = $('sl-mode').value === 'thick' ? '15' : '6'; scheduleSlab(0); });
on('sl-build', 'click', () => {
  if (!slabSA) return;
  try {
    const r = buildSlab(slabSA, slabOptions());
    const [h, k, l] = slabSA.sb.hkl;
    const base = (activeDoc?.name || 'structure').replace(/\.[^.]*$/, '');
    r.structure.title = `${base} (${h}${k}${l}) slab`;
    openDoc({ structure: r.structure }, `${base} (${h}${k}${l}) slab`, { settings: structuredClone(S()), dirty: true });
    view.viewAlong(0, 1);
    setTab('edit');
    toast(`Built ${r.info.formula} slab: ${r.info.count} atoms, c = ${fmt(r.info.cLength, 1)} Å`);
  } catch (err) { toast(err.message, 6000); }
});
// keep the builder in step with the tab it will cut
model.addEventListener('change', () => { if (currentTab === 'build') scheduleSlab(200); });
view.addEventListener('rebuilt', () => { if (currentTab === 'build') scheduleSlab(200); });


// ------------------------------------------------------------------ BUILD: interface (stack two slabs)
on('bd-seg', 'click', e => {
  const k = e.target.dataset.bd; if (!k) return;
  buildPane = k;
  document.querySelectorAll('#bd-seg button').forEach(b => b.classList.toggle('active', b.dataset.bd === k));
  $('bd-slab').hidden = k !== 'slab'; $('bd-iface').hidden = k !== 'iface';
  if (k === 'slab') refreshSlab(); else { view.setPlaneOverlay(null); fillIfaceSelectors(); refreshIface(); }
});
let ifMatches = [], ifSel = -1, ifMode = 'find', ifTimer = 0;
const docSlab = doc => {
  const st = doc === activeDoc ? model.toStructure() : doc.state;
  return { lattice: st.lattice, atoms: st.atoms.map(a => ({ el: a.el, f: a.f, sd: a.sd })) };
};
const docById = id => docs.find(d => String(d.id) === String(id));
function fillIfaceSelectors() {
  const keep = { a: $('if-a').value, b: $('if-b').value };
  for (const id of ['if-a', 'if-b']) {
    const sel = $(id); sel.innerHTML = '';
    docs.forEach(d => { const o = document.createElement('option'); o.value = d.id; o.textContent = d.name; sel.appendChild(o); });
  }
  const has = v => docs.some(d => String(d.id) === String(v));
  $('if-a').value = has(keep.a) ? keep.a : (docs[0]?.id ?? '');
  $('if-b').value = has(keep.b) ? keep.b : (docs[1] ?? docs[0])?.id ?? '';
}
const formulaText = atoms => { const c = {}; atoms.forEach(a => { c[a.el] = (c[a.el] || 0) + 1; }); return Object.entries(c).map(([e, n]) => e + (n > 1 ? n : '')).join(''); };
function slabLine(doc) {
  const st = docSlab(doc), g = slab2D(st);
  const a = Math.hypot(...g.basis[0]), b = Math.hypot(...g.basis[1]);
  const ang = Math.acos((g.basis[0][0] * g.basis[1][0] + g.basis[0][1] * g.basis[1][1]) / (a * b)) * 180 / Math.PI;
  return `<b>${doc.name}</b> · ${formulaText(st.atoms)} · ${st.atoms.length} atoms<br>cell ${fmt(a, 3)} × ${fmt(b, 3)} Å, γ ${fmt(ang, 1)}° · ${fmt(g.zmax - g.zmin, 2)} Å thick`;
}
function ifaceSpec() {
  const mode = ifMode;
  const base = {
    shareA: (+$('if-share').value) / 100, vacuum: Math.max(0, num('if-vac') || 0),
    shift: [num('if-sa') || 0, num('if-sb') || 0],
    ...($('if-auto').checked ? { minDistance: Math.max(0.5, num('if-mind') || 2.2) } : { gap: Number.isFinite(num('if-gap')) ? num('if-gap') : 2.2 }),
  };
  if (mode === 'find') {
    const m = ifMatches[ifSel]; if (!m) return null;
    return { ...base, MA: m.MA, MB: m.MB, theta: m.theta };
  }
  const iv = id => Math.max(1, Math.round(num(id) || 1));
  return { ...base, MA: [[iv('if-ma1'), 0], [0, iv('if-ma2')]], MB: [[iv('if-mb1'), 0], [0, iv('if-mb2')]], theta: num('if-theta') || 0 };
}
function scheduleIface(d = 150) { clearTimeout(ifTimer); ifTimer = setTimeout(refreshIface, d); }
function refreshIface() {
  if (currentTab !== 'build' || buildPane !== 'iface') return;
  const A = docById($('if-a').value), B = docById($('if-b').value);
  const info = $('if-info'), res = $('if-result');
  $('if-build').disabled = true;
  if (!A || !B) { info.className = 'preview-box err'; info.textContent = 'Open at least one structure (two slabs to stack).'; res.textContent = ''; return; }
  info.className = 'preview-box'; info.innerHTML = '↓ bottom<br>' + slabLine(A) + '<br><br>↑ top<br>' + slabLine(B);
  const spec = ifaceSpec();
  if (!spec) { res.className = 'preview-box'; res.innerHTML = '<span class="muted">Press <b>Find matches</b> and pick one, or switch to Manual.</span>'; return; }
  try {
    const r = buildInterface(docSlab(A), docSlab(B), spec);
    const i = r.info, pct = e => `${fmt(e[0] * 100, 2)}% / ${fmt(e[1] * 100, 2)}%`;
    const big = i.atoms > 5000;
    res.className = 'preview-box' + (big ? ' err' : '');
    res.innerHTML = `<b>${i.atoms}</b> atoms (${i.nA} + ${i.nB}) · cell ${fmt(i.cell[0], 3)} × ${fmt(i.cell[1], 3)} Å, γ ${fmt(i.cell[2], 1)}°<br>` +
      `strain: bottom <b>${pct(i.strainA)}</b> · top <b>${pct(i.strainB)}</b><br>` +
      `gap <b>${fmt(i.gap, 2)} Å</b> · shortest bottom–top distance <b>${fmt(i.minDistance, 2)} Å</b><br>` +
      `c = ${fmt(i.cLength, 2)} Å${i.periodic ? ' (periodic stack)' : ''}` + (big ? '<br>⚠ More than 5,000 atoms.' : '');
    $('if-build').disabled = false;
  } catch (err) { res.className = 'preview-box err'; res.textContent = err.message; }
}
function renderMatches() {
  const box = $('if-matches');
  if (!ifMatches.length) { box.innerHTML = '<div class="muted">No match within these limits. Raise the strain or the cell size, or use Manual.</div>'; return; }
  box.innerHTML = ifMatches.map((m, i) =>
    `<div class="sl-term ${i === ifSel ? 'active' : ''}" data-i="${i}"><input type="radio" name="if-match" ${i === ifSel ? 'checked' : ''}>` +
    `<span class="fm">${fmt(m.strain * 100, 2)}% strain<small>rotate top ${fmt(m.theta, 1)}°${m.alts && m.alts.length ? ` (also ${m.alts.map(t => fmt(t, 0) + '°').join(', ')})` : ''}</small></span>` +
    `<span class="meta">bottom ×${m.detA} · top ×${m.detB}<br>${m.atoms} atoms · ${fmt(m.area, 1)} Å²</span></div>`).join('');
}
on('if-find-btn', 'click', () => {
  const A = docById($('if-a').value), B = docById($('if-b').value);
  if (!A || !B) return;
  const t0 = performance.now();
  ifMatches = findMatches(slab2D(docSlab(A)), slab2D(docSlab(B)), {
    maxStrain: Math.max(0.1, num('if-tol') || 3) / 100, maxDet: Math.max(1, Math.round(num('if-det') || 6)), maxAtoms: Math.max(10, num('if-atoms') || 500),
  });
  ifSel = ifMatches.length ? 0 : -1;
  renderMatches(); refreshIface();
  toast(`${ifMatches.length} match${ifMatches.length === 1 ? '' : 'es'} in ${Math.round(performance.now() - t0)} ms`);
});
on('if-matches', 'click', e => { const row = e.target.closest('.sl-term'); if (!row) return; ifSel = +row.dataset.i; renderMatches(); refreshIface(); });
on('if-mode', 'click', e => {
  const m = e.target.dataset.im; if (!m) return;
  ifMode = m;
  document.querySelectorAll('#if-mode button').forEach(b => b.classList.toggle('active', b.dataset.im === m));
  $('if-find').hidden = m !== 'find'; $('if-manual').hidden = m !== 'manual';
  refreshIface();
});
on('if-share', 'input', e => { $('o-if-share').textContent = e.target.value + '%'; scheduleIface(); });
['if-a', 'if-b'].forEach(id => on(id, 'change', () => { ifMatches = []; ifSel = -1; renderMatches(); refreshIface(); }));
['if-gap', 'if-auto', 'if-mind', 'if-vac', 'if-sa', 'if-sb', 'if-ma1', 'if-ma2', 'if-mb1', 'if-mb2', 'if-theta'].forEach(id => { on(id, 'change', () => scheduleIface(0)); on(id, 'input', () => scheduleIface(250)); });
on('if-build', 'click', () => {
  const A = docById($('if-a').value), B = docById($('if-b').value), spec = ifaceSpec();
  if (!A || !B || !spec) return;
  try {
    const nameA = A.name.replace(/\.[^.]*$/, ''), nameB = B.name.replace(/\.[^.]*$/, '');
    const title = `${nameA} / ${nameB} interface`;
    const r = buildInterface(docSlab(A), docSlab(B), { ...spec, title });
    const old = docs.find(d => d.kind === 'interface');
    if ($('if-replace').checked && old) {                    // swap the previous result for the new one without asking
      const i = docs.indexOf(old);
      docs.splice(i, 1);
      if (old === activeDoc) activeDoc = null;
    }
    openDoc({ structure: r.structure }, title, { settings: structuredClone(S()), dirty: true });
    activeDoc.kind = 'interface';
    view.viewAlong(0, 1);
    setTab('edit');
    toast(`Built interface: ${r.info.atoms} atoms, gap ${fmt(r.info.gap, 2)} Å, c = ${fmt(r.info.cLength, 1)} Å`);
  } catch (err) { toast(err.message, 6000); }
});
// keep the pickers in step with the open tabs
model.addEventListener('history', () => { if (buildPane === 'iface' && currentTab === 'build') scheduleIface(300); });
// ------------------------------------------------------------------ VIEWS panel (look along [uvw] / (hkl))
const mil = v => v.map(x => (x < 0 ? Math.abs(x) + '̅' : String(x))).join('');
const VIEW_PRESETS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1], [1, -1, 0], [1, 0, -1], [0, 1, -1], [-1, 1, 1], [1, -1, 1]];
let vpMode = 'dir';
function buildViewsGrid() {
  const g = $('vp-grid'); g.innerHTML = '';
  for (const v of VIEW_PRESETS) {
    const b = document.createElement('button');
    b.textContent = vpMode === 'dir' ? `[${mil(v)}]` : `(${mil(v)})`;
    b.title = vpMode === 'dir' ? `Look along the direction [${v.join(' ')}]` : `Look along the normal of the plane (${v.join(' ')})`;
    b.onclick = e => goView(v, e);
    g.appendChild(b);
  }
}
function goView(v, e) {
  let cart;
  if (vpMode === 'dir') cart = fracToCart(v, model.lattice);
  else { const Li = model.Linv; cart = [0, 1, 2].map(k => v[0] * Li[k][0] + v[1] * Li[k][1] + v[2] * Li[k][2]); }
  if (!(norm(cart) > 1e-9)) return toast('Enter three numbers that are not all zero');
  view.viewAlongVector(cart, sign(e));
  [$('vp-u').value, $('vp-v').value, $('vp-w').value] = v.map(x => formatValue(x));
}
function setViewsOpen(open) {
  $('vp-body').hidden = !open; $('vp-caret').textContent = open ? '▾' : '▸';
  store.set('viewsOpen', open);
}
on('vp-head', 'click', () => setViewsOpen($('vp-body').hidden));
on('vp-mode', 'click', e => {
  const m = e.target.dataset.vm; if (!m) return;
  vpMode = m;
  document.querySelectorAll('#vp-mode button').forEach(b => b.classList.toggle('active', b.dataset.vm === m));
  buildViewsGrid();
});
const goCustom = e => {
  const v = ['vp-u', 'vp-v', 'vp-w'].map(num);
  if (v.some(Number.isNaN)) return toast('Enter three numbers (maths allowed, e.g. 1/2)');
  goView(v, e);
};
on('vp-go', 'click', goCustom);
['vp-u', 'vp-v', 'vp-w'].forEach(id => on(id, 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); goCustom(e); } }));
buildViewsGrid(); setViewsOpen(!!store.get('viewsOpen', false));

// ------------------------------------------------------------------ 2D PROJECTION (split screen, ball-and-colour dots)
const pjCanvas = () => $('pj-canvas');
function pjInfo() {
  const m = new Map();
  for (const o of view.instances) if (!m.has(o.idx)) m.set(o.idx, { r: o.r, color: o.color, alpha: o.opacity });
  return m;
}
function pjSize() { const c = pjCanvas(); return [c.clientWidth || 400, c.clientHeight || 400]; }
/** Choose a zoom that shows about three projected cells (or the whole structure) and recentre. */
function pjFit() {
  pj.pan = [0, 0];
  const [W, H] = pjSize(), info = pjInfo();
  const r0 = buildProjection(model.toStructure(), view.cameraBasis(), i => info.get(i) || null, [0.1, 0.1]);
  const span = r0.cell ? 3.2 * Math.max(Math.hypot(...r0.cell.P), Math.hypot(...r0.cell.Q)) : 2.4 * view.boundsRadius().R;
  pj.scale = Math.max(2, Math.min(W, H) / Math.max(span, 1));
}
function schedulePj() { if (pj.open && !pj.raf) pj.raf = requestAnimationFrame(() => { pj.raf = 0; drawProjection(); }); }
/** Paint the dots onto a canvas context (k = pixel scale for exports). Overlay-free, so exports stay clean. */
function paintProjection(ctx, W, H, k, items, cx, cy, scale, bg) {
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W * k, H * k);
  ctx.lineWidth = k; ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  for (const it of items) {
    const x = (W / 2 + (it.x - cx) * scale) * k, y = (H / 2 - (it.y - cy) * scale) * k, r = it.r * scale * k;
    if (x < -r || y < -r || x > W * k + r || y > H * k + r) continue;
    ctx.globalAlpha = it.alpha;
    ctx.fillStyle = it.color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
/** The last two atoms picked with the Measure tool (path mode), as 2D points in the projection plane. */
function pjMeasure(basis) {
  if (tools.mode !== 'measure' || mMode !== 'path') return null;
  const pos = mPositions();
  if (pos.length < 2) return null;
  const a = pos[pos.length - 2], b = pos[pos.length - 1];
  const P = r => [dot(r, basis.right), dot(r, basis.up)];
  const pa = P(a), pb = P(b);
  const byKey = new Map(view.instances.map(o => [o.id + '|' + o.t.join(','), o.r]));
  const rad = k => byKey.get(mItems[k].id + '|' + mItems[k].t.join(',')) ?? 0.5;
  return { pa, pb, ra: rad(mItems.length - 2), rb: rad(mItems.length - 1), d: Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) };
}
function drawProjection() {
  if (!pj.open) return;
  const cv = pjCanvas(), [W, H] = pjSize(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const info = pjInfo(), bg = S().bg, basis = view.cameraBasis();
  const half = [W / (2 * pj.scale) + Math.abs(pj.pan[0]), H / (2 * pj.scale) + Math.abs(pj.pan[1])];
  const res = buildProjection(model.toStructure(), basis, i => info.get(i) || null, half);
  const cx = res.centre[0] + pj.pan[0], cy = res.centre[1] + pj.pan[1];
  pj.last = { items: res.items, centre: [cx, cy], zone: res.zone };
  paintProjection(ctx, W, H, 1, res.items, cx, cy, pj.scale, bg);

  // the distance picked in the 3D view, as it appears in this projection (one number)
  const m = pjMeasure(basis);
  if (m) {
    const X = p => W / 2 + (p[0] - cx) * pj.scale, Y = p => H / 2 - (p[1] - cy) * pj.scale;
    ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(X(m.pa), Y(m.pa)); ctx.lineTo(X(m.pb), Y(m.pb)); ctx.stroke();
    for (const [p, r] of [[m.pa, m.ra], [m.pb, m.rb]]) { ctx.beginPath(); ctx.arc(X(p), Y(p), r * pj.scale + 3, 0, Math.PI * 2); ctx.stroke(); }
    const text = fmt(m.d, 3), mx = (X(m.pa) + X(m.pb)) / 2, my = (Y(m.pa) + Y(m.pb)) / 2;
    ctx.font = '700 14px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(8,12,16,0.92)'; ctx.beginPath(); ctx.roundRect(mx - w / 2, my - 11 - 14, w, 22, 11); ctx.fill();
    ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#00e5ff'; ctx.fillText(text, mx, my - 14);
  }
  $('pj-zone').textContent = res.zone ? `· along [${mil(res.zone.t)}]` : '· general direction (finite block)';
}
function pjSetOpen(on) {
  pj.open = on;
  $('proj-pane').hidden = !on; $('proj-split').hidden = !on;
  $('vb-proj2d').classList.toggle('active', on);
  window.blochHost?.setProjection?.(on);
  if (on) requestAnimationFrame(() => { pjFit(); schedulePj(); });
}
on('vb-proj2d', 'click', () => pjSetOpen(!pj.open));
on('pj-close', 'click', () => pjSetOpen(false));
view.addEventListener('rendered', schedulePj);
new ResizeObserver(() => schedulePj()).observe(document.querySelector('.pj-body'));

// zoom, pan and fit
on('pj-canvas', 'wheel', e => {
  e.preventDefault();
  const [W, H] = pjSize(), r = pjCanvas().getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  const s0 = pj.scale, s1 = Math.max(1, Math.min(400, s0 * Math.exp(-e.deltaY * 0.0015)));
  pj.pan[0] += (mx - W / 2) * (1 / s0 - 1 / s1);
  pj.pan[1] -= (my - H / 2) * (1 / s0 - 1 / s1);
  pj.scale = s1; schedulePj();
}, { passive: false });
on('pj-canvas', 'pointerdown', e => {
  const cv = pjCanvas(); cv.setPointerCapture(e.pointerId); cv.classList.add('dragging');
  let lx = e.clientX, ly = e.clientY;
  const move = ev => { pj.pan[0] -= (ev.clientX - lx) / pj.scale; pj.pan[1] += (ev.clientY - ly) / pj.scale; lx = ev.clientX; ly = ev.clientY; schedulePj(); };
  const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.classList.remove('dragging'); };
  cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
});
on('pj-canvas', 'dblclick', () => { pjFit(); schedulePj(); });
// resize the split
on('proj-split', 'pointerdown', e => {
  const stage = $('stage'), sp = $('proj-split'); sp.setPointerCapture(e.pointerId);
  const move = ev => {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(260, Math.min(rect.width * 0.7, rect.right - ev.clientX));
    stage.style.setProperty('--pj-w', w + 'px');
  };
  const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); };
  sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
});
// export
const pjName = ext => `${slug()}_projection${pj.last?.zone ? '_' + mil(pj.last.zone.t) : ''}.${ext}`;
on('pj-png', 'click', () => {
  if (!pj.last) return;
  const [W, H] = pjSize(), k = 2, out = document.createElement('canvas');
  out.width = W * k; out.height = H * k;
  paintProjection(out.getContext('2d'), W, H, k, pj.last.items, pj.last.centre[0], pj.last.centre[1], pj.scale, S().bg);
  out.toBlob(b => download(b, pjName('png')), 'image/png');
});
on('pj-svg', 'click', () => {
  if (!pj.last) return;
  const [W, H] = pjSize();
  download(new Blob([projectionSVG(pj.last.items, pj.last.centre, Math.round(W), Math.round(H), pj.scale, S().bg, '#000000')], { type: 'image/svg+xml' }), pjName('svg'));
});

// ------------------------------------------------------------------ status bar
tools.addEventListener('hover', e => {
  const I = e.detail;
  if (!I) { $('st-hover').textContent = 'Hover an atom for details'; return; }
  const a = model.atoms[I.idx];
  const c = model.cart(a);
  $('st-hover').textContent = `${a.el}${I.idx + 1}   frac (${fmt(a.f[0])}, ${fmt(a.f[1])}, ${fmt(a.f[2])})   cart (${fmt(c[0], 3)}, ${fmt(c[1], 3)}, ${fmt(c[2], 3)}) Å`
    + (a.mag ? `   moment (${a.mag.map(x => fmt(x, 3)).join(', ')}) µB   |m| = ${fmt(norm(a.mag), 3)}` : '');
});
function statusInfo() {
  const p = model.latticeParams();
  $('st-info').textContent = `${model.formula()} · ${model.atoms.length} atoms · V = ${fmt(volume(model.lattice), 2)} Å³ · a ${fmt(p.a, 3)} b ${fmt(p.b, 3)} c ${fmt(p.c, 3)} · α ${fmt(p.alpha, 2)} β ${fmt(p.beta, 2)} γ ${fmt(p.gamma, 2)}`;
}

// ------------------------------------------------------------------ LOOK: selected atoms
const SWATCHES = ['#ff5d5d', '#ff9f43', '#ffd166', '#4ddc78', '#2ec4b6', '#5da8ff', '#8e7dff', '#ff7eb6', '#ffffff', '#9aa3b2', '#3a3f4a'];
$('ss-swatches').innerHTML = SWATCHES.map(c => `<button data-c="${c}" style="background:${c}" title="${c}"></button>`).join('');
let styleSession = false;          // continuous slider/picker drags are one undo step
function applyStyle(patch, live) {
  const ids = model.selection; if (!ids.length) return;
  model.setStyle(ids, patch, live && styleSession);
  if (live) styleSession = true;
}
const endStyleSession = () => { styleSession = false; };
on('ss-color', 'input', e => applyStyle({ color: e.target.value }, true));
on('ss-color', 'change', endStyleSession);
on('ss-color-clear', 'click', () => applyStyle({ color: null }, false));
on('ss-swatches', 'click', e => { if (e.target.dataset.c) applyStyle({ color: e.target.dataset.c }, false); });
on('ss-scale', 'input', e => { const v = +e.target.value; $('o-ss-scale').textContent = v.toFixed(2); applyStyle({ scale: v === 1 ? null : v }, true); });
on('ss-scale', 'change', endStyleSession);
on('ss-opacity', 'input', e => { const v = +e.target.value; $('o-ss-opacity').textContent = v.toFixed(2); applyStyle({ opacity: v === 1 ? null : v }, true); });
on('ss-opacity', 'change', endStyleSession);
on('ss-reset', 'click', () => applyStyle({ color: null, scale: null, opacity: null }, false));
on('ss-reset-all', 'click', () => model.setStyle(model.atoms.map(a => a.id), { color: null, scale: null, opacity: null }));
function syncSelStyle() {
  const atoms = model.selectedAtoms;
  $('ss-count').textContent = atoms.length;
  $('card-selstyle').classList.toggle('disabled', !atoms.length);
  if (!atoms.length) { $('ss-hint').textContent = 'Select atoms in the 3D view, then change their colour, size or opacity here. Everything is undoable.'; return; }
  const a = atoms[0];
  const mixed = atoms.some(b => view.atomColor(b) !== view.atomColor(a));
  if (document.activeElement !== $('ss-color')) $('ss-color').value = view.atomColor(a);
  $('ss-hint').textContent = mixed ? 'Mixed colours in the selection; showing the first atom. Any change applies to all selected.' : `${atoms.length} atom${atoms.length > 1 ? 's' : ''} selected. Changes apply to all of them.`;
  if (document.activeElement !== $('ss-scale')) { $('ss-scale').value = a.style?.scale ?? 1; $('o-ss-scale').textContent = (a.style?.scale ?? 1).toFixed(2); }
  if (document.activeElement !== $('ss-opacity')) { $('ss-opacity').value = a.style?.opacity ?? 1; $('o-ss-opacity').textContent = (a.style?.opacity ?? 1).toFixed(2); }
}

// ------------------------------------------------------------------ LOOK: presets, shading, atoms, scene
document.querySelectorAll('[data-look]').forEach(b => b.onclick = () => look(LOOKS[b.dataset.look]));
document.querySelectorAll('[data-shade]').forEach(b => b.onclick = () => look({ shading: b.dataset.shade }));
const slider = (id, key, d, post) => {
  on(id, 'input', e => { const v = +e.target.value; $('o-' + id).textContent = v.toFixed(d); look({ [key]: v }); post?.(); });
};
slider('l-shine', 'shininess', 0); slider('l-spec', 'specular', 2); slider('l-metal', 'metalness', 2);
slider('l-outw', 'outlineWidth', 3); slider('l-amb', 'ambient', 2); slider('l-key', 'keyLight', 2);
on('l-outline', 'change', e => look({ outline: e.target.checked }));
on('l-outc', 'input', e => look({ outlineColor: e.target.value }));
on('l-palette', 'change', e => { look({ palette: e.target.value }); buildElementTable(); elementChips(); });

on('s-atom', 'input', e => { $('o-atom').textContent = (+e.target.value).toFixed(2); look({ atomScale: +e.target.value }); });
on('style-seg', 'click', e => {
  const k = e.target.dataset.style; if (!k) return;
  look({ style: k, ...PRESETS[k] });
});
on('s-cell', 'change', e => look({ showCell: e.target.checked }));
on('s-cellc', 'input', e => look({ cellColor: e.target.value }));
on('s-cellr', 'input', e => { $('o-cellr').textContent = (+e.target.value).toFixed(3); look({ cellRadius: +e.target.value }); });
on('s-labels', 'change', e => view.applySettings({ labels: e.target.value }));
on('s-bg', 'input', e => look({ bg: e.target.value }));
on('s-persp', 'change', e => setPersp(e.target.checked));

function syncLookUI() {
  const s = S();
  const set = (id, v, d) => { $(id).value = v; if (d !== undefined && $('o-' + id)) $('o-' + id).textContent = (+v).toFixed(d); };
  set('l-shine', s.shininess, 0); set('l-spec', s.specular, 2); set('l-metal', s.metalness, 2);
  set('l-outw', s.outlineWidth, 3); set('l-amb', s.ambient, 2); set('l-key', s.keyLight, 2);
  $('l-outline').checked = s.outline; $('l-outc').value = s.outlineColor; $('l-palette').value = s.palette;
  document.querySelectorAll('#shade-seg button').forEach(b => b.classList.toggle('active', b.dataset.shade === s.shading));
  document.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(s.shading); });
  document.querySelectorAll('[data-for-outline]').forEach(el => { el.hidden = !s.outline; });
  set('s-atom', s.atomScale, 2); set('s-aopac', s.atomOpacity ?? 1, 2);
  document.querySelectorAll('#style-seg button').forEach(b => b.classList.toggle('active', b.dataset.style === s.style));
  $('s-frozen').checked = s.showFrozen;
  $('s-cell').checked = s.showCell; $('s-cellc').value = s.cellColor; set('s-cellr', s.cellRadius, 3);
  $('s-labels').value = s.labels; $('s-bg').value = s.bg; $('s-persp').checked = s.perspective;
  $('ml-show').checked = s.magShow !== false;
  set('ml-scale', s.magScale ?? view.magAuto?.scale ?? 1, 2); set('ml-radius', s.magRadius ?? view.magAuto?.radius ?? 0.07, 3);
  $('o-ml-scale').textContent += s.magScale == null ? ' auto' : ''; $('o-ml-radius').textContent += s.magRadius == null ? ' auto' : '';
  $('ml-origin').value = s.magOrigin || 'centre'; $('ml-cmode').value = s.magColorMode || 'uniform';
  $('ml-col').value = s.magColor || '#ff4d4d'; $('ml-negcol').value = s.magNegColor || '#4da3ff'; $('ml-negcol').hidden = (s.magColorMode || 'uniform') !== 'sign';
  syncBgToggle();
  $('s-wrap').checked = s.wrapDisplay; $('s-complete').checked = s.completeBonds;
  // bonds tab
  $('s-bonds').checked = s.showBonds;
  document.querySelectorAll('#bstyle-seg button').forEach(b => b.classList.toggle('active', b.dataset.bstyle === s.bondStyle));
  set('s-bondr', s.bondRadius, 3); set('s-liner', s.lineRadius, 3); set('s-tol', s.bondTol, 2);
  $('b-colmode').value = s.bondColor === 'split' ? 'split' : 'uniform';
  if (s.bondColor !== 'split') $('b-col').value = s.bondColor;
  $('b-col').hidden = s.bondColor === 'split';
}

function buildElementTable() {
  const box = $('el-table'); box.innerHTML = '';
  for (const el of model.elements()) {
    const info = elementInfo(el);
    const row = document.createElement('div'); row.className = 'el-row';
    const col = document.createElement('input'); col.type = 'color'; col.value = view.colorOf(el);
    col.oninput = () => { view.globalColors[el] = col.value; saveColors(); view.rebuild(); elementChips(); renderColorsDialog(); };
    const sym = document.createElement('b'); sym.textContent = el;
    const rad = document.createElement('input'); rad.type = 'number'; rad.step = '0.05'; rad.min = '0.1';
    rad.value = (S().radii[el] ?? (0.3 + 0.7 * info.rcov)).toFixed(2); rad.title = 'Base radius (Å) before the global atom-size scale';
    rad.onchange = () => { S().radii[el] = Math.max(0.05, +rad.value); view.rebuild(); };
    const hide = document.createElement('input'); hide.type = 'checkbox'; hide.checked = !S().hidden.includes(el); hide.title = 'Show ' + el + ' atoms (untick to hide them)';
    hide.onchange = () => { const h = new Set(S().hidden); hide.checked ? h.delete(el) : h.add(el); view.applySettings({ hidden: [...h] }); };
    const pick = document.createElement('button'); pick.textContent = '◎'; pick.title = 'Select all ' + el;
    pick.onclick = e => model.selectElement(el, e.shiftKey ? 'add' : 'set');
    const rst = document.createElement('button'); rst.textContent = '↺'; rst.title = 'Reset colour and radius';
    rst.onclick = () => { delete view.globalColors[el]; saveColors(); delete S().radii[el]; view.rebuild(); buildElementTable(); elementChips(); renderColorsDialog(); };
    row.append(col, sym, rad, hide, pick, rst);
    box.appendChild(row);
  }
}

// ------------------------------------------------------------------ BONDS
let selPair = null;
const pairLabel = key => key.split('-').map(e => `<b style="color:${view.colorOf(e)}">${e}</b>`).join('<span class="muted"> – </span>');
function buildBondTable() {
  const box = $('bond-table'); box.innerHTML = '';
  const present = new Set(model.elements());
  const keys = Object.keys(S().bonds).filter(k => k.split('-').every(e => present.has(e))).sort();
  if (!selPair || !keys.includes(selPair)) selPair = keys[0] ?? null;
  for (const key of keys) {
    const e = S().bonds[key];
    const row = document.createElement('div'); row.className = 'bond-row'; row.dataset.key = key;
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = e.on;
    cb.onclick = ev => ev.stopPropagation();
    cb.onchange = () => { e.on = cb.checked; e.edited = true; view.rebuild(); };
    const lbl = document.createElement('span'); lbl.innerHTML = pairLabel(key);
    const mk = (field, min) => {
      const inp = document.createElement('input'); inp.type = 'number'; inp.step = '0.05'; inp.min = min; inp.value = (e[field] ?? 0).toFixed(2);
      inp.onclick = ev => ev.stopPropagation();
      inp.onchange = () => { e[field] = Math.max(0, +inp.value); if (field === 'max') e.edited = true; view.rebuild(); };
      return inp;
    };
    const n = document.createElement('span'); n.className = 'n';
    row.append(cb, lbl, mk('min', 0), mk('max', 0.3), n);
    row.onclick = () => { selPair = key; markPairRows(); refreshPairDetail(); };
    box.appendChild(row);
  }
  markPairRows(); updateBondCounts(); refreshPairDetail();
}
function markPairRows() { document.querySelectorAll('#bond-table .bond-row').forEach(r => r.classList.toggle('active', r.dataset.key === selPair)); }
function updateBondCounts() {
  document.querySelectorAll('#bond-table .bond-row').forEach(r => {
    const e = S().bonds[r.dataset.key], st = view.pairStats[r.dataset.key];
    r.querySelector('.n').textContent = e?.on && st ? String(Math.round(st.n)) : '–';
    for (const inp of r.querySelectorAll('input[type=number]')) {
      if (document.activeElement === inp) continue;
      inp.value = (inp.parentElement.children[2] === inp ? e.min : e.max).toFixed(2);
    }
  });
}
function refreshPairDetail() {
  const card = $('card-pair');
  card.hidden = !selPair;
  if (!selPair) return;
  const e = S().bonds[selPair];
  $('pair-title').innerHTML = `Pair ${pairLabel(selPair)}`;
  const shells = view.pairShells(selPair);
  $('pair-found').textContent = shells.length
    ? 'Distances in the cell: ' + shells.map(s => `${s.d.toFixed(2)} Å ×${Number.isInteger(s.n) ? s.n : s.n.toFixed(1)}`).join(' · ')
    : 'No neighbours within 1.9× the covalent radii.';
  $('p-style').value = e.style || '';
  if (document.activeElement !== $('p-radius')) $('p-radius').value = e.radius ?? '';
  $('p-colmode').value = e.color == null ? '' : e.color === 'split' ? 'split' : 'custom';
  $('p-col').hidden = !(e.color && e.color !== 'split');
  if (e.color && e.color !== 'split') $('p-col').value = e.color;
}
const pairCfg = () => S().bonds[selPair];
on('p-style', 'change', e => { pairCfg().style = e.target.value || null; view.rebuild(); });
on('p-radius', 'change', e => { const v = parseFloat(e.target.value); pairCfg().radius = Number.isFinite(v) && v > 0 ? v : null; view.rebuild(); });
on('p-colmode', 'change', e => {
  const v = e.target.value;
  pairCfg().color = v === '' ? null : v === 'split' ? 'split' : $('p-col').value;
  view.rebuild(); refreshPairDetail();
});
on('p-col', 'input', e => { pairCfg().color = e.target.value; view.rebuild(); });
on('p-reset', 'click', () => { delete S().bonds[selPair]; view.rebuild(); buildBondTable(); });
on('bond-reset', 'click', () => { S().bonds = {}; view.rebuild(); buildBondTable(); });

on('s-bonds', 'change', e => look({ showBonds: e.target.checked }));
on('bstyle-seg', 'click', e => { if (e.target.dataset.bstyle) look({ bondStyle: e.target.dataset.bstyle }); });
on('s-bondr', 'input', e => look({ bondRadius: +e.target.value }));
on('s-liner', 'input', e => look({ lineRadius: +e.target.value }));
on('s-tol', 'input', e => { look({ bondTol: +e.target.value }); buildBondTable(); });
on('b-colmode', 'change', e => look({ bondColor: e.target.value === 'split' ? 'split' : $('b-col').value }));
on('b-col', 'input', e => look({ bondColor: e.target.value }));
view.addEventListener('tables', () => { buildBondTable(); refreshPolyTable(); });
view.addEventListener('rebuilt', () => { if (currentTab === 'nb') { updateBondCounts(); updatePolyCounts(); } });

// ------------------------------------------------------------------ POLYHEDRA
let selPoly = null;
function polyCfg(el) { return S().poly[el] || (S().poly[el] = { ...POLY_DEFAULT }); }
function refreshPolyTable() {
  const box = $('poly-table'); box.innerHTML = '';
  const els = model.elements();
  if (!selPoly || !els.includes(selPoly)) selPoly = els[0] ?? null;
  for (const el of els) {
    const cfg = polyCfg(el);
    const row = document.createElement('div'); row.className = 'poly-row'; row.dataset.el = el;
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = cfg.on;
    cb.onclick = ev => ev.stopPropagation();
    cb.onchange = () => { cfg.on = cb.checked; selPoly = el; view.rebuild(); refreshPolyTable(); };
    const lbl = document.createElement('b'); lbl.textContent = el; lbl.style.color = view.colorOf(el);
    const n = document.createElement('span'); n.className = 'muted';
    row.append(cb, lbl, n);
    row.onclick = () => { selPoly = el; refreshPolyTable(); };
    box.appendChild(row);
  }
  updatePolyCounts(); refreshPolyDetail();
}
function updatePolyCounts() {
  document.querySelectorAll('#poly-table .poly-row').forEach(r => {
    const el = r.dataset.el, ci = view.coordInfo[el];
    r.classList.toggle('active', el === selPoly);
    r.querySelector('.muted').textContent = ci && ci.cn > 0
      ? `CN ${fmt(ci.cn, 1)} · ` + Object.entries(ci.ligands).map(([l, n]) => `${l}×${fmt(n, 1).replace(/\.0$/, '')}`).join(' ')
      : 'no bonded neighbours';
  });
}
function refreshPolyDetail() {
  const card = $('card-poly');
  card.hidden = !selPoly;
  if (!selPoly) return;
  const cfg = polyCfg(selPoly);
  $('poly-title').innerHTML = `Polyhedra around <b style="color:${view.colorOf(selPoly)}">${selPoly}</b>`;
  $('pl-colmode').value = cfg.color ? 'custom' : 'atom';
  $('pl-col').hidden = !cfg.color; if (cfg.color) $('pl-col').value = cfg.color;
  $('pl-op').value = cfg.opacity; $('o-pl-op').textContent = cfg.opacity.toFixed(2);
  $('pl-faces').checked = cfg.faces; $('pl-edges').checked = cfg.edges;
  $('pl-edgec').value = cfg.edgeColor; $('pl-edgew').value = cfg.edgeWidth; $('o-pl-edgew').textContent = cfg.edgeWidth.toFixed(3);
  const ligs = Object.keys(view.coordInfo[selPoly]?.ligands || {});
  const box = $('pl-ligands'); box.innerHTML = '';
  for (const l of ligs) {
    const c = document.createElement('label'); c.className = 'chip';
    const inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !cfg.ligands || cfg.ligands.includes(l);
    inp.onchange = () => {
      const chosen = ligs.filter(x => (x === l ? inp.checked : !cfg.ligands || cfg.ligands.includes(x)));
      cfg.ligands = chosen.length === ligs.length ? null : chosen;
      view.rebuild();
    };
    c.append(inp, document.createTextNode(' ' + l));
    box.appendChild(c);
  }
}
const pcfg = () => polyCfg(selPoly);
const polyEdit = fn => { fn(pcfg()); view.rebuild(); };
on('pl-colmode', 'change', e => { polyEdit(c => { c.color = e.target.value === 'atom' ? null : $('pl-col').value; }); refreshPolyDetail(); });
on('pl-col', 'input', e => polyEdit(c => { c.color = e.target.value; }));
on('pl-op', 'input', e => { $('o-pl-op').textContent = (+e.target.value).toFixed(2); polyEdit(c => { c.opacity = +e.target.value; }); });
on('pl-faces', 'change', e => polyEdit(c => { c.faces = e.target.checked; }));
on('pl-edges', 'change', e => polyEdit(c => { c.edges = e.target.checked; }));
on('pl-edgec', 'input', e => polyEdit(c => { c.edgeColor = e.target.value; }));
on('pl-edgew', 'input', e => { $('o-pl-edgew').textContent = (+e.target.value).toFixed(3); polyEdit(c => { c.edgeWidth = +e.target.value; }); });
const ANION = new Set(['H', 'C', 'N', 'O', 'F', 'S', 'Cl', 'Se', 'Br', 'Te', 'I']);
on('poly-auto', 'click', () => {
  for (const el of model.elements()) polyCfg(el).on = !ANION.has(el) && (view.coordInfo[el]?.cn ?? 0) >= 4;
  view.rebuild(); refreshPolyTable();
});
on('poly-none', 'click', () => { for (const el of model.elements()) polyCfg(el).on = false; view.rebuild(); refreshPolyTable(); });

// ------------------------------------------------------------------ VOLUME
let isoTimer;
const fmtLevel = v => (v >= 0.01 && v < 1000 ? v.toPrecision(3).replace(/\.?0+$/, '') : v.toExponential(2));
function syncVolumeUI() {
  const vol = model.volumetric, iso = S().iso;
  $('card-density').hidden = !vol;
  if (!vol || !iso) return;
  const st = vol.stats, unit = vol.unit || '';
  const absMax = Math.max(Math.abs(st.min), Math.abs(st.max));
  $('den-title').textContent = unit ? `· ${unit}` : '';
  $('vol-info').textContent = `${vol.n.join(' × ')} grid · maximum ${fmtLevel(st.max)}${unit ? ' ' + unit : ''}` + (vol.hasNeg ? ` · minimum ${fmtLevel(st.min)}` : '');
  $('iso-on').checked = iso.on; $('iso-neg').checked = iso.showNeg;
  $('iso-neg-wrap').hidden = !vol.hasNeg;
  $('iso-pos').value = iso.posColor; $('iso-negc').value = iso.negColor;
  $('iso-slider').value = Math.round((iso.level / absMax) * 1000);
  $('iso-val').value = fmtLevel(iso.level);
  $('iso-unit').textContent = unit;
  $('o-iso').textContent = Math.round((iso.level / absMax) * 100) + '%';
  $('iso-op').value = iso.opacity; $('o-isoop').textContent = iso.opacity.toFixed(2);
  document.querySelectorAll('#den-atoms button').forEach(b => b.classList.toggle('active', Math.abs(+b.dataset.ao - (S().atomOpacity ?? 1)) < 0.03));
  view.isoGroup.visible = iso.on;
}
const absMaxVol = () => { const st = model.volumetric.stats; return Math.max(Math.abs(st.min), Math.abs(st.max)); };
function applyIso(patch) {
  const iso = S().iso; if (!iso) return;
  Object.assign(iso, patch);
  const absMax = absMaxVol();
  $('iso-slider').value = Math.round((iso.level / absMax) * 1000);
  $('iso-val').value = fmtLevel(iso.level);
  $('o-iso').textContent = Math.round((iso.level / absMax) * 100) + '%';
  clearTimeout(isoTimer);
  isoTimer = setTimeout(() => view.refreshIso(), 90);
}
on('den-atoms', 'click', e => { const v = e.target.dataset.ao; if (v) { view.applySettings({ atomOpacity: +v }); syncLookUI(); syncVolumeUI(); } });
on('s-aopac', 'input', e => { $('o-aopac').textContent = (+e.target.value).toFixed(2); view.applySettings({ atomOpacity: +e.target.value }); syncVolumeUI(); });
on('iso-slider', 'input', e => applyIso({ level: Math.max(1e-12, (+e.target.value / 1000) * absMaxVol()) }));
on('iso-val', 'change', e => applyIso({ level: Math.abs(+e.target.value) || 1e-12 }));
document.querySelectorAll('[data-iso]').forEach(b => b.onclick = () => applyIso({ level: +b.dataset.iso * absMaxVol() }));
on('iso-on', 'change', e => { S().iso.on = e.target.checked; view.isoGroup.visible = e.target.checked; view.requestRender(); });
on('iso-neg', 'change', e => applyIso({ showNeg: e.target.checked }));
on('iso-pos', 'input', e => applyIso({ posColor: e.target.value }));
on('iso-negc', 'input', e => applyIso({ negColor: e.target.value }));
on('iso-op', 'input', e => { applyIso({ opacity: +e.target.value }); $('o-isoop').textContent = (+e.target.value).toFixed(2); });

// ------------------------------------------------------------------ ATOMS table
let coordMode = 'frac';
const atomsVisible = () => currentTab === 'edit' && !$('card-atoms').classList.contains('collapsed');
$('card-atoms').querySelector(':scope > h3').addEventListener('click', () => setTimeout(buildAtomTable, 0));
const tbody = () => $('atom-table').tBodies[0];
const MAX_ROWS = 800;
const rowValues = a => (coordMode === 'frac' ? a.f : model.cart(a));
const fixText = a => (a.sd ? AX.filter((_, i) => !a.sd[i]).join('') : '');
function buildAtomTable() {
  if (!atomsVisible()) return;
  const tb = tbody(); tb.innerHTML = '';
  const N = Math.min(model.atoms.length, MAX_ROWS);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < N; i++) {
    const a = model.atoms[i];
    const tr = document.createElement('tr'); tr.dataset.id = a.id;
    const vals = rowValues(a);
    tr.innerHTML = `<td>${i + 1}</td><td class="el"><input data-k="el" value="${a.el}"></td>` +
      [0, 1, 2].map(k => `<td><input data-k="${k}" type="text" inputmode="decimal" class="math" data-math="plain" title="Number or simple maths, e.g. 1/3" value="${fmt(vals[k], 4)}"></td>`).join('') +
      `<td class="fix">${fixText(a)}</td>`;
    frag.appendChild(tr);
  }
  tb.appendChild(frag);
  $('atoms-note').textContent = model.atoms.length > MAX_ROWS ? `(first ${MAX_ROWS} of ${model.atoms.length})` : `(${model.atoms.length})`;
  markAtomRows();
}
function refreshAtomValues() {
  if (!atomsVisible()) return;
  for (const tr of tbody().rows) {
    const a = model.byId(+tr.dataset.id); if (!a) continue;
    const vals = rowValues(a);
    const fx = tr.querySelector('td.fix'); if (fx) fx.textContent = fixText(a);
    for (const inp of tr.querySelectorAll('input[data-k]')) {
      if (inp === document.activeElement) continue;
      if (inp.dataset.k === 'el') inp.value = a.el; else inp.value = fmt(vals[+inp.dataset.k], 4);
    }
  }
}
function markAtomRows() {
  if (!atomsVisible()) return;
  const set = new Set(model.selection);
  let first = null;
  for (const tr of tbody().rows) {
    const o = set.has(+tr.dataset.id);
    tr.classList.toggle('sel', o);
    if (o && !first) first = tr;
  }
  if (first && !tbody().contains(document.activeElement)) first.scrollIntoView({ block: 'nearest' });
}
tbody().addEventListener('focusin', e => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const id = +tr.dataset.id;
  if (!(model.selection.length === 1 && model.selection[0] === id)) model.select([id]);
});
tbody().addEventListener('click', e => {
  if (e.target.tagName === 'INPUT') return;
  const tr = e.target.closest('tr'); if (!tr) return;
  model.select([+tr.dataset.id], e.shiftKey || e.metaKey ? 'toggle' : 'set');
});
tbody().addEventListener('change', e => {
  const inp = e.target, tr = inp.closest('tr'); if (!tr) return;
  const a = model.byId(+tr.dataset.id); if (!a) return;
  if (inp.dataset.k === 'el') {
    const el = cleanSymbol(inp.value);
    if (el === 'X' && inp.value.trim().toUpperCase() !== 'X') { inp.value = a.el; return toast('Not an element'); }
    model.setElement([a.id], el);
  } else {
    const vals = rowValues(a).slice();
    const val = evalExpr(inp.value);
    if (Number.isNaN(val)) { refreshAtomValues(); return toast(`Can't read "${inp.value}" as a number`); }
    vals[+inp.dataset.k] = val;
    model.setAtomFrac(a.id, coordMode === 'frac' ? vals : cartToFrac(vals, model.Linv));
  }
});
on('coord-frac', 'click', () => { coordMode = 'frac'; $('coord-frac').classList.add('active'); $('coord-cart').classList.remove('active'); buildAtomTable(); });
on('coord-cart', 'click', () => { coordMode = 'cart'; $('coord-cart').classList.add('active'); $('coord-frac').classList.remove('active'); buildAtomTable(); });

// ------------------------------------------------------------------ model → UI
let lastElKey = '';
model.addEventListener('change', e => {
  const kind = e.detail?.kind;
  selectionSummary();
  statusInfo();
  syncFreeze();
  if (tools.mode === 'measure') renderMeasure();
  if (kind === 'move') { refreshAtomValues(); return; }
  if (kind !== 'style') {
    if (kind !== 'move-end') model.sym = null;             // stale until the analysis below finishes
    if (kind === 'load' || kind === 'switch') sym = null;
    scheduleSym(kind === 'load' || kind === 'switch' ? 0 : 350);
    if (kind !== 'move-end') renderSym();
  }
  fillLattice();
  const key = model.elements().join(',');
  const fresh = kind === 'load' || kind === 'switch';
  if (key !== lastElKey || fresh) { lastElKey = key; buildElementTable(); buildBondTable(); refreshPolyTable(); }
  elementChips();
  if (kind === 'lattice' || fresh || kind === 'undo' || kind === 'redo') scReset();
  renderSC();
  if (currentTab === 'nb') { refreshPairDetail(); refreshPolyDetail(); }
  const lst = $('el-list');
  if (!lst.children.length) SYMBOLS.forEach(s => { const o = document.createElement('option'); o.value = s; lst.appendChild(o); });
  if (kind === 'move-end' || kind === 'style') refreshAtomValues(); else buildAtomTable();
});

// ------------------------------------------------------------------ MAGNETIC MOMENTS
// Atoms may carry a moment (µB, Cartesian). Edit ▸ Magnetic moments sets it; Look ▸ Magnetic moments styles the arrows.
const mgFields = ['mg-0', 'mg-1', 'mg-2'];
const mgSpace = () => $('mg-space').value;
function syncMoments() {
  const count = model.momentCount();
  $('mag-count').textContent = count;
  $('card-maglook').hidden = count === 0;
  $('ml-info').textContent = count ? `· ${count} atom${count > 1 ? 's' : ''}` : '';
  const sel = model.selectedAtoms;
  for (const id of ['mg-set', 'mg-along', 'mg-flip', 'mg-scale-go', 'mg-clear']) $(id).disabled = !sel.length;
  $('mg-sel').disabled = count === 0; $('mg-copy1').disabled = count === 0; $('mg-copy3').disabled = count === 0;
  const crystal = mgSpace() === 'crystal';
  ['x', 'y', 'z'].forEach((l, i) => { $('mg-l' + i).textContent = crystal ? 'abc'[i] : l; });
  const withMag = sel.filter(a => a.mag);
  const same = withMag.length === sel.length && sel.length > 0 && sel.every(a => norm(sub3(a.mag, sel[0].mag)) < 1e-6);
  mgFields.forEach(id => { if (document.activeElement !== $(id)) $(id).value = ''; });
  if (same) {
    const v = crystal ? cartToCrystal(sel[0].mag, model.lattice) : sel[0].mag;
    mgFields.forEach((id, i) => { if (document.activeElement !== $(id)) $(id).value = fmt(v[i], 4); });
  }
  $('mag-cur').textContent = !sel.length ? '' : same ? `· ${sel.length} atom${sel.length > 1 ? 's' : ''}, |m| = ${fmt(norm(sel[0].mag), 3)} µB`
    : withMag.length ? '· moments differ' : '· none yet';
}
const sub3 = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
model.addEventListener('selection', syncMoments);
model.addEventListener('change', syncMoments);

on('mg-space', 'change', () => syncMoments());
function setMomentFromFields() {
  const v = mgFields.map(id => num(id));
  if (v.some(Number.isNaN)) return toast('Enter three numbers for the moment (maths is fine, for example 2*1.1)');
  model.setMoment(model.selection, mgSpace() === 'crystal' ? crystalToCart(v, model.lattice) : v);
}
on('mg-set', 'click', setMomentFromFields);
mgFields.forEach(id => on(id, 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setMomentFromFields(); } }));
function setMomentAlong() {
  const m = num('mg-mag');
  if (Number.isNaN(m)) return toast('Enter the size of the moment in µB');
  const d = $('mg-dir').value;
  const u = 'xyz'.includes(d) ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]]['xyz'.indexOf(d)] : unitAxes(model.lattice)['abc'.indexOf(d)];
  model.setMoment(model.selection, u.map(x => x * m));
}
on('mg-along', 'click', setMomentAlong);
on('mg-mag', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setMomentAlong(); } });
on('mg-flip', 'click', () => model.setMoment(model.selection, a => (a.mag ? a.mag.map(x => -x) : null)));
on('mg-scale-go', 'click', () => {
  const f = num('mg-scale');
  if (Number.isNaN(f)) return toast('Enter a factor, for example 1.1 or 0.5');
  model.setMoment(model.selection, a => (a.mag ? a.mag.map(x => x * f) : null));
});
on('mg-clear', 'click', () => model.clearMoments(model.selection));
on('mg-sel', 'click', () => model.select(model.atoms.filter(a => a.mag).map(a => a.id)));
for (const [id, mode] of [['mg-copy1', 'collinear'], ['mg-copy3', 'noncollinear']]) {
  on(id, 'click', () => {
    const line = magmomLine(poscarOrder(model.atoms), mode);
    if (!line) return toast('The moments are not all along one axis: use the non-collinear line (LNONCOLLINEAR = .TRUE.)', 6500);
    clip(line, 'MAGMOM');
  });
}
// Look ▸ Magnetic moments
on('ml-show', 'change', e => look({ magShow: e.target.checked }));
on('ml-scale', 'input', e => look({ magScale: +e.target.value }));
on('ml-radius', 'input', e => look({ magRadius: +e.target.value }));
on('ml-auto', 'click', () => look({ magScale: null, magRadius: null }));
on('ml-origin', 'change', e => look({ magOrigin: e.target.value }));
on('ml-cmode', 'change', e => look({ magColorMode: e.target.value }));
on('ml-col', 'input', e => look({ magColor: e.target.value }));
on('ml-negcol', 'input', e => look({ magNegColor: e.target.value }));

// ------------------------------------------------------------------ keyboard
let lastNudge = 0;
window.addEventListener('keydown', e => {
  const tag = e.target.tagName;
  const typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  const mod = e.metaKey || e.ctrlKey;
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleDoc(e.shiftKey ? -1 : 1); return; }
  if (e.key === 'Escape') {
    if (!$('colors-dialog').hidden) { closeColorsDialog(); return; }
    if (!$('help').hidden) { $('help').hidden = true; return; }
    if (typing) { e.target.blur(); return; }
    if (tools.mode === 'measure' && mItems.length) { mItems = []; renderMeasure(); return; }
    model.selectNone(); tools.setMode('select'); return;
  }
  if (typing) return;
  const k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? model.redo() : model.undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); model.redo(); return; }
  if (mod && k === 'a') { e.preventDefault(); model.selectAll(); return; }
  if (mod && k === 'i') { e.preventDefault(); model.invertSelection(); return; }
  if (mod && k === 'd') { e.preventDefault(); model.duplicateSelected([0.6, 0.6, 0.6]); return; }
  if (mod && k === 'o') { e.preventDefault(); openFilesDialog(); return; }
  if (e.altKey && e.code === 'KeyP') { e.preventDefault(); pjSetOpen(!pj.open); return; }
  if (mod && k === 's') { e.preventDefault(); saveDoc(e.shiftKey); return; }
  if (mod && k === 't') { e.preventDefault(); newEmptyDoc(); return; }
  if (mod && k === 'w') { e.preventDefault(); closeDoc(activeDoc); return; }
  if (mod) return;
  if (k === 'delete' || k === 'backspace') {
    e.preventDefault();
    if (tools.mode !== 'measure') model.deleteSelected();      // never delete atoms while measuring
    return;
  }
  if (k === 'b') return tools.setMode('region', { shape: 'box' });
  if (k === 'l') return tools.setMode('region', { shape: 'lasso' });
  const modes = { v: 'select', h: 'pan', g: 'move', r: 'rotate', m: 'measure' };
  if (modes[k]) return tools.setMode(modes[k]);
  if (k === 'x' || k === 'y' || k === 'z') {
    const next = tools.rotLock === k ? 'free' : k;
    tools.setLock(next);
    return toast(next === 'free' ? 'Rotation unlocked' : `Mouse rotation locked to ${k.toUpperCase()} (press ${k.toUpperCase()} again to unlock)`);
  }
  if (k === 's') return setLock(!model.symLock);
  if (k === 'f') return view.focusSelection();
  if (k === '0') return view.fit();
  if (k === 'i') return view.viewIso();
  const s = e.shiftKey !== flip ? -1 : 1;
  if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') return view.viewAlong(+e.code.slice(-1) - 1, s);
  if (e.code === 'Digit4' || e.code === 'Digit5' || e.code === 'Digit6') return view.viewNormal(+e.code.slice(-1) - 4, s);
  if (k === 'p') return setPersp(!S().perspective);
  if (k === '?' || k === '/') { $('help').hidden = !$('help').hidden; return; }
  const dirs = { arrowright: [1, 0], arrowleft: [-1, 0], arrowup: [0, 1], arrowdown: [0, -1], pageup: [0, 0, 1], pagedown: [0, 0, -1] };
  if (e.altKey && !model.selection.length && (k.startsWith('arrow') || k === 'pageup' || k === 'pagedown')) {
    e.preventDefault();
    const sgn = { arrowleft: [1, -1], arrowright: [1, 1], arrowup: [0, -1], arrowdown: [0, 1], pageup: [2, 1], pagedown: [2, -1] }[k];
    return rotateStep(sgn[0], sgn[1]);
  }
  if (dirs[k] && model.selection.length) {
    e.preventDefault();
    const step = (num('nudge') || 0.1) * (e.shiftKey ? 10 : 1) * (e.altKey ? 0.1 : 1);
    const { right, up, fwd } = view.cameraBasis();
    const d = dirs[k];
    const delta = [0, 1, 2].map(i => right[i] * d[0] * step + up[i] * d[1] * step - fwd[i] * (d[2] || 0) * step);
    const now = performance.now();
    model.translateSelected(delta, now - lastNudge < 800);
    lastNudge = now;
  }
});

// ------------------------------------------------------------------ background toggle
const BG = { black: { bg: '#000000', cellColor: '#8fa3bf' }, white: { bg: '#ffffff', cellColor: '#222222' } };
on('bg-black', 'click', () => look(BG.black));
on('bg-white', 'click', () => look(BG.white));
function syncBgToggle() {
  const bg = (S().bg || '').toLowerCase();
  $('bg-black').classList.toggle('active', bg === '#000000');
  $('bg-white').classList.toggle('active', bg === '#ffffff');
}

// ------------------------------------------------------------------ global atom colours
const PT_ROWS = [
  'H|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|He', 'Li|Be|-|-|-|-|-|-|-|-|-|-|B|C|N|O|F|Ne', 'Na|Mg|-|-|-|-|-|-|-|-|-|-|Al|Si|P|S|Cl|Ar',
  'K|Ca|Sc|Ti|V|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr', 'Rb|Sr|Y|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|I|Xe',
  'Cs|Ba|-|Hf|Ta|W|Re|Os|Ir|Pt|Au|Hg|Tl|Pb|Bi|Po|At|Rn', 'Fr|Ra|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-', '-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-',
  '-|-|-|La|Ce|Pr|Nd|Pm|Sm|Eu|Gd|Tb|Dy|Ho|Er|Tm|Yb|Lu', '-|-|-|Ac|Th|Pa|U|Np|Pu|Am|Cm|-|-|-|-|-|-|-',
].map(r => r.split('|'));
let ptSel = 'C';
const readableOn = hex => { const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff'; };
function openColorsDialog() {
  const present = model.elements();
  if (present.length && !present.includes(ptSel)) ptSel = present[0];
  $('colors-dialog').hidden = false;
  renderColorsDialog();
}
const closeColorsDialog = () => { $('colors-dialog').hidden = true; };
function renderColorsDialog() {
  if ($('colors-dialog').hidden) return;
  const present = new Set(model.elements());
  const grid = $('pt-grid'); grid.innerHTML = '';
  for (const row of PT_ROWS) for (const sym of row) {
    if (sym === '-') { grid.appendChild(document.createElement('span')); continue; }
    const hex = view.colorOf(sym);
    const b = document.createElement('button');
    b.className = 'pt-cell' + (present.has(sym) ? ' in-use' : '') + (view.globalColors[sym] ? ' custom' : '') + (sym === ptSel ? ' sel' : '');
    b.style.background = hex; b.style.color = readableOn(hex);
    b.textContent = sym; b.title = sym;
    b.onclick = () => { ptSel = sym; renderColorsDialog(); };
    grid.appendChild(b);
  }
  const hex = view.colorOf(ptSel);
  const d = $('pt-detail');
  d.innerHTML = `<div class="big" style="background:${hex};color:${readableOn(hex)}">${ptSel}</div><div><input type="color" id="pt-color" value="${hex}"><div class="hex">${hex}${view.globalColors[ptSel] ? ' · yours' : ' · scheme default'}</div><button id="pt-reset" ${view.globalColors[ptSel] ? '' : 'disabled'}>Reset ${ptSel}</button></div>`;
  $('pt-color').oninput = e => {
    view.globalColors[ptSel] = e.target.value; saveColors();
    view.rebuild(); elementChips(); buildElementTable();
    // refresh the swatches without rebuilding the input being dragged
    const cell = [...grid.children].find(c => c.textContent === ptSel);
    if (cell) { cell.style.background = e.target.value; cell.style.color = readableOn(e.target.value); cell.classList.add('custom'); }
    d.querySelector('.big').style.background = e.target.value; d.querySelector('.big').style.color = readableOn(e.target.value);
    d.querySelector('.hex').textContent = e.target.value + ' · yours';
    $('pt-reset').disabled = false;
  };
  $('pt-reset').onclick = () => { delete view.globalColors[ptSel]; saveColors(); view.rebuild(); elementChips(); buildElementTable(); renderColorsDialog(); };
  $('pt-palette').value = S().palette;
}
on('pt-palette', 'change', e => { look({ palette: e.target.value }); elementChips(); buildElementTable(); renderColorsDialog(); });
on('pt-reset-all', 'click', () => {
  if (!Object.keys(view.globalColors).length) return;
  view.globalColors = {}; saveColors(); view.rebuild(); elementChips(); buildElementTable(); renderColorsDialog();
  toast('Atom colours reset');
});
on('colors-close', 'click', closeColorsDialog);
on('colors-dialog', 'click', e => { if (e.target === $('colors-dialog')) closeColorsDialog(); });
on('open-colors', 'click', openColorsDialog);

// ------------------------------------------------------------------ app menu (Electron)
window.blochHost?.onMenu?.(action => {
  const acts = {
    'new-tab': newEmptyDoc, 'close-tab': () => closeDoc(activeDoc), 'next-tab': () => cycleDoc(1), 'prev-tab': () => cycleDoc(-1),
    'save': () => saveDoc(false), 'save-as': () => saveDoc(true), 'projection': () => pjSetOpen(!pj.open), 'duplicate-tab': duplicateDoc, 'atom-colors': openColorsDialog, 'bg-black': () => look(BG.black), 'bg-white': () => look(BG.white),
  };
  acts[action]?.();
});

// ------------------------------------------------------------------ boot
buildMatrixUI();
tools.setMode('select');
syncToolUI(); syncRotUI();
updateLockUI();
renderSym();
view.applySettings({});
setPersp(S().perspective);
syncLookUI();
buildRangeGrid();
selectionSummary();
renderSC();
localizeKeys();                 // Ctrl / Alt names on Windows and Linux
// a browser tab with unsaved edits asks before it is closed or reloaded (the Mac app asks per tab instead)
if (!window.blochHost) window.addEventListener('beforeunload', e => { if (docs.some(isDirty)) { e.preventDefault(); e.returnValue = ''; } });
// start with a blank slate: an empty tab that the first file you open replaces
openDoc({ structure: { title: 'Untitled', lattice: [[6, 0, 0], [0, 6, 0], [0, 0, 6]], periodic: true, atoms: [] } }, 'Untitled', { boot: true });
