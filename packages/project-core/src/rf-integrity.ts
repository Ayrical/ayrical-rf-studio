import { sha256Text } from "@ayrical-rf/import-core";
import type {
  JsonValue,
  ProjectState,
  RfCalculationRecord,
  RfLink,
  RfLinkUnresolvablePath,
} from "./domain.js";
import { RF_LINK_REQUIRED_PATHS } from "./domain.js";
import { canonicalStringify } from "./serialization.js";

export type Sha256Checksum = `sha256:${string}`;

/** SHA-256 of the shared canonical JSON representation. */
export function sha256Checksum(value: unknown): Sha256Checksum {
  return `sha256:${sha256Text(canonicalStringify(value))}`;
}

export function isSha256Checksum(value: unknown): value is Sha256Checksum {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);
}

/**
 * Required engineering inputs this link records as unresolved. An RF link may omit a required
 * value only by naming it, so this is the authoritative "what is not known yet" query and the
 * only supported way to decide whether a link can be calculated.
 */
export function unresolvedRfLinkInputs(link: RfLink): RfLinkUnresolvablePath[] {
  const recorded = new Set((link.unresolvedInputs ?? []).map(({ path }) => path));
  return RF_LINK_REQUIRED_PATHS.filter((path) => recorded.has(path));
}

function engineeringLinkSnapshot(state: ProjectState, link: RfLink): JsonValue | undefined {
  const siteA = state.sites.find(({ id }) => id === link.endpointA.siteId);
  const siteB = state.sites.find(({ id }) => id === link.endpointB.siteId);
  if (!siteA || !siteB) return undefined;
  return {
    rfLink: {
      id: link.id,
      scenarioId: link.scenarioId,
      kind: link.kind,
      endpointA: link.endpointA,
      endpointB: link.endpointB,
      // Undefined engineering values are dropped by canonical serialization, so resolving an
      // imported input changes the fingerprint and stales every record derived from it.
      frequencyMHz: link.frequencyMHz,
      channelWidthMHz: link.channelWidthMHz,
      ...(link.unresolvedInputs?.length ? { unresolvedInputs: link.unresolvedInputs } : {}),
      ...(link.txPowerDbm === undefined ? {} : { txPowerDbm: link.txPowerDbm }),
      ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
      ...(link.targetAvailabilityPercent === undefined
        ? {}
        : { targetAvailabilityPercent: link.targetAvailabilityPercent }),
    },
    endpointSites: {
      a: { id: siteA.id, location: siteA.location },
      b: { id: siteB.id, location: siteB.location },
    },
  } as unknown as JsonValue;
}

/** Fingerprints every live topology field capable of changing an RF model result. */
export function rfDependencyFingerprint(
  state: ProjectState,
  rfLinkId: string,
): Sha256Checksum | undefined {
  const link = state.rfLinks.find(({ id }) => id === rfLinkId);
  if (!link) return undefined;
  const snapshot = engineeringLinkSnapshot(state, link);
  return snapshot === undefined ? undefined : sha256Checksum(snapshot);
}

export function effectiveRfCalculation(
  state: ProjectState,
  calculation: RfCalculationRecord,
): RfCalculationRecord {
  if (calculation.status !== "complete" && calculation.status !== "partial") return calculation;
  const design = state.rfDesigns.find(({ id }) => id === calculation.designId);
  const liveFingerprint = rfDependencyFingerprint(state, calculation.rfLinkId);
  const stale =
    design === undefined ||
    design.revision !== calculation.designRevision ||
    design.dependencyFingerprint !== calculation.dependencyFingerprint ||
    liveFingerprint === undefined ||
    liveFingerprint !== calculation.dependencyFingerprint;
  if (!stale) return calculation;
  const reason =
    `RF calculation '${calculation.id}' is stale because its design revision or dependency ` +
    "fingerprint no longer matches the live stored link.";
  return {
    ...calculation,
    status: "stale",
    stalenessReason: reason,
    warnings: calculation.warnings.includes(reason)
      ? calculation.warnings
      : [...calculation.warnings, reason],
  };
}
