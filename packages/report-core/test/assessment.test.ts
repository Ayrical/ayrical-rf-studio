import {
  createEmptyProject,
  type ProjectState,
  type RfCalculationRecord,
  rfDependencyFingerprint,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import propagationParameters from "../../rf-core/test/fixtures/propagation-outage.json";
import { generatePtpAssessment, ptpAssessmentToMarkdown } from "../src/index.js";

const NOW = "2026-09-04T00:00:00.000Z";
const provenance = {
  method: "manual" as const,
  actorId: "private-owner@example.test",
  recordedAt: NOW,
};
function first<T>(rows: T[]): T {
  const value = rows[0];
  if (!value) throw new Error("Missing test fixture row");
  return value;
}
function state(): ProjectState {
  const s = createEmptyProject({
    projectId: "private-project",
    name: "Backbone review",
    actorId: provenance.actorId,
    createdAt: NOW,
  });
  s.project.description =
    "Private construction comments 10.0.0.7 contact private-owner@example.test";
  s.sites = [
    {
      id: "site-a",
      scenarioId: "baseline",
      name: "Hill",
      location: { latitude: 35, longitude: -106 },
      structureType: "tower",
      tags: [],
      provenance,
    },
    {
      id: "site-b",
      scenarioId: "baseline",
      name: "Town",
      location: { latitude: 35, longitude: -105.99 },
      structureType: "tower",
      tags: [],
      provenance,
    },
  ];
  s.rfLinks = [
    {
      id: "link-z",
      scenarioId: "baseline",
      name: "Hill to Town",
      kind: "ptp",
      endpointA: { siteId: "site-a", antennaHeightM: 20 },
      endpointB: { siteId: "site-b", antennaHeightM: 20 },
      frequencyMHz: 5800,
      channelWidthMHz: 40,
      txPowerDbm: 20,
      state: "proposed",
      provenance,
    },
  ];
  s.rfDesigns = [
    {
      id: "private-design",
      recordVersion: 2,
      revision: 1,
      scenarioId: "baseline",
      rfLinkId: "link-z",
      dependencyFingerprint: rfDependencyFingerprint(s, "link-z") as string,
      name: "Working design",
      status: "ready",
      endpointA: { radio: { txPowerDbm: 20 }, antenna: { gainDbi: 30 } },
      endpointB: { radio: { receiverThresholdDbm: -70 }, antenna: { gainDbi: 30 } },
      path: {},
      requestedModels: ["scalar-link-budget"],
      missingInputs: [],
      references: [],
      provenance,
    },
  ];
  return s;
}
function record(
  s: ProjectState,
  id = "budget",
  status: RfCalculationRecord["status"] = "complete",
): RfCalculationRecord {
  const inputs = {
    transmitPowerDbm: 20,
    transmitterCableLossDb: 1,
    transmitterMiscellaneousLossDb: 0,
    transmitterAntennaGainDbi: 30,
    pathLossDb: 120,
    receiverAntennaGainDbi: 30,
    receiverCableLossDb: 1,
    receiverMiscellaneousLossDb: 0,
    receiverSensitivityDbm: -70,
  };
  return {
    id,
    recordVersion: 2,
    scenarioId: "baseline",
    rfLinkId: "link-z",
    designId: "private-design",
    designRevision: 1,
    dependencyFingerprint: rfDependencyFingerprint(s, "link-z") as string,
    model: {
      id: "scalar-link-budget",
      version: "fixture/v1",
      implementation: "independent arithmetic fixture",
    },
    status,
    inputs,
    inputChecksum: sha256Checksum(inputs),
    outputs: { receivedPowerDbm: -42, fadeMarginDb: 28 },
    missingInputs: [],
    warnings: [],
    references: [],
    provenance,
  };
}
const options = {
  sourceRevision: 5,
  calculationCommitOrder: new Map([
    ["old", 1],
    ["new", 2],
  ]),
};
describe("PTP assessment", () => {
  it("renders the same recorded evidence in JSON and human Markdown without changing state", () => {
    const s = state();
    s.rfCalculations = [record(s)];
    const before = JSON.stringify(s);
    const report = generatePtpAssessment(s, NOW, { ...options, securityProfile: "internal" });
    const markdown = ptpAssessmentToMarkdown(report);
    expect(report.links[0]?.evidence[0]?.metrics).toEqual([
      { label: "Received power A to B", value: -42, unit: "dBm" },
      { label: "Fade margin A to B", value: 28, unit: "dB" },
    ]);
    expect(markdown).toContain("**-42 dBm**");
    expect(markdown).toContain("**28 dB**");
    expect(report.links[0]?.evidence[0]?.calculationId).toBe("budget");
    expect(report.links[0]?.evidence[0]?.inputChecksum).toBe(s.rfCalculations[0]?.inputChecksum);
    expect(report.limitations.join(" ")).toContain("does not run RF calculations");
    expect(JSON.stringify(s)).toBe(before);
  });
  it.each([
    "failed",
    "blocked",
    "stale",
  ] as const)("withholds the newest %s result rather than reviving a timestamp-later old success", (status) => {
    const s = state();
    s.rfCalculations = [
      { ...record(s, "old"), calculatedAt: "2099-01-01T00:00:00Z" },
      record(s, "new", status),
    ];
    const report = generatePtpAssessment(s, NOW, options);
    expect(report.links[0]?.evidence).toHaveLength(1);
    expect(report.links[0]?.evidence[0]).toMatchObject({ status, metrics: [] });
    expect(report.actions[0]?.priority).toBe("resolve-evidence");
    expect(ptpAssessmentToMarkdown(report)).not.toContain("-42 dBm");
  });
  it("rechecks live dependencies and rejects contradictory scalar assumptions", () => {
    const s = state();
    s.rfCalculations = [record(s)];
    first(s.rfLinks).txPowerDbm = 19;
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "stale",
      metrics: [],
    });
    first(s.rfLinks).txPowerDbm = 20;
    first(s.rfCalculations).inputs.transmitPowerDbm = 30;
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "contradictory",
      metrics: [],
    });
  });
  it("withholds explicit path contradictions and prioritizes a negative recorded fade margin", () => {
    const s = state();
    s.rfCalculations = [record(s)];
    first(s.rfDesigns).path.frequencyMHz = 6000;
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "contradictory",
      metrics: [],
      assumptions: {},
    });
    first(s.rfDesigns).path.frequencyMHz = 5800;
    first(s.rfCalculations).outputs = { receivedPowerDbm: -42, fadeMarginDb: -2 };
    expect(
      generatePtpAssessment(s, NOW, options).actions.some(
        ({ code, priority }) => code === "negative-fade-margin" && priority === "resolve-evidence",
      ),
    ).toBe(true);
  });
  it("keeps FSPL input units and provenance separate from physical-path verification", () => {
    const s = state();
    first(s.rfDesigns).path = { frequencyMHz: 5800, distanceKm: 2 };
    const r = {
      ...record(s),
      model: { id: "free-space-path-loss", version: "fixture/v1", implementation: "fixture" },
      inputs: { frequencyHz: 5800000000, distanceMeters: 2000 },
      outputs: { pathLossDb: 113.7 },
      references: [
        {
          id: "source-reference",
          provenance,
          kind: "terrain" as const,
          source: "private-source",
          checksum: "sha256:fixture",
          coverage: "full" as const,
        },
      ],
    };
    s.rfCalculations = [r];
    const report = generatePtpAssessment(s, NOW, options);
    expect(report.links[0]?.evidence[0]?.assumptions.frequencyHz).toBe(5800000000);
    expect(ptpAssessmentToMarkdown(report)).toContain("5800000000 Hz");
    expect(ptpAssessmentToMarkdown(report)).toContain("sha256:fixture");
    r.inputs.frequencyHz = 6000000000;
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "contradictory",
      metrics: [],
    });
  });
  it("does not imply fade margin from partial power or emit nonfinite quantities", () => {
    const s = state();
    s.rfCalculations = [
      {
        ...record(s, "partial", "partial"),
        outputs: { receivedPowerDbm: -42, fadeMarginDb: null },
      },
    ];
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]?.metrics).toHaveLength(1);
    first(s.rfCalculations).outputs = { receivedPowerDbm: Number.POSITIVE_INFINITY };
    expect(() => generatePtpAssessment(s, NOW, options)).toThrow(/non-finite/);
  });
  it("customer output omits private IDs, comments, actor contacts, and network metadata", () => {
    const s = state();
    s.rfCalculations = [record(s)];
    const report = generatePtpAssessment(s, NOW, options);
    const json = JSON.stringify(report);
    expect(json).not.toContain("private-owner");
    expect(json).not.toContain("10.0.0.7");
    expect(json).not.toContain("construction comments");
    expect(json).not.toContain("private-design");
    expect(report.links[0]?.evidence[0]?.calculationId).toBe("calculation-1");
  });
  it("requires an in-scope PTP link and explicitly reports other topologies", () => {
    const s = state();
    s.rfLinks.push({ ...first(s.rfLinks), id: "link-a", kind: "pmp" });
    expect(generatePtpAssessment(s, NOW, options).excludedNonPtpLinkCount).toBe(1);
    expect(() => generatePtpAssessment(s, NOW, { ...options, linkId: "outside" })).toThrow(
      /not present/,
    );
    expect(() => generatePtpAssessment(s, NOW, { ...options, linkId: "link-a" })).toThrow(
      /point-to-point/,
    );
    const report = generatePtpAssessment(s, NOW, { ...options, linkId: "link-z" });
    expect(report.links).toHaveLength(1);
    expect(report.links[0]?.linkId).toBe("link-1");
  });
  it("names the alternative under review and scopes an exact-link handoff to its scenario", () => {
    const s = state();
    s.scenarios.push({
      id: "private-alternate-id",
      name: "Higher tower alternative",
      state: "draft",
      provenance,
    });
    s.rfLinks.push({
      ...first(s.rfLinks),
      id: "alternate-link",
      scenarioId: "private-alternate-id",
      name: "Alternative path",
    });
    const report = generatePtpAssessment(s, NOW, { ...options, linkId: "alternate-link" });
    expect(report.scenarios).toEqual([{ id: "scenario-1", name: "Higher tower alternative" }]);
    expect(report.links[0]?.scenarioId).toBe("scenario-1");
    expect(JSON.stringify(report)).not.toContain("private-alternate-id");
    expect(ptpAssessmentToMarkdown(report)).toContain("Scenarios: Higher tower alternative");
    expect(
      generatePtpAssessment(s, NOW, {
        ...options,
        linkId: "alternate-link",
        securityProfile: "internal",
      }).scenarios[0]?.id,
    ).toBe("private-alternate-id");
    expect(generatePtpAssessment(s, NOW, options).scenarios).toHaveLength(2);
  });
  it("never replaces absent equipment with fabricated procurement or service numbers", () => {
    const report = generatePtpAssessment(state(), NOW, options);
    expect(report.bom.procurementLines).toEqual([]);
    expect(report.links[0]?.equipmentIds).toEqual([]);
    expect(report.actions.some(({ code }) => code === "equipment-unassigned")).toBe(true);
    expect(ptpAssessmentToMarkdown(report)).toContain("No orderable items have been resolved");
  });
});

// A recorded output fixture for presentation tests; no RF model is executed by a report.
function propagationRecord(s: ProjectState, id = "propagation"): RfCalculationRecord {
  first(s.rfLinks).frequencyMHz = 11000;
  first(s.rfLinks).polarization = "vertical";
  first(s.rfDesigns).path = { frequencyMHz: 11000, distanceKm: 40, polarization: "vertical" };
  first(s.rfDesigns).dependencyFingerprint = rfDependencyFingerprint(s, "link-z") as string;
  const inputs = {
    ...structuredClone(propagationParameters),
    provenance: [
      {
        sourceId: "private-climate-source",
        sourceType: "import",
        name: "Private climate input",
        version: "P.837-8",
        checksum: "sha256:climate-fixture",
        uri: "file:///private/grid",
        notes: "Private station coordinates and actor contact",
      },
    ],
  };
  return {
    ...record(s, id),
    model: {
      id: "itu-r-p530-19-single-hop-propagation-outage",
      version: "P.530-19:2025-09/sections-2.3,2.4,4,5,6.2.4,6.2.5.1,7+P.841-5:2016-09",
      implementation: "@ayrical-rf/rf-core@0.1.0",
    },
    inputs,
    inputChecksum: sha256Checksum(inputs),
    outputs: {
      scope: "single-hop-propagation-ber-outage",
      referenceBer: 0.001,
      inputs: structuredClone(inputs),
      serviceAvailability: null,
      annualPropagationPlanningEstimate: {
        probability: 0.0005,
        probabilityBounds: { lower: 0.0005, upper: 0.0005 },
      },
      components: {
        timeConversion: {
          value: {
            recommendation: { revision: "P.841-5" },
            inputs: { from: "average-worst-month" },
          },
        },
      },
    },
  };
}

describe("recorded propagation outage in PTP assessment", () => {
  it("shows percent, reference BER, annual basis, prerequisite declarations and source evidence without inventing service availability", () => {
    const s = state();
    s.rfCalculations = [propagationRecord(s)];
    const before = JSON.stringify(s);
    const report = generatePtpAssessment(s, NOW, { ...options, securityProfile: "internal" });
    const evidence = first(first(report.links).evidence);
    expect(evidence.metrics).toEqual([
      { label: "Annual BER propagation outage estimate", value: 0.05, unit: "%" },
    ]);
    expect(evidence.assumptions).toMatchObject({
      referenceBer: 0.001,
      parametersAtReferenceBer: true,
      budgetIncludesStaticLosses: true,
      "rain.pathBelowMeltingLayer": true,
      "selectiveSignature.method": "normalized-system-parameters",
      "diversity.kind": "none",
    });
    expect(evidence.assumptions.propagationTimeBasis).toContain("P.841-5");
    expect(evidence.references).toContainEqual({
      kind: "propagation-input",
      checksum: "sha256:climate-fixture",
      source: "Private climate input · P.837-8",
      uri: "file:///private/grid",
    });
    const md = ptpAssessmentToMarkdown(report);
    expect(md).toContain("**0.05 %**");
    expect(md).toContain("Reference BER: 0\\.001");
    expect(md).toContain("average annual propagation outage");
    expect(md).toContain("Static gas/diffraction/clutter/interference budget reviewed");
    expect(md).toContain("not service availability");
    expect(md).toContain("sha256:climate-fixture");
    expect(JSON.stringify(report)).not.toContain('"serviceAvailability"');
    expect(JSON.stringify(s)).toBe(before);
  });
  it("keeps a rare bounded interval as lower and upper percentages with no midpoint or point estimate", () => {
    const s = state();
    const r = propagationRecord(s);
    s.rfCalculations = [r];
    if (!r.outputs) throw new Error("outputs");
    r.outputs.annualPropagationPlanningEstimate = {
      probability: null,
      probabilityBounds: { lower: 0.0000001, upper: 0.0000101 },
    };
    const report = generatePtpAssessment(s, NOW, options);
    const evidence = first(first(report.links).evidence);
    expect(evidence.metrics).toEqual([
      {
        label: "Annual BER propagation outage estimate — lower bound",
        value: 0.0000001 * 100,
        unit: "%",
      },
      {
        label: "Annual BER propagation outage estimate — upper bound",
        value: 0.0000101 * 100,
        unit: "%",
      },
    ]);
    expect(evidence.limitations.join(" ")).toContain("no point estimate");
    const md = ptpAssessmentToMarkdown(report);
    expect(md).toContain("lower bound");
    expect(md).toContain("upper bound");
    expect(md).not.toContain("**0 %**");
  });
  it.each([
    "failed",
    "blocked",
    "stale",
    "partial",
  ] as const)("withholds the latest %s chain instead of showing an older point estimate", (status) => {
    const s = state();
    const old = propagationRecord(s, "old");
    const latest = { ...propagationRecord(s, "new"), status };
    s.rfCalculations = [old, latest];
    const report = generatePtpAssessment(s, NOW, options);
    expect(report.links[0]?.evidence[0]).toMatchObject({ status, metrics: [], assumptions: {} });
    expect(ptpAssessmentToMarkdown(report)).not.toContain("**0.05 %**");
  });
  it.each([
    (r: RfCalculationRecord) => {
      if (r.outputs) r.outputs.referenceBer = 0.000001;
    },
    (r: RfCalculationRecord) => {
      if (r.outputs)
        r.outputs.annualPropagationPlanningEstimate = {
          probability: null,
          probabilityBounds: { lower: 0.1, upper: 0.01 },
        };
    },
    (r: RfCalculationRecord) => {
      if (r.outputs)
        r.outputs.annualPropagationPlanningEstimate = {
          probability: 0.0005,
          probabilityBounds: { lower: 0, upper: 0.001 },
        };
    },
    (r: RfCalculationRecord) => {
      if (r.outputs) r.outputs.serviceAvailability = 99.95;
    },
    (r: RfCalculationRecord) => {
      if (r.outputs)
        r.outputs.components = {
          timeConversion: {
            value: { recommendation: { revision: "P.841-5" }, inputs: { from: "average-year" } },
          },
        };
    },
    (r: RfCalculationRecord) => {
      r.inputs.parametersAtReferenceBer = false;
      r.inputChecksum = sha256Checksum(r.inputs);
      if (r.outputs) r.outputs.inputs = structuredClone(r.inputs);
    },
  ])("withholds inconsistent recorded probability/basis/prerequisite evidence", (change) => {
    const s = state();
    const r = propagationRecord(s);
    change(r);
    s.rfCalculations = [r];
    const report = generatePtpAssessment(s, NOW, options);
    expect(report.links[0]?.evidence[0]).toMatchObject({
      status: "contradictory",
      metrics: [],
      assumptions: {},
    });
    expect(ptpAssessmentToMarkdown(report)).not.toContain("**0.05 %**");
  });
  it.each([
    { frequencyGigahertz: 18 },
    { pathLengthKilometers: 30 },
    { rain: { ...propagationParameters.rain, polarizationTiltAngleDegrees: 0 } },
  ])("withholds inputs contradicting a fresh design %j", (change) => {
    const s = state();
    const r = propagationRecord(s);
    r.inputs = { ...r.inputs, ...change };
    r.inputChecksum = sha256Checksum(r.inputs);
    if (r.outputs) r.outputs.inputs = structuredClone(r.inputs);
    s.rfCalculations = [r];
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "contradictory",
      metrics: [],
    });
  });
  it("rechecks current dependencies and keeps private source details out of customer output", () => {
    const s = state();
    s.rfCalculations = [propagationRecord(s)];
    const report = generatePtpAssessment(s, NOW, options);
    const json = JSON.stringify(report);
    expect(json).toContain("sha256:climate-fixture");
    expect(json).not.toContain("Private climate");
    expect(json).not.toContain("file:///private");
    expect(json).not.toContain("Private station");
    expect(json).not.toContain("private-climate-source");
    first(s.rfLinks).frequencyMHz = 18000;
    expect(generatePtpAssessment(s, NOW, options).links[0]?.evidence[0]).toMatchObject({
      status: "stale",
      metrics: [],
      assumptions: {},
    });
  });
});

it.each([
  { version: "P.530-20:2027-01+P.841-6:2027-01" },
  { implementation: "@ayrical-rf/rf-core@0.2.0" },
])("withholds propagation semantics from an unreviewed model identity %j", (identity) => {
  const s = state();
  const r = propagationRecord(s);
  r.model = { ...r.model, ...identity };
  s.rfCalculations = [r];
  const report = generatePtpAssessment(s, NOW, options);
  expect(report.links[0]?.evidence[0]).toMatchObject({
    status: "contradictory",
    metrics: [],
    assumptions: {},
  });
  expect(ptpAssessmentToMarkdown(report)).not.toContain("**0.05 %**");
});
