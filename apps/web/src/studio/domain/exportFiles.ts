import type { HandoffArtifact, HandoffFormat } from "./exportWorkflow";

export interface SavedExportFile {
  displayName: string;
}

export function validateExportArtifactKind(artifact: HandoffArtifact, kind: HandoffFormat): void {
  const expected =
    kind === "kml"
      ? {
          extension: ".kml",
          mediaType: "application/vnd.google-earth.kml+xml",
        }
      : kind === "geojson"
        ? { extension: ".geojson", mediaType: "application/geo+json" }
        : kind === "assessment"
          ? { extension: ".md", mediaType: "text/markdown" }
          : { extension: ".lpp", mediaType: "application/vnd.linkplanner.project" };
  if (artifact.fileExtension !== expected.extension || artifact.mediaType !== expected.mediaType) {
    throw new TypeError(`Export artifact does not match the requested ${kind} kind`);
  }
}

function safeStem(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|]+/gu, "-")
      .replace(/\s+/gu, " ")
      .slice(0, 90) || "network-plan"
  );
}

function saveInBrowser(artifact: HandoffArtifact, suggestedName: string): SavedExportFile {
  const displayName = `${safeStem(suggestedName)}${artifact.fileExtension}`;
  const blobContent =
    typeof artifact.content === "string"
      ? artifact.content
      : (artifact.content.slice().buffer as ArrayBuffer);
  const url = URL.createObjectURL(new Blob([blobContent], { type: artifact.mediaType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = displayName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { displayName };
}

export async function saveExportFile(
  artifact: HandoffArtifact,
  suggestedName: string,
  kind: HandoffFormat,
): Promise<SavedExportFile | null> {
  validateExportArtifactKind(artifact, kind);
  return saveInBrowser(artifact, suggestedName);
}
