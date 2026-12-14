import type { CommandDefinition } from "./types.js";

const service = (
  path: string,
  method: Extract<CommandDefinition, { kind: "service" }>["method"],
  description: string,
  options: Omit<
    Extract<CommandDefinition, { kind: "service" }>,
    "kind" | "path" | "method" | "description"
  > = {},
): CommandDefinition => ({
  kind: "service",
  path: path.split(" "),
  method,
  description,
  ...options,
});

const builtin = (
  path: string,
  handler: Extract<CommandDefinition, { kind: "builtin" }>["handler"],
  description: string,
  options: Omit<
    Extract<CommandDefinition, { kind: "builtin" }>,
    "kind" | "path" | "handler" | "description"
  > = {},
): CommandDefinition => ({
  kind: "builtin",
  path: path.split(" "),
  handler,
  description,
  ...options,
});

export const COMMANDS: readonly CommandDefinition[] = [
  service(
    "climate lookup",
    "lookupClimateGrid",
    "Interpolate a supplied official-format ITU climate grid with source evidence and compatible model inputs.",
    { cliOptions: ["source"] },
  ),
  builtin("version", "version", "Print the CLI and portable-format versions."),
  builtin("diagnostics", "diagnostics", "Inspect runtime, platform, and optional project health.", {
    cliOptions: ["project", "server"],
  }),
  builtin("doctor", "diagnostics", "Alias for diagnostics.", {
    cliOptions: ["project", "server"],
  }),
  builtin("guide", "guide", "Print the embedded agent guide as Markdown."),
  builtin(
    "login",
    "login",
    "Sign in to an Ayrical RF Studio server (--server, RF_STUDIO_CLOUD_URL, or the saved default) with the OAuth device flow.",
    {
      mutation: true,
      cliOptions: ["server", "timeout", "set-default"],
    },
  ),
  builtin(
    "logout",
    "logout",
    "Remove stored Ayrical RF Studio Cloud credentials for the configured server, or for every server when none is configured.",
    {
      mutation: true,
      cliOptions: ["server"],
    },
  ),
  builtin("whoami", "whoami", "Show the signed-in user and effective cloud access.", {
    cliOptions: ["server", "timeout"],
  }),
  builtin("cloud projects", "cloud-projects", "List accessible Ayrical RF Studio Cloud projects.", {
    cliOptions: ["server", "timeout"],
  }),
  builtin(
    "cloud push",
    "cloud-push",
    "Create or update a cloud project from a portable project file.",
    {
      mutation: true,
      positionalFields: ["file"],
      cliOptions: ["server", "timeout", "org"],
    },
  ),
  builtin(
    "cloud bind",
    "cloud-bind",
    "Bind a portable project file to an existing cloud project.",
    {
      mutation: true,
      positionalFields: ["file", "projectId"],
      cliOptions: ["server", "timeout"],
    },
  ),
  builtin(
    "cloud pull",
    "cloud-pull",
    "Download a cloud project into a new portable project file.",
    {
      mutation: true,
      positionalFields: ["projectId", "file"],
      cliOptions: ["server", "timeout"],
    },
  ),
  builtin("completion", "completion", "Generate bash, zsh, fish, or PowerShell completion.", {
    positionalFields: ["shell"],
  }),
  builtin(
    "serve",
    "serve",
    "Open one writable .rfstudio file in the local browser planner. Ctrl-C stops sharing.",
    {
      positionalFields: ["file"],
      cliOptions: ["splat-terrain", "splat-bin"],
      mutation: true,
    },
  ),
  builtin("rf splat", "splat", "Run a point-to-point SPLAT! study with local SDF terrain.", {
    cliOptions: ["project", "splat-terrain", "splat-bin"],
  }),
  builtin(
    "open",
    "open",
    "Open an existing .rfstudio project with the system default application.",
    {
      mutation: false,
      positionalFields: ["file"],
    },
  ),
  // Starting the transport does not mutate planner state. `--read-only` is
  // forwarded into the MCP connection scope, where it omits and rejects writes.
  builtin(
    "mcp",
    "mcp",
    "Start the local stdio MCP server for one project file (agents connect to this).",
    {
      mutation: false,
      cliOptions: [
        "project",
        "actor-id",
        "project-ref",
        "scenario-ref",
        "scenario-mode",
        "read-only",
        "features",
      ],
    },
  ),

  builtin("project create", "project-create", "Create a new revision-zero portable project.", {
    mutation: true,
    positionalFields: ["path"],
    cliOptions: [
      "project",
      "id",
      "name",
      "description",
      "scenario-id",
      "generated-at",
      "actor-id",
      "actor-type",
    ],
  }),
  builtin("project validate", "project-validate", "Fully validate and replay a portable project.", {
    cliOptions: ["project"],
  }),
  builtin("project info", "project-info", "Show project metadata, scope, revision, and counts.", {
    cliOptions: ["project"],
  }),
  builtin("project open", "project-info", "Stateless alias for project info.", {
    cliOptions: ["project"],
  }),
  builtin("project export", "export", "Export a complete or scenario-scoped portable package.", {
    cliOptions: ["project", "format", "output", "scenario", "profile", "validation-mode"],
  }),

  service("scenario list", "listScenarios", "List scenarios."),
  service("scenario get", "getScenario", "Get a scenario summary or exact materialized state.", {
    idField: "scenario_id",
  }),
  service(
    "scenario merge preview",
    "previewScenarioMerge",
    "Review changes and conflicts before applying an alternative.",
  ),
  service(
    "scenario merge apply",
    "mergeScenario",
    "Apply an approved, explicitly reviewed alternative; stale previews are refused.",
    { mutation: true, destructive: true },
  ),
  service("scenario compare", "compareScenarios", "Compare factual scenario record counts."),
  service("scenario create", "createScenario", "Create an empty audited scenario.", {
    mutation: true,
  }),
  service("scenario clone", "cloneScenario", "Create an audited materialized scenario clone.", {
    mutation: true,
  }),
  service("scenario update", "updateScenario", "Update scenario metadata or lifecycle.", {
    mutation: true,
    idField: "scenario_id",
  }),
  service("scenario archive", "archiveScenario", "Archive a scenario without deleting it.", {
    mutation: true,
    destructive: true,
    idField: "scenario_id",
  }),

  service(
    "equipment manufacturers",
    "listManufacturerPlaceholders",
    "List the fictional manufacturer in the synthetic demonstration catalog.",
  ),
  service(
    "equipment select",
    "selectRadios",
    "Select and rank synthetic demonstration radios for path requirements.",
    { projectRequired: false },
  ),
  service("equipment list", "listEquipment", "List sourced equipment records."),
  service("equipment get", "getEquipment", "Get one sourced equipment record.", {
    idField: "equipment_id",
  }),
  service(
    "equipment validate",
    "validateEquipmentRecord",
    "Validate equipment provenance and lifecycle readiness without mutation.",
    { idField: "equipment_id" },
  ),
  service("equipment create", "createEquipmentDraft", "Create a sourced equipment draft.", {
    mutation: true,
  }),
  service("equipment update", "updateEquipmentDraft", "Update a draft equipment record.", {
    mutation: true,
    idField: "equipment_id",
  }),
  service(
    "equipment transition",
    "transitionEquipmentRecord",
    "Advance one validated equipment lifecycle step.",
    { mutation: true, idField: "equipment_id" },
  ),
  service(
    "equipment pattern preview",
    "previewAntennaPattern",
    "Preview an explicit-unit antenna pattern without mutation.",
    { cliOptions: ["source"] },
  ),
  service(
    "equipment pattern import",
    "importAntennaPattern",
    "Import a clean antenna pattern into a draft equipment record.",
    { mutation: true, destructive: true, idField: "equipment_id", cliOptions: ["source"] },
  ),

  service("site list", "listSites", "List sites."),
  service("site get", "getSite", "Get a site.", { idField: "site_id" }),
  service("site create", "createSite", "Create a site.", { mutation: true }),
  service("site update", "updateSite", "Update a site.", { mutation: true, idField: "site_id" }),
  service("site delete", "deleteSite", "Delete a site with reversible audit history.", {
    mutation: true,
    destructive: true,
    idField: "site_id",
  }),
  service("attachment add", "addAttachment", "Add an attachment from a base64 source envelope.", {
    mutation: true,
  }),
  service("attachment list", "listAttachments", "List attachment metadata."),
  service("attachment get", "getAttachment", "Get verified attachment bytes as base64.", {
    idField: "attachment_id",
  }),
  service(
    "attachment remove",
    "removeAttachment",
    "Remove attachment metadata; retain the immutable blob.",
    { mutation: true, destructive: true, idField: "attachment_id" },
  ),

  service("topology device list", "listDevices", "List devices."),
  service("topology device get", "getDevice", "Get a device.", { idField: "device_id" }),
  service("topology device create", "createDevice", "Create a device.", { mutation: true }),
  service("topology device update", "updateDevice", "Update a device.", {
    mutation: true,
    idField: "device_id",
  }),
  service("topology device delete", "deleteDevice", "Delete a device.", {
    mutation: true,
    destructive: true,
    idField: "device_id",
  }),
  service("topology interface list", "listInterfaces", "List network interfaces."),
  service("topology interface get", "getInterface", "Get a network interface.", {
    idField: "interface_id",
  }),
  service("topology interface create", "createInterface", "Create a network interface.", {
    mutation: true,
  }),
  service("topology interface update", "updateInterface", "Update a network interface.", {
    mutation: true,
    idField: "interface_id",
  }),
  service("topology interface delete", "deleteInterface", "Delete a network interface.", {
    mutation: true,
    destructive: true,
    idField: "interface_id",
  }),
  service("topology prefix list", "listIpPrefixes", "List IP prefixes."),
  service("topology prefix get", "getIpPrefix", "Get an IP prefix.", { idField: "prefix_id" }),
  service("topology prefix create", "createIpPrefix", "Create an IP prefix.", { mutation: true }),
  service("topology prefix update", "updateIpPrefix", "Update an IP prefix.", {
    mutation: true,
    idField: "prefix_id",
  }),
  service("topology prefix delete", "deleteIpPrefix", "Delete an IP prefix.", {
    mutation: true,
    destructive: true,
    idField: "prefix_id",
  }),
  service("topology address list", "listIpAddresses", "List IP addresses."),
  service("topology address get", "getIpAddress", "Get an IP address.", { idField: "address_id" }),
  service("topology address create", "createIpAddress", "Create an IP address.", {
    mutation: true,
  }),
  service("topology address update", "updateIpAddress", "Update an IP address.", {
    mutation: true,
    idField: "address_id",
  }),
  service("topology address delete", "deleteIpAddress", "Delete an IP address.", {
    mutation: true,
    destructive: true,
    idField: "address_id",
  }),

  service("link list", "listRfLinks", "List stored RF links."),
  service("link get", "getRfLink", "Get a stored RF link.", { idField: "rf_link_id" }),
  service("link create", "createRfLink", "Create a stored RF link.", { mutation: true }),
  service("link update", "updateRfLink", "Update a stored RF link.", {
    mutation: true,
    idField: "rf_link_id",
  }),
  service("link delete", "deleteRfLink", "Delete a stored RF link.", {
    mutation: true,
    destructive: true,
    idField: "rf_link_id",
  }),
  service(
    "link calculate",
    "calculateStoredRfLink",
    "Calculate stored-link distance and ideal FSPL only.",
    { idField: "rf_link_id" },
  ),

  service("rf design list", "listRfDesigns", "List durable RF design snapshots."),
  service("rf design get", "getRfDesign", "Get a durable RF design snapshot.", {
    idField: "design_id",
  }),
  service("rf design create", "createRfDesign", "Create a durable RF design snapshot.", {
    mutation: true,
  }),
  service("rf design update", "updateRfDesign", "Advance a durable RF design revision.", {
    mutation: true,
    idField: "design_id",
  }),
  service(
    "rf pmp list",
    "listPmpEvaluations",
    "List retained PMP evaluations and current/stale status.",
  ),
  service(
    "rf pmp get",
    "getPmpEvaluation",
    "Read exact PMP sector, subscriber and capacity evidence.",
    { idField: "evaluation_id" },
  ),
  service(
    "rf pmp evaluate",
    "evaluatePmpSector",
    "Persist explicit downlink PMP geometry, SINR and reconciled airtime capacity.",
    { mutation: true },
  ),
  service("rf calculation list", "listRfCalculations", "List durable RF calculations."),
  service("rf calculation get", "getRfCalculation", "Get durable RF calculation evidence.", {
    idField: "calculation_id",
  }),
  service(
    "rf calculate link",
    "calculateLink",
    "Calculate an ad-hoc spherical path, ideal FSPL, and scalar budget.",
  ),
  service(
    "rf calculate scalar",
    "calculateAndPersistScalarLinkBudget",
    "Persist an explicit scalar link-budget attempt.",
    { mutation: true },
  ),
  service(
    "rf calculate fspl",
    "calculateAndPersistStoredLinkFspl",
    "Persist ideal FSPL from a durable design snapshot.",
    { mutation: true },
  ),
  service(
    "rf itm capability",
    "getItmEngineCapability",
    "Report native ITM availability and exact model provenance.",
  ),
  service(
    "rf calculate itm",
    "calculateItmPointToPoint",
    "Persist a native NTIA ITM TLS attempt from verified terrain and explicit parameters.",
    { mutation: true },
  ),
  service(
    "rf calculate gas",
    "calculateGaseousAttenuation",
    "Persist a P.676 gaseous attenuation attempt.",
    { mutation: true },
  ),
  service(
    "rf calculate rain",
    "calculateRainAttenuation",
    "Persist a P.530/P.838 rain attenuation attempt.",
    { mutation: true },
  ),
  service(
    "rf calculate propagation",
    "calculatePropagationOutage",
    "Persist a single-hop propagation BER-outage chain; never service availability.",
    { mutation: true },
  ),
  service(
    "rf calculate multipath",
    "calculateMultipathOutage",
    "Persist a shallow/deep non-selective multipath attempt.",
    { mutation: true },
  ),
  service(
    "rf calculate diffraction",
    "calculateAverageTerrainDiffraction",
    "Persist average-terrain diffraction screening.",
    { mutation: true },
  ),
  service(
    "rf calculate clutter",
    "calculateTerrestrialClutter",
    "Persist P.2108 statistical clutter evidence.",
    { mutation: true },
  ),
  service(
    "profile analyze",
    "analyzeTerrainPackage",
    "Verify and analyze a complete terrain-profile package.",
    { cliOptions: ["source"] },
  ),
  service(
    "profile sweep",
    "sweepTerrainHeights",
    "Sweep bounded antenna-height pairs over a verified terrain profile.",
    { cliOptions: ["source"] },
  ),
  service(
    "rf coverage",
    "evaluateCoverage",
    "Screen bounded candidate/subscriber coverage using ideal free-space loss.",
  ),

  service(
    "import inspect",
    "inspectImport",
    "Inspect bounded CSV, GeoJSON, KML, KMZ, or LPP source data (--format with --source).",
    { cliOptions: ["format", "source"] },
  ),
  service(
    "import preview",
    "previewImport",
    "Preview an explicitly mapped import (--format with --source).",
    { cliOptions: ["format", "source"] },
  ),
  service("import apply", "applyImport", "Apply a clean import as one transaction.", {
    mutation: true,
    destructive: true,
    cliOptions: ["format", "source"],
  }),
  service(
    "import project",
    "importProjectPackage",
    "Apply same-project package state as one transaction.",
    { mutation: true, destructive: true, cliOptions: ["source"] },
  ),

  builtin("export package", "export", "Export a portable project package.", {
    cliOptions: ["project", "output", "scenario"],
  }),
  builtin("export geojson", "export", "Export deterministic customer-safe GeoJSON by default.", {
    cliOptions: ["project", "output", "scenario", "profile", "validation-mode"],
  }),
  builtin("export kml", "export", "Export deterministic customer-safe KML by default.", {
    cliOptions: ["project", "output", "scenario", "profile", "validation-mode"],
  }),
  builtin("export lpp", "export", "Export a native LINKPlanner .lpp project (bzip2 SQLite).", {
    cliOptions: ["project", "output", "scenario", "profile", "validation-mode"],
  }),
  service(
    "report assessment",
    "generatePtpAssessment",
    "Review PTP evidence, gaps and assigned equipment. Bundled parts are synthetic.",
    { generatedAt: true, cliOptions: ["output"] },
  ),
  service(
    "report bom",
    "generateBomReport",
    "Generate an equipment inventory and a procurement example using synthetic parts.",
    { generatedAt: true, cliOptions: ["output"] },
  ),
  service(
    "report licensing",
    "generateUsLicensingWorksheet",
    "Generate a U.S. planning worksheet, not an FCC filing.",
    { generatedAt: true, cliOptions: ["output"] },
  ),
  service(
    "report acceptance",
    "generateAcceptanceTestPackage",
    "Generate blank not-tested acceptance sheets.",
    { generatedAt: true, cliOptions: ["output"] },
  ),
  service(
    "report capacity",
    "generateCapacityReport",
    "Generate a report from explicit sourced capacity inputs.",
    { generatedAt: true, cliOptions: ["output"] },
  ),

  builtin("dataset list", "dataset-list", "List the versioned regional dataset registry."),
  builtin(
    "dataset discover",
    "dataset-discover",
    "Discover allowlisted USGS TNM elevation products.",
  ),
  builtin(
    "dataset download",
    "dataset-download",
    "Cache one reviewed USGS TNM GeoTIFF through the native safety boundary, using the size the download host reports.",
    { mutation: true, cliOptions: ["cache-dir", "policy-path"] },
  ),
  builtin(
    "terrain extract",
    "terrain-extract",
    "Extract an offline WGS84 GeoTIFF crop into a checksummed terrain profile, preserving datum and coverage gaps.",
    { cliOptions: ["output"] },
  ),
  builtin(
    "terrain acquire",
    "terrain-acquire",
    "Acquire a checksummed terrain profile from the fixed USGS EPQS endpoint.",
    { cliOptions: ["project", "output"] },
  ),
  builtin(
    "dataset status",
    "dataset-status",
    "Inspect one exact product cache entry without changing disk; confirms the size with the download host when reachable and reports an unreconciled entry when it is not.",
    { cliOptions: ["cache-dir", "policy-path"] },
  ),
  builtin(
    "dataset inventory",
    "dataset-inventory",
    "List the managed cache's complete, partial, and abandoned entries offline.",
    { cliOptions: ["cache-dir", "policy-path"] },
  ),
  builtin(
    "dataset discard",
    "dataset-discard",
    "Delete one reviewed product's cached and partial bytes from the managed cache.",
    { mutation: true, destructive: true, cliOptions: ["cache-dir", "policy-path"] },
  ),

  service("history list", "listTransactions", "List newest audit transactions first.", {
    cliOptions: ["offset", "limit"],
  }),
  service("history show", "getTransaction", "Show an exact audit transaction.", {
    idField: "transaction_id",
  }),
  builtin("history diff", "history-diff", "Compare revisions or show one transaction's events.", {
    idField: "transaction_id",
    cliOptions: [
      "project",
      "from",
      "to",
      "max-changes",
      "max-paths-per-change",
      "max-serialized-bytes",
    ],
  }),
  builtin("history state", "history-state", "Reconstruct exact project state at one revision.", {
    cliOptions: ["project", "revision"],
  }),
  builtin(
    "history status",
    "history-status",
    "Show ledger head status; there is no dirty working tree.",
    { cliOptions: ["project"] },
  ),
  service(
    "history undo",
    "revertTransaction",
    "Append a compensating transaction for an earlier transaction.",
    { mutation: true, destructive: true, idField: "transaction_id" },
  ),
  service("history revision list", "listNamedRevisions", "List immutable named revisions.", {
    cliOptions: ["offset", "limit"],
  }),
  service("history revision show", "getNamedRevision", "Show one immutable named revision.", {
    idField: "revision_id",
  }),
  service("history revision create", "createNamedRevision", "Name the current project revision.", {
    mutation: true,
    cliOptions: ["name", "description", "scenario-id"],
  }),
  builtin(
    "history revision diff",
    "history-revision-diff",
    "Compare two immutable named revisions.",
    {
      positionalFields: ["left_revision_id", "right_revision_id"],
      cliOptions: ["project", "max-changes", "max-paths-per-change", "max-serialized-bytes"],
    },
  ),
  service(
    "history revision restore",
    "restoreScenarioFromRevision",
    "Restore historical scenario work as a new current scenario.",
    { mutation: true, idField: "revision_id" },
  ),
] as const;

export function resolveCommand(positionals: readonly string[]):
  | {
      definition: CommandDefinition;
      trailing: string[];
    }
  | undefined {
  const matches = COMMANDS.filter((command) =>
    command.path.every((part, index) => positionals[index] === part),
  ).sort((left, right) => right.path.length - left.path.length);
  const definition = matches[0];
  if (!definition) return undefined;
  return { definition, trailing: positionals.slice(definition.path.length) };
}

export function commandName(command: CommandDefinition): string {
  return command.path.join(" ");
}
