# Vendored NTIA ITS Irregular Terrain Model

This directory contains the narrowly scoped C++ sources required for the NTIA
ITS Irregular Terrain Model (ITM) point-to-point time/location/situation API.
It is compiled into the CLI's native ITM helper and, through `packages/itm-wasm`,
the browser WebAssembly engine; no Radio Mobile source is used.

- Upstream: `https://github.com/NTIA/itm`
- Upstream commit: `183ad95bd813a8be11009df396e1c631356864b2`
- Snapshot date: 2024-09-24
- Retrieved for Ayrical: 2026-07-14
- License/disclaimer: `LICENSE.md`
- Official non-comprehensive reference fixtures: `fixtures/p2p.csv` and
  `fixtures/pfls.csv`

Vendored scope: the four public headers, the twenty C++ translation units used
by point-to-point ITM, the upstream errors/warnings reference, license, and the
two point-to-point fixtures. Area-mode sources, Windows driver, .NET wrapper,
and command-line UI are intentionally excluded.

## Modifications

On 2026-07-14 Ayrical made two portability-only changes to the upstream source:

1. Replaced Windows backslashes in C++ relative `#include` paths with forward
   slashes so Clang and GCC can resolve the headers.
2. Guarded `__declspec(dllexport)` in `include/itm.h` with `_WIN32`; non-Windows
   platforms retain the same C linkage without the Windows DLL attribute.

Ayrical's fixed-width C ABI adapter is outside the vendored tree at
`../../native/itm_bridge.{h,cpp}`. Product-side input validation, result
translation, profile-size limits, provenance, and tests live in Rust.
