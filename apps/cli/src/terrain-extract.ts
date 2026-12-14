import { createHash } from "node:crypto";
import {
  createTerrainProfilePackage,
  extractGeoTiffTerrainProfile,
  serializeTerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { parseBuiltinInput, terrainExtractInputSchema } from "./contracts.js";
import { readJsonObject, writeNewArtifact } from "./io.js";
import { EXIT } from "./output.js";
import { CliError, type CliOptions } from "./types.js";

export async function terrainExtract(options: CliOptions) {
  if (!options.output)
    throw new CliError("validation_failed", "--output is required", EXIT.validation);
  if (options.output === "-" && options.json)
    throw new CliError(
      "usage_error",
      "--json cannot be combined with raw artifact output to standard output",
      EXIT.usage,
    );
  const input = parseBuiltinInput(terrainExtractInputSchema, await readJsonObject(options));
  const bytes = Buffer.from(input.source.content, "base64");
  if (bytes.toString("base64") !== input.source.content)
    throw new CliError(
      "validation_failed",
      "GeoTIFF source.content must be canonical base64",
      EXIT.validation,
    );
  const digest = createHash("sha256").update(bytes).digest("hex");
  const profile = await extractGeoTiffTerrainProfile({
    id: `terrain-${createHash("sha256")
      .update(JSON.stringify([digest, input.from, input.to, input.target_spacing_m ?? 100]))
      .digest("hex")
      .slice(0, 24)}`,
    linkId: input.link_id ?? "adhoc",
    bytes,
    datasetName: input.source.name,
    retrievedAt: input.source.retrieved_at,
    expectedVerticalCrs: input.expected_vertical_crs,
    ...(input.source.sha256 === undefined ? {} : { expectedSha256: input.source.sha256 }),
    start: input.from,
    end: input.to,
    targetSpacingMeters: input.target_spacing_m ?? 100,
    maxSamples: input.max_samples ?? 512,
  });
  const content = serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
  if (options.output === "-") {
    process.stdout.write(content);
    return { outputWritten: true as const };
  }
  const outputPath = await writeNewArtifact(options.output, content);
  return {
    data: {
      output_path: outputPath,
      profile_id: profile.id,
      link_id: profile.linkId,
      sample_count: profile.samples.length,
      complete: profile.diagnostics.complete,
      missing_sample_count: profile.diagnostics.missingSampleCount,
      diagnostics: profile.diagnostics,
      source_sha256: digest,
      vertical_crs: input.expected_vertical_crs,
      resampling: "nearest-neighbor",
      byte_length: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
    },
  };
}
