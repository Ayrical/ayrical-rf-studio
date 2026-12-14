import {
  plannerServiceInputFields,
  plannerServicePayloadJsonSchema,
  SERVICE_WRITE_ENVELOPE_FIELDS,
} from "@ayrical-rf/mcp-server/application";
import {
  LEGACY_PORTABLE_FORMAT_VERSIONS,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
} from "@ayrical-rf/project-core";
import type { UsgsTnmElevationDataset } from "@ayrical-rf/terrain-core";
import { z } from "zod";
import { CLI_OPTION_SPECS } from "./arguments.js";
import { commandName } from "./commands.js";
import { datasetDiscardInputSchema, datasetProductInputSchema } from "./dataset-native.js";
import { EXIT } from "./output.js";
import { splatInputSchema } from "./splat.js";
import {
  CliError,
  type CliOptionName,
  type CommandDefinition,
  type ServiceMethod,
} from "./types.js";

export type CliOptionRequirement = "required" | "required-or-inferred" | "conditional" | "optional";

export interface CliOptionContract {
  name: CliOptionName;
  flags: string[];
  value_name: string | null;
  requirement: CliOptionRequirement;
  description: string;
}

/**
 * The published per-command contract. `rf-studio <command> --help --json` returns
 * this object verbatim, so every field here is an agent-facing promise: it must
 * be derived from the same declarations the runtime enforces, never restated by
 * hand. See apps/cli/test/command-contract.test.ts, which checks each promise
 * against observed behavior.
 */
export interface HelpContract {
  name: string;
  description: string;
  kind: string;
  mutation: boolean;
  destructive: boolean;
  positional_id_field: string | null;
  positional_fields: string[];
  required_input_fields: string[];
  input_fields: string[];
  input_schema: Record<string, unknown> | null;
  options: CliOptionContract[];
  option_schema: Record<string, unknown>;
}

type BuiltinHandler = Extract<CommandDefinition, { kind: "builtin" }>["handler"];

/**
 * What a builtin accepts through `--input`/`--input-json`. `accepts` drives the
 * runtime rejection of JSON input, so a builtin that reads a payload cannot
 * publish an empty contract and a builtin that ignores one cannot pretend to
 * read it.
 */
export interface BuiltinInputContract {
  readonly accepts: boolean;
  readonly fields: readonly string[];
  readonly jsonSchema: Record<string, unknown> | null;
}

const WRITE_ENVELOPE_FIELDS = new Set<string>(SERVICE_WRITE_ENVELOPE_FIELDS);

/** Service payload fields; the write envelope stays in command options. */
export function cliServiceInputFields(method: ServiceMethod): string[] {
  return plannerServiceInputFields(method).filter((field) => !WRITE_ENVELOPE_FIELDS.has(field));
}

const coordinate = z
  .object({ latitude: z.number().finite(), longitude: z.number().finite() })
  .strict();

/**
 * Terrain acquisition accepts one endpoint pair. Sample-planning bounds stay in
 * terrain-core so the CLI cannot drift from the engine that enforces them.
 */
export const terrainAcquireInputSchema = z
  .object({
    from_site_id: z.string().min(1).max(256).optional(),
    to_site_id: z.string().min(1).max(256).optional(),
    from: coordinate.optional(),
    to: coordinate.optional(),
    link_id: z.string().min(1).max(256).optional(),
    target_spacing_m: z.number().finite().optional(),
    max_samples: z.number().int().optional(),
  })
  .strict();

/** Offline raster bytes are explicit; no filesystem path or network fetch is implicit. */
export const terrainExtractInputSchema = z
  .object({
    source: z
      .object({
        format: z.literal("geotiff"),
        encoding: z.literal("base64"),
        content: z
          .string()
          .min(12)
          .max(Math.ceil((7 * 1024 * 1024) / 3) * 4),
        name: z.string().min(1).max(256),
        retrieved_at: z.string().datetime(),
        sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .strict(),
    from: coordinate,
    to: coordinate,
    link_id: z.string().min(1).max(256).optional(),
    expected_vertical_crs: z.union([z.literal(5703), z.literal(5773), z.literal(3855)]),
    target_spacing_m: z.number().finite().min(10).max(10000).optional(),
    max_samples: z.number().int().min(3).max(4096).optional(),
  })
  .strict();

/**
 * TNM discovery is camelCase because its bounds and products are the provider's
 * own vocabulary, round-tripped verbatim into `dataset download`. Publishing the
 * schema is what makes that discoverable without reading source.
 */
const DISCOVERY_DATASETS = [
  "1-arc-second",
  "1/3-arc-second",
] as const satisfies readonly UsgsTnmElevationDataset[];

export const datasetDiscoverInputSchema = z
  .object({
    minimumLongitude: z.number().finite(),
    minimumLatitude: z.number().finite(),
    maximumLongitude: z.number().finite(),
    maximumLatitude: z.number().finite(),
    dataset: z.enum(DISCOVERY_DATASETS),
    maximumResults: z.number().int().min(1).max(100).optional(),
  })
  .strict();

const NO_INPUT: BuiltinInputContract = { accepts: false, fields: [], jsonSchema: null };

function payloadContract(schema: z.ZodObject): BuiltinInputContract {
  return {
    accepts: true,
    fields: Object.keys(schema.shape),
    jsonSchema: z.toJSONSchema(schema) as Record<string, unknown>,
  };
}

const datasetProductContract = payloadContract(datasetProductInputSchema);

/**
 * Exhaustive by construction: a new builtin handler fails to typecheck until it
 * declares what it accepts.
 */
export const BUILTIN_INPUT_CONTRACTS: Record<BuiltinHandler, BuiltinInputContract> = {
  version: NO_INPUT,
  diagnostics: NO_INPUT,
  guide: NO_INPUT,
  login: NO_INPUT,
  logout: NO_INPUT,
  whoami: NO_INPUT,
  "cloud-projects": NO_INPUT,
  "cloud-push": NO_INPUT,
  "cloud-pull": NO_INPUT,
  "cloud-bind": NO_INPUT,
  completion: NO_INPUT,
  mcp: NO_INPUT,
  serve: NO_INPUT,
  splat: payloadContract(splatInputSchema),
  open: NO_INPUT,
  "project-create": NO_INPUT,
  "project-validate": {
    accepts: true,
    fields: ["format", "formatVersion", "transactions", "snapshots"],
    jsonSchema: {
      type: "object",
      description:
        "Complete portable Ayrical RF Studio project document - the same bytes as the --project file, not a per-field command payload.",
      required: ["format", "formatVersion", "transactions", "snapshots"],
      properties: {
        format: { const: PORTABLE_FORMAT },
        formatVersion: {
          type: "integer",
          enum: [...LEGACY_PORTABLE_FORMAT_VERSIONS, PORTABLE_FORMAT_VERSION],
        },
        transactions: { type: "array" },
        snapshots: { type: "array" },
      },
      additionalProperties: true,
    },
  },
  "project-info": NO_INPUT,
  export: NO_INPUT,
  "dataset-list": NO_INPUT,
  "dataset-discover": payloadContract(datasetDiscoverInputSchema),
  "dataset-download": datasetProductContract,
  "dataset-status": datasetProductContract,
  "dataset-discard": payloadContract(datasetDiscardInputSchema),
  "dataset-inventory": NO_INPUT,
  "terrain-acquire": payloadContract(terrainAcquireInputSchema),
  "terrain-extract": payloadContract(terrainExtractInputSchema),
  "history-state": NO_INPUT,
  "history-status": NO_INPUT,
  "history-diff": {
    accepts: true,
    fields: [
      ...cliServiceInputFields("getTransaction"),
      ...cliServiceInputFields("compareProjectRevisions"),
    ],
    jsonSchema: {
      anyOf: [
        plannerServicePayloadJsonSchema("getTransaction"),
        plannerServicePayloadJsonSchema("compareProjectRevisions"),
      ],
    },
  },
  "history-revision-diff": {
    accepts: true,
    fields: cliServiceInputFields("compareNamedRevisions"),
    jsonSchema: plannerServicePayloadJsonSchema("compareNamedRevisions"),
  },
};

export function builtinAcceptsJsonInput(handler: BuiltinHandler): boolean {
  return BUILTIN_INPUT_CONTRACTS[handler].accepts;
}

const COMMON_OPTIONS = [
  "json",
  "quiet",
  "verbose",
  "help",
] as const satisfies readonly CliOptionName[];

function optionRequirement(
  definition: CommandDefinition,
  name: CliOptionName,
): CliOptionRequirement {
  if (
    definition.kind === "builtin" &&
    definition.handler === "splat" &&
    (name === "splat-terrain" || name === "input")
  )
    return "required";
  if (definition.kind === "builtin" && definition.handler === "project-create") {
    if (name === "project" || name === "actor-id") return "required";
    if (name === "id" || name === "name") return "required-or-inferred";
  }
  if (definition.kind === "builtin" && definition.handler === "mcp") {
    if (name === "project" || name === "actor-id") return "required";
  }
  if (
    definition.kind === "builtin" &&
    (definition.handler === "terrain-acquire" || definition.handler === "terrain-extract") &&
    name === "output"
  ) {
    return "required";
  }
  if (
    definition.kind === "builtin" &&
    definition.handler === "history-state" &&
    name === "revision"
  ) {
    return "required";
  }
  if (definition.kind === "service" && definition.mutation === true) {
    if (name === "actor-id" || name === "reason") return "required";
    if (name === "idempotency-key" || name === "yes") return "conditional";
  }
  if (name === "project") {
    if (
      definition.kind === "builtin" &&
      (definition.handler === "terrain-acquire" || definition.handler === "project-validate")
    ) {
      return "conditional";
    }
    return "required";
  }
  if (definition.kind === "service" && definition.generatedAt === true && name === "generated-at") {
    return "conditional";
  }
  return "optional";
}

function commandOptionNames(
  definition: CommandDefinition,
  input: BuiltinInputContract | { fields: string[]; jsonSchema: Record<string, unknown> },
): CliOptionName[] {
  const names: CliOptionName[] = [];
  const add = (...candidates: readonly CliOptionName[]) => {
    for (const candidate of candidates) if (!names.includes(candidate)) names.push(candidate);
  };
  if (definition.kind === "service" && definition.projectRequired !== false) add("project");
  add(...(definition.cliOptions ?? []));
  if (definition.kind === "service") add("scenario");
  if (input.fields.length > 0) add("input");
  if (definition.kind === "service" && definition.generatedAt === true) add("generated-at");
  if (definition.kind === "service" && definition.mutation === true) {
    add("actor-id", "actor-type", "expected-revision", "idempotency-key", "reason");
  }
  if (definition.mutation === true) add("read-only", "dry-run");
  if (definition.destructive === true) add("yes");
  add(...COMMON_OPTIONS);
  return names;
}

function optionContract(
  definition: CommandDefinition,
  input: BuiltinInputContract | { fields: string[]; jsonSchema: Record<string, unknown> },
): CliOptionContract[] {
  return commandOptionNames(definition, input).map((name) => {
    const spec = CLI_OPTION_SPECS[name];
    const requirement = optionRequirement(definition, name);
    let description = spec.description;
    if (definition.kind === "builtin" && definition.handler === "project-create") {
      if (name === "project") description = "New project path; may instead be supplied as <path>.";
      if (name === "id")
        description = "Project ID; defaults to a slug of the project filename stem.";
      if (name === "name") description = "Project name; defaults to the project filename stem.";
      if (name === "actor-id") {
        description =
          "Stable audit identity; creation records authorship even though genesis has no retry envelope.";
      }
    }
    if (definition.kind === "service" && name === "idempotency-key") {
      description = "Stable retry key; required when --actor-type is agent.";
    }
    if (
      definition.kind === "service" &&
      definition.method === "lookupClimateGrid" &&
      name === "source"
    ) {
      description =
        "Official ITU grid file (40 MiB maximum). Supplies source.content, file_name and utf8 encoding; supply source.retrieved_at in JSON. Cannot combine with JSON source.content.";
    }
    if (definition.destructive === true && name === "yes") {
      description = "Required noninteractively unless --dry-run is used.";
    }
    return {
      name,
      flags: [...spec.flags],
      value_name: spec.valueName ?? null,
      requirement,
      description,
    };
  });
}

function optionSchema(options: readonly CliOptionContract[]): Record<string, unknown> {
  const integerOptions = new Set<CliOptionName>([
    "expected-revision",
    "revision",
    "from",
    "to",
    "max-changes",
    "max-paths-per-change",
    "max-serialized-bytes",
    "offset",
    "limit",
    "timeout",
  ]);
  const properties = Object.fromEntries(
    options.map((option) => [
      option.name.replaceAll("-", "_"),
      {
        type:
          option.value_name === null
            ? "boolean"
            : integerOptions.has(option.name)
              ? "integer"
              : "string",
        description: option.description,
        "x-cli-flags": option.flags,
        "x-requirement": option.requirement,
      },
    ]),
  );
  return {
    type: "object",
    required: options
      .filter(({ requirement }) => requirement === "required")
      .map(({ name }) => name.replaceAll("-", "_")),
    properties,
    additionalProperties: false,
  };
}

function requiredInputFields(schema: Record<string, unknown> | null): string[] {
  if (!schema || !Array.isArray(schema.required)) return [];
  return schema.required.filter((field): field is string => typeof field === "string");
}

/** Validate a builtin payload against the schema published in its contract. */
export function parseBuiltinInput<Schema extends z.ZodType>(
  schema: Schema,
  raw: unknown,
): z.infer<Schema> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new CliError(
      "validation_failed",
      "Input does not match this command's published input_schema",
      EXIT.validation,
      parsed.error.issues,
    );
  }
  return parsed.data;
}

/** The single source of the published contract for every command kind. */
export function commandContract(definition: CommandDefinition): HelpContract {
  const input =
    definition.kind === "service"
      ? {
          fields: cliServiceInputFields(definition.method),
          jsonSchema: plannerServicePayloadJsonSchema(definition.method),
        }
      : BUILTIN_INPUT_CONTRACTS[definition.handler];
  const options = optionContract(definition, input);
  return {
    name: commandName(definition),
    description: definition.description,
    kind: definition.kind,
    mutation: definition.mutation === true,
    destructive: definition.destructive === true,
    positional_id_field: definition.idField ?? null,
    positional_fields:
      definition.idField !== undefined
        ? [definition.idField]
        : definition.kind === "builtin"
          ? [...(definition.positionalFields ?? [])]
          : [],
    required_input_fields: requiredInputFields(input.jsonSchema),
    input_fields: [...input.fields],
    input_schema: input.jsonSchema,
    options,
    option_schema: optionSchema(options),
  };
}
