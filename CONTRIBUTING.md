# Contributing to Bloch

Thanks for helping. Bug reports, example files that break something, and ideas are all useful.

## Reporting a bug
Open an [issue](https://github.com/Pravanop/Bloch/issues/new/choose) and include: what you did, what you expected, what happened, Bloch's version (Bloch ▸ About), your macOS or browser version, and the file if you can share it (or its format and size).

## Working on the code
- No build step: Bloch is plain JavaScript modules plus a vendored three.js. `./run.sh` serves it at http://localhost:8765.
- `npm test` runs the headless tests (parsers, writers, symmetry, magnetic moments, slabs and interfaces). Please add a test for new logic in `js/` that does not touch the DOM.
- Keep changes small and focused, one topic per pull request, and say what you checked by hand in the description.
- Architecture in one line: `model.js` (structure and undo) · `view.js` (three.js scene) · `tools.js` (pointer tools) · `main.js` (UI wiring); parsers and writers are in `parsers.js` and `writers.js`.
- The Mac app is a thin Electron wrapper (`electron/`). Build steps are in the README.

## Licence
By contributing you agree that your work is released under the project's [MIT licence](LICENSE).
