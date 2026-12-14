import type { ProjectState } from "@ayrical-rf/project-core";
import { assertOutputSize, resolveExportInput } from "./limits.js";
import { buildExportModel } from "./model.js";
import {
  boundedText,
  type ExportProperties,
  linkProperties,
  safeText,
  siteProperties,
} from "./properties.js";
import type { ExportArtifact, ProjectExportOptions } from "./types.js";

export function escapeXml(value: string): string {
  return safeText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function coordinate(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError("KML coordinate must be finite");
  return Number(value.toFixed(8)).toString();
}

function extendedData(properties: ExportProperties): string {
  const entries = Object.entries(properties).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return "";
  return `<ExtendedData>${entries
    .map(
      ([name, value]) =>
        `<Data name="${escapeXml(name)}"><value>${escapeXml(String(value))}</value></Data>`,
    )
    .join("")}</ExtendedData>`;
}

export function exportProjectKml(
  state: ProjectState,
  options: ProjectExportOptions = {},
): ExportArtifact {
  const input = resolveExportInput(state, options);
  const model = buildExportModel(input);
  const placemarks: string[] = [];

  // Every Placemark carries an explicit id. Project sites and links are distinct records even when
  // they share a name (a LINKPlanner KML repeats each endpoint site in every link folder), and this
  // flat export has no folders, so without ids the importer could only key them by name and would
  // reject the file as ambiguous. The export-local key (a valid KML xs:ID) keeps internal record ids
  // out of customer files; internal exports still carry them in ExtendedData `internalId`.

  for (const site of model.sites) {
    const properties = siteProperties(
      site,
      input.profile,
      input.limits.maxTextCharacters,
      model.warnings,
    );
    const altitudeM = site.altitudeM;
    const hasAbsoluteAltitude = altitudeM !== undefined;
    const pointCoordinates = hasAbsoluteAltitude
      ? `${coordinate(site.longitude)},${coordinate(site.latitude)},${coordinate(altitudeM)}`
      : `${coordinate(site.longitude)},${coordinate(site.latitude)}`;
    placemarks.push(
      `<Placemark id="${site.publicKey}"><name>${escapeXml(String(properties.name))}</name>${extendedData(properties)}<Point><altitudeMode>${hasAbsoluteAltitude ? "absolute" : "clampToGround"}</altitudeMode><coordinates>${pointCoordinates}</coordinates></Point></Placemark>`,
    );
  }
  for (const link of model.links) {
    const properties = linkProperties(
      link,
      input.profile,
      input.limits.maxTextCharacters,
      model.warnings,
    );
    // RF paths are drawn at antenna centerline height above Google Earth's
    // terrain. This avoids treating a missing ground elevation as sea level.
    placemarks.push(
      `<Placemark id="${link.publicKey}"><name>${escapeXml(String(properties.name))}</name>${extendedData(properties)}<LineString><tessellate>1</tessellate><altitudeMode>relativeToGround</altitudeMode><coordinates>${coordinate(link.siteA.longitude)},${coordinate(link.siteA.latitude)},${coordinate(link.link.endpointA.antennaHeightM)} ${coordinate(link.siteB.longitude)},${coordinate(link.siteB.latitude)},${coordinate(link.link.endpointB.antennaHeightM)}</coordinates></LineString></Placemark>`,
    );
  }

  // Deliberately no NetworkLink, href, HTML description, script, or remote styles.
  const documentData: ExportProperties = {
    lifecycleState: state.project.lifecycleState,
    securityProfile: input.profile,
    schemaVersion: state.schemaVersion,
    ...(input.profile === "internal" ? { internalProjectId: state.project.id } : {}),
  };
  const projectName =
    boundedText(
      state.project.name,
      input.limits.maxTextCharacters,
      model.warnings,
      "project",
      state.project.id,
      input.profile,
      "project name",
    ) ?? "";
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${escapeXml(projectName)}</name>${extendedData(documentData)}${placemarks.join("")}</Document></kml>\n`;
  assertOutputSize(content, input.limits.maxOutputBytes);

  return {
    content,
    fileExtension: ".kml",
    mediaType: "application/vnd.google-earth.kml+xml",
    securityProfile: input.profile,
    includedSites: model.sites.length,
    includedLinks: model.links.length,
    warnings: model.warnings,
  };
}
