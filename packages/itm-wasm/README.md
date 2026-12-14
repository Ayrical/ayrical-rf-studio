# Browser NTIA ITM

This package compiles the existing
`itm-native` Rust validation, serde contract, C ABI bridge, and vendored NTIA C++ sources together.
There is no second validation implementation, server RF path, or replacement model. Native CLI/MCP
helpers remain supported. The shared TypeScript types live in `rf-core/src/itm-contract.ts`.

## Build and use

Use Rust 1.97.0, Node 22, pnpm 10.28.2, and **Emscripten 4.0.23**. The build refuses other Emscripten
versions because Rust/Emscripten ABI compatibility must be verified again on toolchain changes.
Install the SDK into an isolated directory; it need not replace system tools:

```sh
git init /tmp/rfstudio-emsdk
git -C /tmp/rfstudio-emsdk remote add origin https://github.com/emscripten-core/emsdk.git
git -C /tmp/rfstudio-emsdk fetch --depth 1 origin c59d6e841da55c2c21af32004c4c173cbd1c0f10
git -C /tmp/rfstudio-emsdk checkout --detach FETCH_HEAD
/tmp/rfstudio-emsdk/emsdk install 4.0.23
/tmp/rfstudio-emsdk/emsdk activate 4.0.23
node_bin_dir=$(dirname "$(command -v node)")
source /tmp/rfstudio-emsdk/emsdk_env.sh
export PATH="$node_bin_dir:$PATH"
rustup target add --toolchain 1.97.0 wasm32-unknown-emscripten
pnpm install --frozen-lockfile
pnpm --filter @ayrical-rf/itm-wasm build:wasm
```

A Vite client imports the worker client; only the dedicated module worker imports the engine:

```ts
import { createItmWorkerClient } from "@ayrical-rf/itm-wasm";
const itm = createItmWorkerClient();
const result = await itm.calculate(input); // existing ItmPointToPointInput / Result contract
itm.dispose(); // owning UI unmount or project/session teardown
```

Configure Vite `worker: { format: "es" }`. Serve emitted `.wasm` assets as `application/wasm` and
retain the generated `dist/NTIA-LICENSE.md` in deployment notices. Build outputs are generated and
not committed. The ordinary workspace `pnpm build` builds this engine before the hosted web client
and requires the pinned SDK above. For a targeted client build, first run
`pnpm --filter @ayrical-rf/itm-wasm build`. Native CLI/MCP release builds select their own
packages and do not require Emscripten. The WASM module is capped at 128 MiB, requests at 5 MiB JSON, and worker lifetime is
terminated on a 30-second request timeout. Disposal and worker errors reject outstanding callers.
Profile size, path distance, radio bounds, missing/unknown fields, optional variability flags,
model errors, warnings, and intermediate values all use the same Rust implementation as native.
No filesystem, Node shim, pthreads, SharedArrayBuffer, or cross-origin isolation is required.

The hosted client runs this engine in a dedicated browser worker. The CLI and local MCP
server use the native engine.

## Reproduce the qualification

```sh
cargo +1.97.0 test --locked --manifest-path packages/itm-native/Cargo.toml
cargo +1.97.0 build --locked --release --manifest-path packages/itm-native/Cargo.toml --bin rfstudio-itm-helper
pnpm --filter @ayrical-rf/itm-wasm test
pnpm --filter @ayrical-rf/itm-wasm test:wasm
pnpm --filter @ayrical-rf/itm-wasm smoke:build
pnpm --filter @ayrical-rf/itm-wasm exec playwright install chromium
pnpm --filter @ayrical-rf/itm-wasm smoke:browser
```

`CHROME_PATH` optionally selects an existing Chrome executable. `test` covers worker lifecycle
without the compiler; `test:wasm` explicitly requires both built engines. Run the commands above separately from the workspace tests.

The production Vite build includes a hashed ES worker and WASM asset. The browser smoke serves
only those built files under `/itm-smoke/`, proving non-root asset resolution. It executes all
five NTIA fixtures (native tolerance **0.011 dB**) and 256 seeded, randomized profiles against native
helper responses. The corpus varies 3–1,002 elevations, all seven climates, all four variability
modes, both polarizations, exclusion flags, path lengths, heights, frequencies, environment, and
percentiles across their valid domains. Separate tests cover rejected inputs, maximum 100,001-point
profiles, model errors, and worker cleanup. Invalid browser input must reject and leave the worker
able to calculate the next valid request. A main-thread heartbeat must continue during calculation.

Native/WASM comparisons require exact response keys, statuses, warning flags, messages, enums,
and upstream provenance. Only `provenance.integration` differs deliberately. Floating-point
fields allow **1e-8 absolute + 1e-12 × |native value|**. Native system libm and Emscripten's libm
can round transcendental operations differently; WebAssembly does not promise matching host-libm
bits. This tolerance is far smaller than the fixture precision and applies to all intermediate
values, not just final loss.

The browser smoke test writes measurements to `dist/browser-evidence.json`.

Toolchain references: [Rust platform support](https://doc.rust-lang.org/rustc/platform-support.html),
[Emscripten modularized output](https://emscripten.org/docs/compiling/Modularized-Output.html),
[Emscripten settings](https://emscripten.org/docs/tools_reference/settings_reference.html).
