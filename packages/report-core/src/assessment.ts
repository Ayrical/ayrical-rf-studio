import type { CatalogRecordBase, CatalogRecordPin } from "@ayrical-rf/catalog-core";
import {
  checksum,
  currentScalarLinkBudget,
  effectiveRfCalculation,
  latestRfCalculation,
  type ProjectState,
  type RfCalculationRecord,
  type RfDesignRecord,
  type RfLink,
} from "@ayrical-rf/project-core";
import {
  PROPAGATION_LIMITATION,
  PROPAGATION_MODEL_ID,
  propagationAssessment,
} from "./assessment-propagation.js";
import type {
  AssessmentAction,
  AssessmentCatalogSource,
  AssessmentEvidence,
  AssessmentMetric,
  PtpAssessmentOptions,
  PtpAssessmentReport,
} from "./assessment-types.js";
import { createReportContext, generateBomReport, reportIdentifiers } from "./reports.js";

const LIMITATIONS = [
  "This review collects recorded evidence; it does not run RF calculations or certify a design.",
  "Basic transmission loss and scalar received power do not establish achieved availability, throughput, sector capacity, or interference performance.",
  "Confirm terrain and obstruction surveys, structural and wind loading, permits, spectrum coordination, installation details, and field acceptance before construction or activation.",
];
const SCALAR_INPUTS = [
  "transmitPowerDbm",
  "transmitterCableLossDb",
  "transmitterMiscellaneousLossDb",
  "transmitterAntennaGainDbi",
  "pathLossDb",
  "receiverAntennaGainDbi",
  "receiverCableLossDb",
  "receiverMiscellaneousLossDb",
  "receiverSensitivityDbm",
];
function number(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function metrics(record: RfCalculationRecord): AssessmentMetric[] {
  const definitions: Array<[string, string, "dB" | "dBm"]> =
    record.model.id === "scalar-link-budget"
      ? [
          ["receivedPowerDbm", "Received power A to B", "dBm"],
          ["fadeMarginDb", "Fade margin A to B", "dB"],
        ]
      : record.model.id === "ntia-itm-point-to-point"
        ? [["basicTransmissionLossDb", "ITM basic transmission loss", "dB"]]
        : record.model.id === "free-space-path-loss"
          ? [["pathLossDb", "Free-space path loss", "dB"]]
          : [];
  return definitions.flatMap(([key, label, unit]) => {
    const value = number(record.outputs, key);
    return value === undefined ? [] : [{ label, value, unit }];
  });
}
// Compare explicit declarations only. A report must not recompute a path or infer absent inputs.
function pathContradicts(
  record: RfCalculationRecord,
  design: RfDesignRecord | undefined,
  link: RfLink,
): boolean {
  const frequencies = [
    design?.path.frequencyMHz,
    number(record.inputs, "frequencyMHz"),
    number(record.inputs, "frequencyMhz"),
  ];
  const hz = number(record.inputs, "frequencyHz");
  if (hz !== undefined) frequencies.push(hz / 1_000_000);
  const linkFrequency = link.frequencyMHz;
  if (
    linkFrequency !== undefined &&
    frequencies.some((value) => value !== undefined && Math.abs(value - linkFrequency) > 0.000_001)
  )
    return true;
  if (
    link.channelWidthMHz !== undefined &&
    design?.path.channelWidthMHz !== undefined &&
    Math.abs(link.channelWidthMHz - design.path.channelWidthMHz) > 0.000_001
  )
    return true;
  const distance = number(record.inputs, "distanceMeters");
  return (
    distance !== undefined &&
    design?.path.distanceKm !== undefined &&
    Math.abs(distance - design.path.distanceKm * 1000) > 0.01
  );
}
export function generatePtpAssessment(
  state: ProjectState,
  generatedAt: string,
  options: PtpAssessmentOptions,
): PtpAssessmentReport {
  if (!Number.isSafeInteger(options.sourceRevision) || options.sourceRevision < 0)
    throw new Error("sourceRevision must be a nonnegative revision");
  const profile = options.securityProfile ?? "customer";
  const selected = state.rfLinks.filter(
    (link) => options.linkId === undefined || link.id === options.linkId,
  );
  if (options.linkId !== undefined && selected.length === 0)
    throw new Error("The selected link is not present in the report scope");
  if (
    options.linkId !== undefined &&
    !(["ptp", "unlicensed", "licensed-microwave"] as string[]).includes(selected[0]?.kind ?? "")
  )
    throw new Error("PTP assessment requires a point-to-point link");
  const selectedLinks = selected.filter(({ kind }) =>
    ["ptp", "unlicensed", "licensed-microwave"].includes(kind),
  );
  const includedScenarios = state.scenarios
    .filter(
      (scenario) =>
        options.linkId === undefined ||
        selectedLinks.some((link) => link.scenarioId === scenario.id),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const scenarioIds = new Map(
    includedScenarios.map((scenario, index) => [
      scenario.id,
      profile === "internal" ? scenario.id : `scenario-${index + 1}`,
    ]),
  );
  const scenarios = includedScenarios.map((scenario) => ({
    id: scenarioIds.get(scenario.id) as string,
    name: scenario.name,
  }));
  const selectedIds = new Set(selectedLinks.map(({ id }) => id));
  const selectedDeviceIds = new Set(
    selectedLinks
      .flatMap((link) => [link.endpointA.deviceId, link.endpointB.deviceId])
      .filter((id): id is string => id !== undefined),
  );
  // A single-link BOM includes only its explicit endpoint devices/antennas. It must
  // not count unrelated co-located equipment or all equipment at the same site.
  const bomState =
    options.linkId === undefined
      ? state
      : {
          ...state,
          rfLinks: selectedLinks,
          devices: state.devices.filter(({ id }) => selectedDeviceIds.has(id)),
        };
  const ids = reportIdentifiers(bomState, profile);
  const bom = generateBomReport(bomState, generatedAt, options);
  const links = selectedLinks
    .map((link) => {
      const gaps: AssessmentAction[] = [];
      const add = (
        code: string,
        message: string,
        priority: AssessmentAction["priority"] = "complete-design",
      ) => gaps.push({ priority, code, message, linkId: ids.link(link.id) });
      const candidates = state.rfCalculations.filter(({ rfLinkId }) => rfLinkId === link.id);
      const modelIds = [...new Set(candidates.map(({ model }) => model.id))].sort();
      const scalarCandidate = currentScalarLinkBudget(state, link, options.calculationCommitOrder);
      const scalar =
        scalarCandidate &&
        !pathContradicts(
          scalarCandidate,
          state.rfDesigns.find(({ id }) => id === scalarCandidate.designId),
          link,
        )
          ? scalarCandidate
          : undefined;
      const evidence = modelIds.flatMap((modelId) => {
        const latest = latestRfCalculation(
          candidates.filter(({ model }) => model.id === modelId),
          options.calculationCommitOrder,
        );
        if (!latest) return [];
        const record = effectiveRfCalculation(state, latest);
        const design = state.rfDesigns.find(({ id }) => id === record.designId);
        let status: AssessmentEvidence["status"] = record.status;
        const propagation =
          modelId === PROPAGATION_MODEL_ID && status === "complete"
            ? propagationAssessment(record, design, link, profile === "internal")
            : undefined;
        if (
          (status === "complete" || status === "partial") &&
          (propagation?.contradictory ||
            design?.status === "superseded" ||
            pathContradicts(record, design, link) ||
            (modelId === "scalar-link-budget" && scalar?.id !== record.id))
        )
          status = "contradictory";
        const usable =
          status === "complete" || (status === "partial" && modelId !== PROPAGATION_MODEL_ID);
        if (!usable)
          add(
            `evidence-${status}`,
            `${link.name}: latest ${modelId} evidence is ${status}; its numeric results are withheld.`,
            "resolve-evidence",
          );
        if (status === "partial")
          add(
            "evidence-partial",
            modelId === PROPAGATION_MODEL_ID
              ? `${link.name}: propagation evidence is partial; a complete consistent chain is required before showing its annual estimate.`
              : `${link.name}: ${modelId} has missing inputs; only its recorded finite values are shown.`,
          );
        const assumptions: Record<string, number | string | boolean> =
          usable && propagation ? { ...propagation.assumptions } : {};
        if (usable)
          for (const key of modelId === "scalar-link-budget"
            ? SCALAR_INPUTS
            : [
                "frequencyMHz",
                "frequencyMhz",
                "frequencyHz",
                "distanceMeters",
                "txHeightMeters",
                "rxHeightMeters",
                "radioClimate",
                "refractivityNUnits",
                "polarization",
                "relativePermittivity",
                "conductivitySPerMeter",
              ]) {
            const value = record.inputs[key];
            if (
              (typeof value === "number" && Number.isFinite(value)) ||
              typeof value === "string" ||
              typeof value === "boolean"
            )
              assumptions[key] = value;
          }
        const variability = record.inputs.variability;
        if (
          usable &&
          modelId === "ntia-itm-point-to-point" &&
          variability &&
          typeof variability === "object" &&
          !Array.isArray(variability)
        ) {
          for (const key of [
            "mode",
            "timePercent",
            "locationPercent",
            "situationPercent",
            "excludeLocationVariability",
            "excludeSituationVariability",
          ]) {
            const value = variability[key];
            if (
              (typeof value === "number" && Number.isFinite(value)) ||
              typeof value === "string" ||
              typeof value === "boolean"
            )
              assumptions[`variability.${key}`] = value;
          }
        }
        return [
          {
            calculationId: ids.calculation(record.id),
            designId: ids.design(record.designId),
            designRevision: record.designRevision,
            model: record.model,
            status,
            inputChecksum: record.inputChecksum,
            dependencyFingerprint: record.dependencyFingerprint,
            metrics: usable ? (propagation?.metrics ?? metrics(record)) : [],
            assumptions,
            missingInputs: record.missingInputs.map(({ path }) => path),
            warningCount: record.warnings.length,
            limitations:
              modelId === PROPAGATION_MODEL_ID
                ? usable
                  ? (propagation?.limitations ?? [PROPAGATION_LIMITATION])
                  : [PROPAGATION_LIMITATION]
                : modelId === "scalar-link-budget"
                  ? [
                      "Path loss is a caller-supplied input; this report does not establish its physical model or source.",
                    ]
                  : [],
            references: [
              ...(usable ? (propagation?.references ?? []) : []),
              ...record.references.map((ref) => ({
                kind: ref.kind,
                ...(ref.checksum ? { checksum: ref.checksum } : {}),
                ...(ref.coverage ? { coverage: ref.coverage } : {}),
                ...(profile === "internal"
                  ? { source: ref.source, ...(ref.uri ? { uri: ref.uri } : {}) }
                  : {}),
              })),
            ],
            ...(profile === "internal"
              ? { provenance: record.provenance, warnings: record.warnings }
              : {}),
          } satisfies AssessmentEvidence,
        ];
      });
      if (!evidence.length)
        add(
          "no-rf-evidence",
          `${link.name}: no durable RF calculation has been recorded.`,
          "resolve-evidence",
        );
      if (!scalar)
        add(
          "scalar-budget-required",
          `${link.name}: record a matching A-to-B scalar budget with explicit gains, losses, and receiver sensitivity.`,
        );
      else if (number(scalar.outputs, "fadeMarginDb") === undefined)
        add(
          "receiver-sensitivity-required",
          `${link.name}: received power is recorded but fade margin is unavailable.`,
        );
      if (scalar && (number(scalar.outputs, "fadeMarginDb") ?? 0) < 0)
        add(
          "negative-fade-margin",
          `${link.name}: recorded fade margin is below zero; revise the link budget before accepting this design.`,
          "resolve-evidence",
        );
      if (
        !evidence.some(
          (row) => row.model.id === "ntia-itm-point-to-point" && row.status === "complete",
        )
      )
        add(
          "terrain-propagation-review",
          `${link.name}: a current complete native ITM result is not recorded; review the selected propagation method and terrain evidence.`,
        );
      for (const unresolved of link.unresolvedInputs ?? [])
        add("unresolved-link-input", `${link.name}: resolve ${unresolved.path}.`);
      const equipmentIds = [
        ...new Set(
          [link.endpointA, link.endpointB]
            .flatMap((endpoint) => [
              endpoint.antennaEquipmentId,
              state.devices.find(({ id }) => id === endpoint.deviceId)?.equipmentId,
            ])
            .filter((id): id is string => id !== undefined),
        ),
      ];
      if (equipmentIds.length === 0)
        add(
          "equipment-unassigned",
          `${link.name}: no explicit endpoint equipment is assigned; no SKU or equipment performance can be inferred.`,
        );
      return {
        linkId: ids.link(link.id),
        scenarioId: scenarioIds.get(link.scenarioId) ?? "scenario-unresolved",
        name: link.name,
        endpoints: [
          state.sites.find(({ id }) => id === link.endpointA.siteId)?.name ?? "Missing endpoint A",
          state.sites.find(({ id }) => id === link.endpointB.siteId)?.name ?? "Missing endpoint B",
        ] as [string, string],
        ...(link.frequencyMHz === undefined ? {} : { frequencyMHz: link.frequencyMHz }),
        ...(link.channelWidthMHz === undefined ? {} : { channelWidthMHz: link.channelWidthMHz }),
        evidence,
        equipmentIds: equipmentIds.map(ids.equipment),
        gaps,
      };
    })
    .sort((a, b) => a.linkId.localeCompare(b.linkId));
  const catalogSource = (
    pin: CatalogRecordPin,
    record: CatalogRecordBase | undefined,
  ): AssessmentCatalogSource => {
    const resolved =
      record?.id === pin.recordId &&
      record.revision === pin.revision &&
      record.recordType === pin.recordType;
    return {
      pin,
      resolved,
      sources: resolved
        ? record.provenance.map((source) => ({
            type: source.type,
            ...(source.documentRevision ? { documentRevision: source.documentRevision } : {}),
            ...(source.checksumSha256 ? { checksumSha256: source.checksumSha256 } : {}),
            ...(source.redistributionRight
              ? { redistributionRight: source.redistributionRight }
              : {}),
            ...(profile === "internal"
              ? { title: source.title, ...(source.uri ? { uri: source.uri } : {}) }
              : {}),
          }))
        : [],
    };
  };
  const boundEquipment = state.equipment.filter((record) =>
    bom.lines.some((line) => line.equipmentId === ids.equipment(record.id)),
  );
  const rules = boundEquipment.flatMap((record) =>
    record.configuration
      ? (options.catalogLookup?.bomRulesForProduct(record.configuration.productId) ?? [])
      : [],
  );
  const catalogSources = [
    ...boundEquipment.map((record) => catalogSource(record.catalogPin, record.catalogSnapshot)),
    ...bom.procurementLines.flatMap((line) =>
      line.orderableItemPins.map((pin) =>
        catalogSource(pin, options.catalogLookup?.orderableItem(pin.recordId)),
      ),
    ),
    ...bom.procurementLines.flatMap((line) =>
      line.rulePins.map((pin) =>
        catalogSource(
          pin,
          rules.find((rule) => rule.id === pin.recordId && rule.revision === pin.revision),
        ),
      ),
    ),
  ].filter(
    (entry, index, entries) =>
      entries.findIndex(
        (other) =>
          other.pin.recordId === entry.pin.recordId &&
          other.pin.recordType === entry.pin.recordType &&
          other.pin.revision === entry.pin.revision,
      ) === index,
  );
  const actions: AssessmentAction[] = [
    ...links.flatMap(({ gaps }) => gaps),
    ...bom.warnings.map((warning) => ({
      priority: "complete-design" as const,
      code: warning.code,
      message: warning.message,
    })),
    {
      priority: "external-review",
      code: "engineering-and-field-review",
      message: LIMITATIONS[2] as string,
    },
  ];
  const priorities = { "resolve-evidence": 0, "complete-design": 1, "external-review": 2 };
  actions.sort(
    (a, b) =>
      priorities[a.priority] - priorities[b.priority] ||
      (a.linkId ?? "").localeCompare(b.linkId ?? "") ||
      a.code.localeCompare(b.code),
  );
  return {
    schemaVersion: 2,
    reportType: "ptp-assessment",
    securityProfile: profile,
    context: createReportContext(state, generatedAt, profile),
    sourceRevision: options.sourceRevision,
    stateChecksum: checksum(state),
    scope: options.linkId === undefined ? "scoped-project" : "selected-link",
    scenarios,
    links,
    excludedNonPtpLinkCount: selected.filter(({ id }) => !selectedIds.has(id)).length,
    bom,
    catalogSources,
    actions,
    limitations: LIMITATIONS,
  };
}
