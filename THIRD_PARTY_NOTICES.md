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

## libbzip2

The export engine embeds the bzip2 1.0.8 WebAssembly build from `bzip2-wasm`
in `packages/export-core/src/bzip2-wasm-base64.ts`.

```text
--------------------------------------------------------------------------

This program, "bzip2", the associated library "libbzip2", and all
documentation, are copyright (C) 1996-2019 Julian R Seward.  All
rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.

2. The origin of this software must not be misrepresented; you must
   not claim that you wrote the original software.  If you use this
   software in a product, an acknowledgment in the product
   documentation would be appreciated but is not required.

3. Altered source versions must be plainly marked as such, and must
   not be misrepresented as being the original software.

4. The name of the author may not be used to endorse or promote
   products derived from this software without specific prior written
   permission.

THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS
OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE
GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

Julian Seward, jseward@acm.org
bzip2/libbzip2 version 1.0.8 of 13 July 2019

--------------------------------------------------------------------------
```

## Web fonts

Fraunces, IBM Plex Sans and IBM Plex Mono are distributed under the
[SIL Open Font License 1.1](apps/web/public/font-licenses.txt).
