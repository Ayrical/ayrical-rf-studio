import type { RfDesignRecord, RfLink, RfMissingInput } from "@ayrical-rf/project-core";
import { PROPAGATION_OUTAGE_MODEL, type PropagationOutageInput } from "@ayrical-rf/rf-core";

/** Check declarations with known units; the design schema has no BER/fade-margin or AMSL datum fields. */
export function propagationDesignConflicts(
  input: PropagationOutageInput,
  design: RfDesignRecord,
  link: RfLink,
): RfMissingInput[] {
  const conflicts: RfMissingInput[] = [];
  const block = (path: string, declaration: string) =>
    conflicts.push({
      path: `inputs.${path}`,
      reason: `The supplied value contradicts ${declaration}. Refresh the durable design before calculating an alternative.`,
      requiredBy: [PROPAGATION_OUTAGE_MODEL.id],
    });
  for (const [path, value, declared, label] of [
    [
      "frequencyGigahertz",
      input.frequencyGigahertz * 1000,
      design.path.frequencyMHz,
      "design.path.frequencyMHz",
    ],
    [
      "frequencyGigahertz",
      input.frequencyGigahertz * 1000,
      link.frequencyMHz,
      "live link frequencyMHz",
    ],
    [
      "pathLengthKilometers",
      input.pathLengthKilometers,
      design.path.distanceKm,
      "design.path.distanceKm",
    ],
  ] as const)
    if (
      declared !== undefined &&
      Math.abs(value - declared) > Math.max(1, Math.abs(declared)) * 1e-9
    )
      block(path, label);
  const suppliedPolarization =
    input.crossPolarization?.kind === "cochannel-horizontal-vertical"
      ? "dual"
      : input.rain.polarizationTiltAngleDegrees === 0
        ? "horizontal"
        : input.rain.polarizationTiltAngleDegrees === 90
          ? "vertical"
          : input.rain.polarizationTiltAngleDegrees === 45
            ? "circular"
            : undefined;
  for (const [declared, label] of [
    [design.path.polarization, "design.path.polarization"],
    [link.polarization, "live link polarization"],
    [design.endpointA.antenna.polarization, "design.endpointA.antenna.polarization"],
    [design.endpointB.antenna.polarization, "design.endpointB.antenna.polarization"],
  ] as const) {
    // A dual-capable antenna may operate one polarization; a declared dual path requires cochannel inputs.
    const antennaCapability = label.includes("antenna");
    if (
      declared !== undefined &&
      !(antennaCapability && declared === "dual") &&
      declared !== suppliedPolarization
    )
      block("crossPolarization", label);
  }
  return conflicts;
}
