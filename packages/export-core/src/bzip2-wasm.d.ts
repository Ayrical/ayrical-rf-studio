declare module "bzip2-wasm/bzip2-1.0.8/bzip2.mjs" {
  const loadBZip2WASM: (options?: { wasmBinary?: Uint8Array }) => Promise<unknown>;
  export default loadBZip2WASM;
}
