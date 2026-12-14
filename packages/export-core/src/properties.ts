import type { ExportLink, ExportSite } from "./model.js";
import type { ExportSecurityProfile, ExportWarning } from "./types.js";

type ExportProperty = string | number | boolean;
export type ExportProperties = Record<string, ExportProperty>;

export function safeText(value: string): string {
  let output = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    const valid =
      codePoint === 0x09 ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      (codePoint !== undefined && codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint !== undefined && codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint !== undefined && codePoint >= 0x10000 && codePoint <= 0x10ffff);
    output += valid ? character : "�";
  }
  return output;
}

function finite(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

function add(target: ExportProperties, name: string, value: ExportProperty | undefined): void {
  if (value !== undefined && value !== "") target[name] = value;
}

export function boundedText(
  value: string | undefined,
  maxCharacters: number,
  warnings: ExportWarning[],
  entityType: ExportWarning["entityType"],
  entityId: string,
  profile: ExportSecurityProfile,
  field: string,
): string | undefined {
  if (value === undefined) return undefined;
  // Reject forbidden XML 1.0 code points, including unpaired surrogates, for both formats.
  const safe = safeText(value);
  if (safe.length <= maxCharacters) return safe;
  warnings.push({
    code: "text-truncated",
    message: `${field} was truncated to ${maxCharacters} characters`,
    entityType,
    ...(profile === "internal" ? { entityId } : {}),
  });
  return safe.slice(0, maxCharacters);
}

export function siteProperties(
  exported: ExportSite,
  profile: ExportSecurityProfile,
  maxText: number,
  warnings: ExportWarning[],
): ExportProperties {
  const { site } = exported;
  const properties: ExportProperties = {
    featureType: "site",
    name: boundedText(site.name, maxText, warnings, "site", site.id, profile, "site name") ?? "",
  };
  add(properties, "structureType", site.structureType);
  add(properties, "structureHeightM", finite(site.structureHeightM));
  add(properties, "groundElevationM", finite(site.groundElevationM));
  if (profile === "internal") {
    add(properties, "internalId", site.id);
    add(properties, "scenarioId", site.scenarioId);
    add(
      properties,
      "address",
      boundedText(site.address, maxText, warnings, "site", site.id, profile, "address"),
    );
    add(
      properties,
      "notes",
      boundedText(site.notes, maxText, warnings, "site", site.id, profile, "notes"),
    );
    add(properties, "tags", site.tags.join(", "));
    add(properties, "provenanceMethod", site.provenance.method);
    add(properties, "provenanceActorId", site.provenance.actorId);
    add(properties, "provenanceSource", site.provenance.source);
    add(properties, "provenanceRecordedAt", site.provenance.recordedAt);
  }
  return properties;
}

export function linkProperties(
  exported: ExportLink,
  profile: ExportSecurityProfile,
  maxText: number,
  warnings: ExportWarning[],
): ExportProperties {
  const { link, siteA, siteB } = exported;
  const properties: ExportProperties = {
    featureType: "rfLink",
    name: boundedText(link.name, maxText, warnings, "rfLink", link.id, profile, "link name") ?? "",
    kind: link.kind,
    state: link.state,
    endpointA:
      boundedText(
        siteA.site.name,
        maxText,
        warnings,
        "site",
        siteA.site.id,
        profile,
        "site name",
      ) ?? "",
    endpointB:
      boundedText(
        siteB.site.name,
        maxText,
        warnings,
        "site",
        siteB.site.id,
        profile,
        "site name",
      ) ?? "",
    frequencyMHz: link.frequencyMHz,
    channelWidthMHz: link.channelWidthMHz,
    antennaHeightAM: link.endpointA.antennaHeightM,
    antennaHeightBM: link.endpointB.antennaHeightM,
    distanceKm: Number(exported.distanceKm.toFixed(3)),
  };
  add(properties, "polarization", link.polarization);
  add(properties, "targetAvailabilityPercent", finite(link.targetAvailabilityPercent));
  if (profile === "internal") {
    add(properties, "internalId", link.id);
    add(properties, "scenarioId", link.scenarioId);
    add(properties, "txPowerDbm", finite(link.txPowerDbm));
    add(properties, "endpointASiteId", link.endpointA.siteId);
    add(properties, "endpointADeviceId", link.endpointA.deviceId);
    add(properties, "endpointAInterfaceId", link.endpointA.interfaceId);
    add(properties, "endpointAAntennaEquipmentId", link.endpointA.antennaEquipmentId);
    add(properties, "endpointBSiteId", link.endpointB.siteId);
    add(properties, "endpointBDeviceId", link.endpointB.deviceId);
    add(properties, "endpointBInterfaceId", link.endpointB.interfaceId);
    add(properties, "endpointBAntennaEquipmentId", link.endpointB.antennaEquipmentId);
    add(properties, "provenanceMethod", link.provenance.method);
    add(properties, "provenanceActorId", link.provenance.actorId);
    add(properties, "provenanceSource", link.provenance.source);
    add(
      properties,
      "provenanceNotes",
      boundedText(
        link.provenance.notes,
        maxText,
        warnings,
        "rfLink",
        link.id,
        profile,
        "provenance notes",
      ),
    );
    add(properties, "provenanceRecordedAt", link.provenance.recordedAt);
  }
  return properties;
}
