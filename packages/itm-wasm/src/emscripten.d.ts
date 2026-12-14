declare module "*.mjs" {
  const createModule: (options: {
    locateFile: () => string;
    wasmBinary?: Uint8Array;
  }) => Promise<unknown>;
  export default createModule;
}
