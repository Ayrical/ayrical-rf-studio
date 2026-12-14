import type { ProjectState } from "@ayrical-rf/project-core";
import { assertOutputSize, resolveExportInput } from "./limits.js";
import { buildExportModel } from "./model.js";
import { boundedText, linkProperties, siteProperties } from "./properties.js";
import type { ExportArtifact, ProjectExportOptions } from "./types.js";

function position(longitude: number, latitude: number, altitudeM: number | undefined): number[] {
  return altitudeM === undefined ? [longitude, latitude] : [longitude, latitude, altitudeM];
}

export function exportProjectGeoJson(
  state: ProjectState,
  options: ProjectExportOptions = {},
): ExportArtifact {
  const input = resolveExportInput(state, options);
  const model = buildExportModel(input);
  const features: Array<Record<string, unknown>> = [];

  for (const site of model.sites) {
    features.push({
      type: "Feature",
      id: input.profile === "internal" ? site.site.id : site.publicKey,
      geometry: {
        type: "Point",
        coordinates: position(site.longitude, site.latitude, site.altitudeM),
      },
      properties: siteProperties(
        site,
        input.profile,
        input.limits.maxTextCharacters,
        model.warnings,
      ),
    });
  }
  for (const link of model.links) {
    features.push({
      type: "Feature",
      id: input.profile === "internal" ? link.link.id : link.publicKey,
      geometry: {
        type: "LineString",
        coordinates: [
          position(link.siteA.longitude, link.siteA.latitude, link.siteA.altitudeM),
          position(link.siteB.longitude, link.siteB.latitude, link.siteB.altitudeM),
        ],
      },
      properties: linkProperties(
        link,
        input.profile,
        input.limits.maxTextCharacters,
        model.warnings,
      ),
    });
  }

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
  const content = `${JSON.stringify({
    type: "FeatureCollection",
    name: projectName,
    properties: {
      lifecycleState: state.project.lifecycleState,
      securityProfile: input.profile,
      schemaVersion: state.schemaVersion,
      ...(input.profile === "internal" ? { internalProjectId: state.project.id } : {}),
    },
    features,
  })}\n`;
  assertOutputSize(content, input.limits.maxOutputBytes);
  return {
    content,
    fileExtension: ".geojson",
    mediaType: "application/geo+json",
    securityProfile: input.profile,
    includedSites: model.sites.length,
    includedLinks: model.links.length,
    warnings: model.warnings,
  };
}
