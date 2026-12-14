import { createItmWorkerClient } from "@ayrical-rf/itm-wasm";
import type { ItmPointToPointInput, ItmPointToPointResult } from "@ayrical-rf/rf-core";

export type {
  ItmIntermediateValues,
  ItmModelMessage,
  ItmModelMessageCode,
  ItmNativeCommandError,
  ItmPointToPointInput,
  ItmPointToPointResult,
  ItmPolarization,
  ItmProvenance,
  ItmRadioClimate,
  ItmTerrainProfileInput,
  ItmVariabilityInput,
  ItmVariabilityMode,
} from "@ayrical-rf/rf-core";

export const ITM_SOURCE_COMMIT = "183ad95bd813a8be11009df396e1c631356864b2" as const;
export const ITM_SOURCE_REPOSITORY = "https://github.com/NTIA/itm" as const;
export const ITM_MODEL_NAME = "NTIA ITS Irregular Terrain Model, point-to-point TLS" as const;
export const ITM_IMPLEMENTATION =
  "vendored C++ through Ayrical RF Studio fixed-width C ABI, WebAssembly in a browser worker" as const;

export type ItmEngineCapability =
  | { available: true; runtime: "browser-wasm" }
  | { available: false; runtime: "browser-wasm"; reason: string };

export class ItmEngineUnavailableError extends Error {
  readonly code = "itmEngineUnavailable";
  constructor() {
    super("This browser cannot run WebAssembly in a dedicated worker.");
    this.name = "ItmEngineUnavailableError";
  }
}

export function getItmEngineCapability(): ItmEngineCapability {
  return typeof Worker !== "undefined" && typeof WebAssembly !== "undefined"
    ? { available: true, runtime: "browser-wasm" }
    : {
        available: false,
        runtime: "browser-wasm",
        reason: new ItmEngineUnavailableError().message,
      };
}

export async function calculateItmPointToPoint(
  input: ItmPointToPointInput,
): Promise<ItmPointToPointResult> {
  if (!getItmEngineCapability().available) throw new ItmEngineUnavailableError();
  // Each calculation owns its worker, including cleanup on structured engine errors/timeouts.
  const client = createItmWorkerClient();
  try {
    return await client.calculate(input);
  } finally {
    client.dispose();
  }
}
