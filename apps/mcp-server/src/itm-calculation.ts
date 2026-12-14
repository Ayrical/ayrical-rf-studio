import {
  cloneJson,
  type JsonValue,
  type ProjectState,
  type RfDataReference,
  type RfDesignRecord,
} from "@ayrical-rf/project-core";
import type { RfModelAttempt } from "@ayrical-rf/rf-project";
import { parseTerrainProfilePackage, type TerrainProfilePackage } from "@ayrical-rf/terrain-core";
import type { z } from "zod/v4";
import {
  calculateNativeItm,
  getItmEngineCapability,
  ITM_MODEL,
  ItmNativeError,
  itmParametersSchema,
  type itmPartialParametersSchema,
} from "./itm-native.js";
import type { PersistRfCalculationInput } from "./service-types.js";

export interface CalculateItmInput extends PersistRfCalculationInput {
  content?: string | undefined;
  parameters: z.infer<typeof itmPartialParametersSchema>;
}

export const ITM_LIMITATION =
  "ITM predicts basic transmission loss only. It does not establish link budget, rain/gas/multipath availability, interference, capacity, or regulatory suitability. NTIA reference fixtures are not field validation.";

export function prepareItmCalculation(input: CalculateItmInput) {
  // Malformed or tampered packages are rejected before any mutation. Missing/void data is retained as blocked evidence.
  const terrain =
    input.content === undefined ? undefined : parseTerrainProfilePackage(input.content);
  const inputs = cloneJson({
    ...input.parameters,
    ...(terrain === undefined
      ? {}
      : {
          terrainProfile: {
            spacingMeters: terrain.profile.spacingMeters,
            elevationsMeters: terrain.profile.samples.map(({ elevationMeters }) => elevationMeters),
          },
          terrainPackage: terrain,
        }),
  }) as Record<string, JsonValue>;
  return { terrain, inputs };
}

export function runItmAttempt(
  input: CalculateItmInput,
  terrain: TerrainProfilePackage | undefined,
  design: RfDesignRecord,
  state: ProjectState,
  actorId: string,
  occurredAt: string,
): { model: typeof ITM_MODEL; attempt: RfModelAttempt; references: RfDataReference[] } {
  const missing: { path: string; reason: string; requiredBy: string[] }[] = [];
  const block = (path: string, reason: string) =>
    missing.push({ path, reason, requiredBy: [ITM_MODEL.id] });
  const parameters = itmParametersSchema.safeParse(input.parameters);
  if (!parameters.success)
    for (const issue of parameters.error.issues)
      block(`inputs.${issue.path.join(".")}`, issue.message);
  if (terrain === undefined)
    block(
      "inputs.terrainPackage",
      "Provide a checksummed terrain profile package; terrain is never synthesized.",
    );
  else {
    if (!terrain.profile.diagnostics.complete)
      block(
        "inputs.terrainProfile.elevationsMeters",
        "The terrain package contains missing samples. Acquire complete terrain before invoking ITM.",
      );
    const link = state.rfLinks.find(({ id }) => id === design.rfLinkId);
    const a = state.sites.find(({ id }) => id === link?.endpointA.siteId)?.location;
    const b = state.sites.find(({ id }) => id === link?.endpointB.siteId)?.location;
    const same = (left: typeof a, right: typeof a) =>
      left !== undefined &&
      right !== undefined &&
      Math.abs(left.latitude - right.latitude) < 1e-8 &&
      Math.abs(left.longitude - right.longitude) < 1e-8;
    if (
      terrain.profile.linkId !== design.rfLinkId ||
      !same(a, terrain.profile.start) ||
      !same(b, terrain.profile.end)
    )
      block(
        "inputs.terrainPackage",
        "Terrain must belong to this design's RF link, with start/end matching endpoint A/B in order.",
      );
  }
  // A calculation must not silently contradict the durable design being certified.
  const declared = [
    ["frequencyMhz", design.path.frequencyMHz],
    ["txHeightMeters", design.endpointA.antenna.heightAglM],
    ["rxHeightMeters", design.endpointB.antenna.heightAglM],
    ["polarization", design.path.polarization],
  ] as const;
  for (const [field, value] of declared) {
    if (
      value !== undefined &&
      input.parameters[field] !== undefined &&
      input.parameters[field] !== value
    )
      block(
        `inputs.${field}`,
        "The supplied value contradicts the durable RF design. Update the design before calculating this alternative.",
      );
  }
  const capability = getItmEngineCapability();
  if (!capability.available)
    block("runtime.nativeItm", capability.reason ?? "Native ITM unavailable");
  const references: RfDataReference[] =
    terrain === undefined
      ? []
      : [
          {
            id: `terrain-package:${terrain.integrity.payloadSha256}`,
            kind: "terrain",
            source: `Verified terrain profile ${terrain.profile.id}`,
            sourceRevision: terrain.formatVersion,
            checksum: `sha256:${terrain.integrity.payloadSha256}`,
            retrievedAt: terrain.profile.generatedAt,
            provenance: {
              method: "import",
              actorId,
              recordedAt: occurredAt,
              source: terrain.profile.providerId,
            },
          },
        ];
  if (missing.length > 0 || !parameters.success || terrain === undefined)
    return {
      model: ITM_MODEL,
      references,
      attempt: {
        status: "blocked",
        missingInputs: missing,
        warnings: [ITM_LIMITATION, "No native model invocation occurred."],
      },
    };
  let result: ReturnType<typeof calculateNativeItm>;
  try {
    result = calculateNativeItm({
      ...parameters.data,
      terrainProfile: {
        spacingMeters: terrain.profile.spacingMeters,
        elevationsMeters: terrain.profile.samples.map(
          ({ elevationMeters }) => elevationMeters as number,
        ),
      },
    });
  } catch (error) {
    return {
      model: ITM_MODEL,
      references,
      attempt: {
        status: "failed",
        failure: {
          code: error instanceof ItmNativeError ? error.code : "nativeEngineFailure",
          message: error instanceof Error ? error.message : "Native ITM invocation failed",
        },
        warnings: [ITM_LIMITATION, ...terrain.profile.diagnostics.warnings],
      },
    };
  }
  const warnings = [
    ITM_LIMITATION,
    ...terrain.profile.diagnostics.warnings,
    ...result.warnings.map(({ code, message }) => `${code}: ${message}`),
  ];
  return {
    model: ITM_MODEL,
    references,
    attempt:
      result.status === "modelError"
        ? {
            status: "failed",
            failure: {
              code: result.modelError.code,
              message: result.modelError.message,
              details: {
                modelReturnCode: result.modelReturnCode,
                warningFlags: result.warningFlags,
              },
            },
            warnings,
          }
        : {
            status: "complete",
            outputs: cloneJson(result) as unknown as Record<string, JsonValue>,
            warnings,
          },
  };
}
