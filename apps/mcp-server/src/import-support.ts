import { type ImportSource, MAX_IMPORT_SOURCE_BYTES } from "@ayrical-rf/import-core";

export {
  assertApplicableSitePreview,
  importApplicationIssues,
  importCommands,
  importLinkResolutions,
  networkCidr,
  normalizedLink,
  normalizedSite,
} from "@ayrical-rf/import-project";

import {
  canonicalEqual,
  cloneJson,
  getEntityCollection,
  type ProjectCommand,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { assertBoundedText, ENTITY_TYPES } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ExternalImportSourceInput } from "./service-types.js";

const MAX_BASE64_IMPORT_CONTENT_LENGTH = Math.ceil(MAX_IMPORT_SOURCE_BYTES / 3) * 4;

function sourceTooLarge(decodedByteLength: number): McpServiceError {
  return new McpServiceError(
    "validation_failed",
    `SOURCE_TOO_LARGE: Import source decoded size is ${decodedByteLength} bytes; the 10 MiB decoded limit is ${MAX_IMPORT_SOURCE_BYTES} bytes.`,
  );
}

function base64DecodedByteLength(content: string): number {
  const paddingBytes = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
  return Math.floor((content.length * 3) / 4) - paddingBytes;
}

function hasCanonicalBase64Characters(content: string): boolean {
  let paddingStarted = false;
  let paddingLength = 0;
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    if (code === 61) {
      paddingStarted = true;
      paddingLength += 1;
      if (paddingLength > 2) return false;
      continue;
    }
    const isBase64Character =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (paddingStarted || !isBase64Character) return false;
  }
  return true;
}

export function assertSameProject(before: ProjectState, after: ProjectState): void {
  if (before.project.id !== after.project.id) {
    throw new McpServiceError(
      "dependency_conflict",
      `Import project ID '${after.project.id}' does not match scoped project '${before.project.id}'`,
    );
  }
}

export function stateDiffCommands(before: ProjectState, after: ProjectState): ProjectCommand[] {
  const commands: ProjectCommand[] = [];
  if (!canonicalEqual(before.project, after.project)) {
    commands.push({ type: "update-project", project: cloneJson(after.project) });
  }
  for (const entityType of ENTITY_TYPES) {
    const beforeEntities = new Map(
      getEntityCollection(before, entityType).map((entity) => [entity.id, entity]),
    );
    const afterEntities = new Map(
      getEntityCollection(after, entityType).map((entity) => [entity.id, entity]),
    );
    for (const id of beforeEntities.keys()) {
      if (!afterEntities.has(id))
        commands.push({ type: "delete-entity", entityType, entityId: id });
    }
    for (const [id, entity] of afterEntities) {
      if (!canonicalEqual(beforeEntities.get(id), entity)) {
        commands.push({ type: "put-entity", entityType, entity } as ProjectCommand);
      }
    }
  }
  return commands;
}

export function importSource(input: ExternalImportSourceInput): ImportSource {
  const decodedByteLength =
    input.encoding === "utf8"
      ? Buffer.byteLength(input.content, "utf8")
      : base64DecodedByteLength(input.content);
  if (
    decodedByteLength > MAX_IMPORT_SOURCE_BYTES ||
    (input.encoding === "base64" && input.content.length > MAX_BASE64_IMPORT_CONTENT_LENGTH)
  ) {
    throw sourceTooLarge(decodedByteLength);
  }
  if (input.file_name !== undefined) assertBoundedText(input.file_name, "file_name", 512);
  if (input.encoding === "utf8") {
    if (input.content.length === 0)
      throw new McpServiceError("validation_failed", "Import source content must not be empty");
    const bytes = new TextEncoder().encode(input.content);
    return input.file_name === undefined ? { bytes } : { bytes, fileName: input.file_name };
  }
  if (
    input.content.length === 0 ||
    input.content.length % 4 !== 0 ||
    !hasCanonicalBase64Characters(input.content)
  )
    throw new McpServiceError("validation_failed", "Import source is not canonical base64");
  const bytes = Buffer.from(input.content, "base64");
  if (bytes.toString("base64") !== input.content)
    throw new McpServiceError("validation_failed", "Import source is not canonical base64");
  return input.file_name === undefined ? { bytes } : { bytes, fileName: input.file_name };
}
