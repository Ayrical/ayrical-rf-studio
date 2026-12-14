import type { RfEndpoint, RfLink, Site } from "@ayrical-rf/project-core";
import type { ExportSecurityProfile, ExportWarning, ValidatedExportInput } from "./types.js";

/**
 * An RF link every exporter can render without inventing a value. Links whose engineering inputs
 * are unresolved never reach an export document; they are omitted with a warning instead, because
 * a vendor file has no way to say "this number is not known yet".
 */
export type ExportableRfLink = RfLink & {
  frequencyMHz: number;
  channelWidthMHz: number;
  endpointA: RfEndpoint & { antennaHeightM: number };
  endpointB: RfEndpoint & { antennaHeightM: number };
};

export interface ExportSite {
  site: Site;
  publicKey: string;
  longitude: number;
  latitude: number;
  altitudeM: number | undefined;
}

export interface ExportLink {
  link: ExportableRfLink;
  publicKey: string;
  siteA: ExportSite;
  siteB: ExportSite;
  distanceKm: number;
}

export interface ExportModel {
  sites: ExportSite[];
  links: ExportLink[];
  warnings: ExportWarning[];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidCoordinate(site: Site): boolean {
  const { latitude, longitude, altitudeM } = site.location;
  return (
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    (altitudeM === undefined || Number.isFinite(altitudeM))
  );
}

function isValidLinkData(link: RfLink): link is ExportableRfLink {
  return (
    link.frequencyMHz !== undefined &&
    Number.isFinite(link.frequencyMHz) &&
    link.frequencyMHz > 0 &&
    link.channelWidthMHz !== undefined &&
    Number.isFinite(link.channelWidthMHz) &&
    link.channelWidthMHz > 0 &&
    link.endpointA.antennaHeightM !== undefined &&
    Number.isFinite(link.endpointA.antennaHeightM) &&
    link.endpointA.antennaHeightM >= 0 &&
    link.endpointB.antennaHeightM !== undefined &&
    Number.isFinite(link.endpointB.antennaHeightM) &&
    link.endpointB.antennaHeightM >= 0 &&
    (link.txPowerDbm === undefined || Number.isFinite(link.txPowerDbm)) &&
    (link.targetAvailabilityPercent === undefined ||
      (Number.isFinite(link.targetAvailabilityPercent) &&
        link.targetAvailabilityPercent >= 0 &&
        link.targetAvailabilityPercent <= 100))
  );
}

function radians(value: number): number {
  return (value * Math.PI) / 180;
}

function distanceKm(a: ExportSite, b: ExportSite): number {
  const latDelta = radians(b.latitude - a.latitude);
  const lonDelta = radians(b.longitude - a.longitude);
  const latA = radians(a.latitude);
  const latB = radians(b.latitude);
  const h =
    Math.sin(latDelta / 2) ** 2 + Math.cos(latA) * Math.cos(latB) * Math.sin(lonDelta / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function warning(
  profile: ExportSecurityProfile,
  code: ExportWarning["code"],
  message: string,
  entityType: ExportWarning["entityType"],
  entityId: string,
): ExportWarning {
  return {
    code,
    message,
    entityType,
    ...(profile === "internal" ? { entityId } : {}),
  };
}

export function buildExportModel(input: ValidatedExportInput): ExportModel {
  const { state, profile } = input;
  const warnings: ExportWarning[] = [];
  const sortedSites = [...state.sites].sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      a.location.latitude - b.location.latitude ||
      a.location.longitude - b.location.longitude ||
      compareText(a.id, b.id),
  );
  const sites: ExportSite[] = [];
  const siteById = new Map<string, ExportSite>();
  const rawSiteById = new Map<string, Site>();

  for (const site of sortedSites) {
    if (rawSiteById.has(site.id)) {
      warnings.push(
        warning(
          profile,
          "duplicate-site-id",
          `Site ${JSON.stringify(site.name)} duplicates an internal ID and was omitted`,
          "site",
          site.id,
        ),
      );
      continue;
    }
    rawSiteById.set(site.id, site);
    if (!isValidCoordinate(site)) {
      warnings.push(
        warning(
          profile,
          "invalid-site-location",
          `Site ${JSON.stringify(site.name)} has an invalid location and was omitted`,
          "site",
          site.id,
        ),
      );
      continue;
    }
    const exported: ExportSite = {
      site,
      publicKey: `site-${sites.length + 1}`,
      longitude: site.location.longitude,
      latitude: site.location.latitude,
      altitudeM: site.location.altitudeM ?? site.groundElevationM,
    };
    sites.push(exported);
    siteById.set(site.id, exported);
  }

  const links: ExportLink[] = [];
  const sortedLinks = [...state.rfLinks].sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      compareText(a.endpointA.siteId, b.endpointA.siteId) ||
      compareText(a.endpointB.siteId, b.endpointB.siteId) ||
      compareText(a.id, b.id),
  );
  const seenLinkIds = new Set<string>();
  for (const link of sortedLinks) {
    if (seenLinkIds.has(link.id)) {
      warnings.push(
        warning(
          profile,
          "duplicate-link-id",
          `RF link ${JSON.stringify(link.name)} duplicates an internal ID and was omitted`,
          "rfLink",
          link.id,
        ),
      );
      continue;
    }
    seenLinkIds.add(link.id);
    if (!isValidLinkData(link)) {
      warnings.push(
        warning(
          profile,
          "invalid-link-data",
          `RF link ${JSON.stringify(link.name)} has unresolved or invalid engineering values and was omitted`,
          "rfLink",
          link.id,
        ),
      );
      continue;
    }
    const rawA = rawSiteById.get(link.endpointA.siteId);
    const rawB = rawSiteById.get(link.endpointB.siteId);
    if (!rawA || !rawB) {
      warnings.push(
        warning(
          profile,
          "link-endpoint-missing",
          `RF link ${JSON.stringify(link.name)} has a missing endpoint and was omitted`,
          "rfLink",
          link.id,
        ),
      );
      continue;
    }
    const siteA = siteById.get(rawA.id);
    const siteB = siteById.get(rawB.id);
    if (!siteA || !siteB) {
      warnings.push(
        warning(
          profile,
          "link-endpoint-location-invalid",
          `RF link ${JSON.stringify(link.name)} references an invalid site location and was omitted`,
          "rfLink",
          link.id,
        ),
      );
      continue;
    }
    links.push({
      link,
      publicKey: `link-${links.length + 1}`,
      siteA,
      siteB,
      distanceKm: distanceKm(siteA, siteB),
    });
  }

  return { sites, links, warnings };
}
