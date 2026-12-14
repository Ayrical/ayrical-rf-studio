import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";

export const ITM_SOURCE_COMMIT = "183ad95bd813a8be11009df396e1c631356864b2";
export const ITM_MODEL = {
  id: "ntia-itm-point-to-point",
  version: ITM_SOURCE_COMMIT,
  implementation:
    "NTIA ITS Irregular Terrain Model, point-to-point TLS; vendored C++ source through Ayrical RF Studio fixed-width C ABI; https://github.com/NTIA/itm",
} as const;

const percentage = z.number().finite().gt(0).lt(100);
export const itmParametersSchema = z
  .object({
    txHeightMeters: z.number().finite().min(0.5).max(3000),
    rxHeightMeters: z.number().finite().min(0.5).max(3000),
    radioClimate: z.enum([
      "equatorial",
      "continentalSubtropical",
      "maritimeSubtropical",
      "desert",
      "continentalTemperate",
      "maritimeTemperateOverLand",
      "maritimeTemperateOverSea",
    ]),
    refractivityNUnits: z.number().finite().min(250).max(400),
    frequencyMhz: z.number().finite().min(20).max(20000),
    polarization: z.enum(["horizontal", "vertical"]),
    relativePermittivity: z.number().finite().gt(1),
    conductivitySPerMeter: z.number().finite().positive(),
    variability: z
      .object({
        mode: z.enum(["singleMessage", "accidental", "mobile", "broadcast"]),
        excludeLocationVariability: z.boolean(),
        excludeSituationVariability: z.boolean(),
        timePercent: percentage,
        locationPercent: percentage,
        situationPercent: percentage,
      })
      .strict(),
  })
  .strict();

export const itmPartialParametersSchema = itmParametersSchema.partial();

export function itmHelperPath(): string {
  const name = process.platform === "win32" ? "rfstudio-itm-helper.exe" : "rfstudio-itm-helper";
  // Same relative layout for the CLI bundle, standalone MCP build, and MCPB bundle.
  return fileURLToPath(
    new URL(`../native/${process.platform}-${process.arch}/${name}`, import.meta.url),
  );
}

export function getItmEngineCapability() {
  const available = existsSync(itmHelperPath());
  return {
    available,
    runtime: "native-helper",
    platform: `${process.platform}-${process.arch}`,
    model: ITM_MODEL,
    ...(available
      ? {}
      : {
          reason:
            "The native NTIA ITM helper is missing from this installation. Install the complete platform package; no fallback model is substituted.",
        }),
  };
}

const message = z.object({ code: z.string(), message: z.string() }).strict();
const pair = z.tuple([z.number().finite(), z.number().finite()]);
const intermediate = z
  .object({
    horizonAngleRadians: pair,
    horizonDistanceMeters: pair,
    effectiveHeightMeters: pair,
    surfaceRefractivityNUnits: z.number().finite(),
    terrainIrregularityMeters: z.number().finite(),
    referenceAttenuationDb: z.number().finite(),
    freeSpaceLossDb: z.number().finite(),
    pathDistanceKm: z.number().finite(),
    propagationModeCode: z.number().int(),
    propagationMode: z.enum(["lineOfSight", "diffraction", "troposcatter", "notSet"]),
  })
  .strict();
const resultBase = {
  modelReturnCode: z.number().int(),
  warningFlags: z.number().int().nonnegative(),
  warnings: z.array(message),
  provenance: z
    .object({
      model: z.literal("NTIA ITS Irregular Terrain Model, point-to-point TLS"),
      sourceRepository: z.literal("https://github.com/NTIA/itm"),
      sourceCommit: z.literal(ITM_SOURCE_COMMIT),
      sourceLicense: z.string(),
      integration: z.literal("vendored C++ source through Ayrical RF Studio fixed-width C ABI"),
    })
    .strict(),
};
const resultSchema = z.discriminatedUnion("status", [
  z
    .object({
      ...resultBase,
      status: z.enum(["success", "successWithWarnings"]),
      modelError: z.null(),
      basicTransmissionLossDb: z.number().finite(),
      intermediate,
    })
    .strict(),
  z
    .object({
      ...resultBase,
      status: z.literal("modelError"),
      modelError: message,
      basicTransmissionLossDb: z.null(),
      intermediate: z.null(),
    })
    .strict(),
]);
const envelopeSchema = z.discriminatedUnion("ok", [
  z.object({ schemaVersion: z.literal(1), ok: z.literal(true), result: resultSchema }).strict(),
  z.object({ schemaVersion: z.literal(1), ok: z.literal(false), error: message }).strict(),
]);

export class ItmNativeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function decodeItmHelperResponse(stdout: string, status: number | null) {
  const envelope = envelopeSchema.parse(JSON.parse(stdout));
  if (envelope.ok && status === 0) return envelope.result;
  if (!envelope.ok && status === 3)
    throw new ItmNativeError(envelope.error.code, envelope.error.message);
  throw new Error("Native ITM helper exit/envelope mismatch");
}

export function calculateNativeItm(
  input: z.infer<typeof itmParametersSchema> & {
    terrainProfile: { spacingMeters: number; elevationsMeters: number[] };
  },
) {
  const result = spawnSync(itmHelperPath(), [], {
    input: JSON.stringify(input),
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    killSignal: "SIGKILL",
  });
  if (result.error) throw new Error(`Native ITM helper failed: ${result.error.message}`);
  if (result.signal || result.stderr !== "")
    throw new Error("Native ITM helper terminated or wrote unexpected diagnostics");
  return decodeItmHelperResponse(result.stdout, result.status);
}
