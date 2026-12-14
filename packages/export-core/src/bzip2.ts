/// <reference path="./bzip2-wasm.d.ts" />

// Replaces compressjs (LGPL-2.1, unsuitable for bundled distribution) with the
// permissively licensed libbzip2 1.0.8 wasm build. The Emscripten glue reads
// the free variables __dirname/require at module scope under Node, so they are
// defaulted on globalThis before the dynamic import; the embedded wasmBinary
// makes every file- and network-loading path in the glue unreachable.
interface BZip2WasmModule {
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  _BZ2_bzBuffToBuffCompress(
    destination: number,
    destinationLength: number,
    source: number,
    sourceLength: number,
    blockSize100k: number,
    verbosity: number,
    workFactor: number,
  ): number;
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
}

let modulePromise: Promise<BZip2WasmModule> | undefined;

async function wasmBinary(): Promise<Uint8Array> {
  // Dynamic import keeps the ~123 KiB base64 payload out of the eager module graph so cold-start
  // commands that never compress .lpp output do not pay its allocation (#269).
  const { BZIP2_WASM_BASE64 } = await import("./bzip2-wasm-base64.js");
  const binary = atob(BZIP2_WASM_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function loadModule(): Promise<BZip2WasmModule> {
  const scope = globalThis as Record<string, unknown>;
  if (typeof process !== "undefined") {
    scope.__dirname ??= "/";
    if (scope.require === undefined) {
      const { createRequire } = await import("node:module");
      scope.require = createRequire(import.meta.url);
    }
  }
  const binary = await wasmBinary();
  const { default: factory } = await import("bzip2-wasm/bzip2-1.0.8/bzip2.mjs");
  return (await factory({ wasmBinary: binary })) as BZip2WasmModule;
}

function bzip2Module(): Promise<BZip2WasmModule> {
  modulePromise ??= loadModule();
  return modulePromise;
}

export async function bzip2Compress(
  payload: Uint8Array,
  blockSize100k: number,
): Promise<Uint8Array> {
  const module = await bzip2Module();
  // Worst case per libbzip2 documentation: input size + 1% + 600 bytes.
  const capacity = payload.byteLength + Math.ceil(payload.byteLength / 100) + 600;
  const sourcePointer = module._malloc(payload.byteLength);
  const destinationPointer = module._malloc(capacity);
  const destinationLengthPointer = module._malloc(4);
  try {
    module.HEAPU8.set(payload, sourcePointer);
    module.HEAPU32[destinationLengthPointer / 4] = capacity;
    const status = module._BZ2_bzBuffToBuffCompress(
      destinationPointer,
      destinationLengthPointer,
      sourcePointer,
      payload.byteLength,
      blockSize100k,
      0,
      0,
    );
    if (status !== 0) throw new Error(`bzip2 compression failed with status ${status}`);
    const compressedLength = module.HEAPU32[destinationLengthPointer / 4];
    if (compressedLength === undefined) throw new Error("bzip2 compression produced no length");
    return module.HEAPU8.slice(destinationPointer, destinationPointer + compressedLength);
  } finally {
    module._free(sourcePointer);
    module._free(destinationPointer);
    module._free(destinationLengthPointer);
  }
}
