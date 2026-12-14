# Third-party notices

This file records third-party code and data distributed with Ayrical RF Studio.
The Apache-2.0 license for Ayrical RF Studio does not replace the separate terms
that apply to these materials.

## NTIA ITS Irregular Terrain Model (ITM)

Ayrical RF Studio vendors a narrowly scoped snapshot of the NTIA ITS Irregular
Terrain Model (ITM) point-to-point implementation in
`packages/itm-native/third_party/ntia-itm/`. The upstream project is
available at <https://github.com/NTIA/itm>.

- Upstream commit: `183ad95bd813a8be11009df396e1c631356864b2`
- Snapshot date: 2024-09-24
- Ayrical RF Studio retrieval date: 2026-07-14
- Applicable license and disclaimer: `packages/itm-native/third_party/ntia-itm/LICENSE.md`
- Ayrical RF Studio upstream description and modifications: `packages/itm-native/third_party/ntia-itm/README.rfstudio.md`

The vendored directory retains the NTIA license/disclaimer and asks that
copies and derivative works provide appropriate acknowledgment of NTIA's
creation of the software. Ayrical RF Studio made only the portability changes described
in the vendored README. The Ayrical RF Studio fixed-width C ABI adapter and product-side
validation are outside the vendored tree.

## Natural Earth basemap data

The browser application includes a derived Natural Earth 1:110,000,000
(`110m`) basemap bundle at
`apps/web/src/studio/data/basemap/natural-earth-110m.json`. Natural Earth
releases this data into the public domain. The source repository, pinned
release and commit, deterministic transformation, and integrity data are
documented in `apps/web/src/studio/data/basemap/PROVENANCE.md`.

## sql.js

The import engine embeds the sql.js 1.14.1 WebAssembly binary in
`packages/import-core/src/sql-wasm-base64.ts`. See [sql.js](https://github.com/sql-js/sql.js).

```text
MIT license
===========

Copyright (c) 2017 sql.js authors (see AUTHORS)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.



# Some portions of the Makefile taken from:
Copyright 2017 Ryusei Yamaguchi

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
