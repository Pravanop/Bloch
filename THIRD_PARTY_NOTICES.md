# Third-party notices

Bloch includes the following components. They are used under their own licences, not Bloch's.

| Component | Where | Licence |
|---|---|---|
| [three.js](https://threejs.org) r170, including the files from its `examples/jsm` folder | `vendor/three.module.js`, `vendor/addons/` | MIT. Copyright 2010-2024 three.js authors |
| [moyo-wasm](https://github.com/spglib/moyo) 0.21.0 (symmetry analysis, compiled to WebAssembly) | `vendor/moyo/` | MIT OR Apache-2.0 (used here under MIT). See the moyo repository for its exact copyright notice |
| [Electron](https://www.electronjs.org) 33 (Mac app only) | not in this repository; added when the app is built | MIT, plus the licences of Chromium and the libraries Electron bundles (`LICENSES.chromium.html`, shipped with each build) |

## MIT licence text (three.js, moyo-wasm, Electron)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
USE OR OTHER DEALINGS IN THE SOFTWARE.
