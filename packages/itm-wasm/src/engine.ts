import createModule from "../dist/itm.mjs";
import type { ItmReply } from "./protocol";

interface ItmModule {
  HEAPU8: Uint8Array;
  _malloc(length: number): number;
  _free(pointer: number): void;
  _rfstudio_itm_calculate(pointer: number, length: number): number;
  _rfstudio_itm_free_response(pointer: number): void;
  UTF8ToString(pointer: number): string;
}

// Private worker implementation: callers use createItmWorkerClient, never compute on the UI thread.
export async function loadEngine(wasmBinary?: Uint8Array) {
  const module = (await createModule({
    locateFile: () => new URL("../dist/rfstudio_itm_wasm.wasm", import.meta.url).href,
    ...(wasmBinary ? { wasmBinary } : {}),
  })) as ItmModule;
  return (input: unknown): ItmReply => {
    // JSON.stringify maps NaN/Infinity to null, which shared serde rejects. No coercion or defaults.
    const json = JSON.stringify(input);
    if (json === undefined || json.length > 5 * 1024 * 1024) {
      return {
        schemaVersion: 1,
        ok: false,
        error: { code: "invalidInput", message: "Request must be valid JSON under 5 MiB" },
      };
    }
    const bytes = new TextEncoder().encode(json);
    if (bytes.length > 5 * 1024 * 1024) {
      return {
        schemaVersion: 1,
        ok: false,
        error: { code: "invalidInput", message: "Request must be valid JSON under 5 MiB" },
      };
    }
    const pointer = module._malloc(bytes.length);
    if (!pointer) throw new Error("Unable to allocate ITM input");
    let response = 0;
    try {
      module.HEAPU8.set(bytes, pointer);
      response = module._rfstudio_itm_calculate(pointer, bytes.length);
      return JSON.parse(module.UTF8ToString(response)) as ItmReply;
    } finally {
      if (response) module._rfstudio_itm_free_response(response);
      module._free(pointer);
    }
  };
}
