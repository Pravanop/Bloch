# Bloch

A VESTA-style crystal structure viewer with real editing tools. Runs locally in your browser — no install, works offline.

```sh
./run.sh          # serves on http://localhost:8765 and opens it
npm test          # headless tests for parsers, writers, neighbour search, model
```

Full documentation: **`docs/manual.html`** (in the Mac app: Help ▸ Bloch User Manual, or the link in the `?` shortcuts card).

## What it does
- **Open**: starts blank; ⌘O uses the native Mac dialog with no file-type restriction (POSCAR, CONTCAR and other extensionless names just work; Bloch also shows under Open With for any file). CIF (with symmetry expansion), POSCAR/CONTCAR, CHGCAR/CHG/LOCPOT/ELFCAR, Gaussian cube, (ext)XYZ. Drag & drop works.
- **Show**: ball-and-stick / space-fill / sticks / wireframe, unit cell, periodic boundary atoms + bond completion,
  per-pair bond table, coordination polyhedra, labels, perspective/ortho, view along a/b/c, PNG export.
- **Volumetric**: isosurfaces (±lobes, opacity, colours, tiled across the display range).
- **Select**: click, Shift-click, region select (B box / L free-hand, with New/Add/Subtract), Pan (H), by element, invert, grow by bonds,
  double-click = whole bonded cluster, "visible only" mode.
- **Edit**: drag atoms in the screen plane or along axes (G), rotate groups (R), arrow-key nudge, numeric centroid /
  translate / rotate / mirror, change element, add / delete / duplicate, supercell, lattice parameters, wrap,
  merge overlapping atoms, snap, an editable atom table, measure distance / angle / dihedral. Unlimited undo / redo.
- **Magnetic moments**: open a magnetic CIF (`.mcif`) to see the moments as arrows (magnetic operators with time reversal are applied); set, flip and scale moments on any structure (Edit ▸ Magnetic moments); save as mCIF (P1); copy a VASP `MAGMOM` line. Moments follow their atoms through duplicate, supercell, rotate, mirror, slabs and interfaces. Not covered: modulated (incommensurate) mCIF, magnetic-group symbols on output.
- **Export**: POSCAR (keeps selective dynamics), CIF (P1), extXYZ, PNG.

## Views & 2D projection
*Views* (bottom left, above the axes): click a direction [uvw] or switch to plane normals (hkl), or type three numbers; the crystal turns to look that way. *Edit ▸ 2D Projection* (⌥⌘P; a **2D** button in the view bar in browsers) opens a split screen with a flat projection of the current view: ball-and-colour dots in the 3D colours, exactly periodic along lattice directions (it names the zone axis) and a finite block otherwise. Scroll to zoom, drag to pan, double-click to fit; PNG and SVG export. With the Measure tool active, the last two atoms you pick show their *projected* distance in the pane as one number (exports stay clean). The view is orthographic by default (the Persp/Ortho button remembers your choice).

## Panels
Edit (selection, modify, freeze, atom table) · Cell (supercell matrix, lattice, display range, symmetry) · Build (slab, interface) · Look (appearance; the electron-density controls appear at the top when a CHGCAR/PARCHG/LOCPOT/cube is open) · Neighbors (bonds + polyhedra).
View rotation: *Rotate ▾* in the view bar (step buttons, X/Y/Z lock, screen or crystal axes).

## Surface slabs (Build tab)
Pick (hkl); Bloch finds the primitive surface cell, groups atoms into layers along the normal, lists every termination with its cleavage gap and broken bonds per cell (uses the Neighbors-tab bond rules), then builds the slab in a new tab: thickness by layers or Å, optional same-layer-on-both-faces, vacuum, in-plane repeat, and frozen bottom/top layers. Entering a plane draws the (hkl) lattice planes (blue), the chosen termination cut (orange) and the normal (magenta arrow) in the cell and turns the view so the normal points up. The slab cell is rotated so the surface normal is z. Not checked: polar-surface dipoles, reconstructions.

## Interfaces (Build ▸ Interface)
Pick two open tabs that hold slabs (the slab builder makes them). *Find matches* searches in-plane supercells of both slabs (index ≤ n) for the smallest strain, including rotation, and lists them (equivalent rotations grouped); *Manual* takes repeats and a rotation angle. The strain can be put on the top slab (film on substrate), the bottom one, or shared; set the gap (or solve it for a minimum bottom–top distance), vacuum (0 = periodic stack) and an in-plane shift of the top slab. Result opens in one interface tab that later builds replace. Not included: energies, polar-interface dipoles, automatic registry scans.

## Selective dynamics
Edit ▸ *Freeze atoms*: select atoms (or *Select by position*, e.g. z from 0 to 6 Å) and press Freeze, or fix individual axes. Frozen atoms get a ring in the 3D view and `F` flags in the saved POSCAR.

## Number fields
Edit/Cell number fields accept simple maths: `2*0.35`, `1/3`, `sqrt(2)/2`, `sin(30*pi/180)`; in Å fields `a`, `b`, `c` are the cell lengths (`a/2`). Atom-table coordinates take `1/3` too.

## Tabs
Each file opens in its own tab (⌘T new, ⌘W close, ⌃Tab next). A tab keeps its own edits and undo history, view settings and camera.
Atom colours are global: change one in *View ▸ Atom Colours…* and it applies to every tab and every file you open later.

## Symmetry
`js/symmetry.js` wraps [moyo](https://github.com/spglib/moyo) (spglib's Rust sibling, compiled to WASM in `vendor/moyo/`).
Cell tab (Symmetry section): space group, Wyckoff/equivalent sets (selectable, colourable), full operation list, symmetrize in place
(atoms + cell, verified at a tight tolerance), standard conventional/primitive cell, and a symmetry lock (S) that makes
every edit propagate to equivalent atoms.

## Layout
`js/model.js` structure + undo · `js/view.js` Three.js scene · `js/tools.js` pointer tools · `js/parsers.js`, `js/writers.js`
· `js/neighbors.js` periodic bond search · `js/isosurface.js` marching cubes · `js/main.js` UI wiring.

## Known limits
CIF symmetry comes from the listed operators (no Hermann–Mauguin lookup); partial occupancy is shown at full occupancy;
no lattice-plane tool yet.

## Mac app
`electron/` wraps the same code in an Electron window (File ▸ Open, open-with / Dock drop for .cif .mcif .vasp .xyz .cube).
It is ad-hoc signed, not notarized, so another Mac shows a one-time "cannot verify" warning (the manual explains Open Anyway).

## Developing and releasing
```sh
npm install          # once: Electron and the packager (dev dependencies)
npm test             # headless tests
npm start            # browser version at http://localhost:8765
npm run app          # run the Mac app from source
npm run build:mac    # dist/Bloch-darwin-arm64/Bloch.app (Apple Silicon, ad-hoc signed)
npm run dmg          # release/Bloch-<version>-arm64.dmg
npm run build:mac:universal && npm run dmg:universal   # Apple Silicon + Intel: release/Bloch-<version>-universal.dmg
# signed + notarized release (needs an Apple Developer ID; setup is described at the top of the script):
ARCH=universal npm run build:mac && IDENTITY="Developer ID Application: Your Name (TEAMID)" npm run notarize:mac
npm run build:web    # web-dist/ and Bloch-web.zip, for any static host
npm run manual:pdf   # docs/Bloch-User-Manual.pdf
```
Release checklist: (1) bump `version` in `package.json` and the two version lines in `docs/manual.html` (contents panel and footer);
(2) `npm test`; (3) `npm run build:mac`, `npm run manual:pdf`, `npm run dmg`, `npm run build:web`; (4) commit and tag `vX.Y.Z`.
Build output (`dist/`, `release/`, `web-dist/`, `Bloch-web.zip`, the manual PDF) is not kept in git.
## Licence and citation
Bloch is free software under the [MIT licence](LICENSE). Third-party components and their licences: `THIRD_PARTY_NOTICES.md`.
If it helped your research, please cite it; `CITATION.cff` has the details (GitHub: *Cite this repository*). Bug reports and ideas: [Issues](https://github.com/Pravanop/Bloch/issues).
