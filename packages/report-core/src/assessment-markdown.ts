import type { PtpAssessmentReport } from "./assessment-types.js";

const INPUT_LABELS: Record<string, [string, string]> = {
  referenceBer: ["Reference bit error ratio (BER)", ""],
  propagationTimeBasis: ["Propagation time basis", ""],
  parametersAtReferenceBer: ["All modem and margin parameters declared at the reference BER", ""],
  budgetIncludesStaticLosses: ["Static gas/diffraction/clutter/interference budget reviewed", ""],
  "rain.pathBelowMeltingLayer": ["Rain path below melting layer", ""],
  "selectiveSignature.method": ["Sourced modem signature method", ""],
  "crossPolarization.kind": ["Polarization configuration", ""],
  "crossPolarization.smallElevationAngleApplicable": [
    "Rain XPD small-elevation-angle applicability reviewed",
    "",
  ],
  "diversity.kind": ["Diversity configuration", ""],
  "diversity.overlandPath": ["Overland diversity applicability reviewed", ""],
  frequencyGigahertz: ["Frequency", "GHz"],
  pathLengthKilometers: ["Path length", "km"],
  fadeMarginDb: ["Reviewed static fade margin at reference BER", "dB"],
  "variability.mode": ["ITM variability mode", ""],
  "variability.timePercent": ["Time percentage", "%"],
  "variability.locationPercent": ["Location percentage", "%"],
  "variability.situationPercent": ["Situation percentage", "%"],
  "variability.excludeLocationVariability": ["Location variability excluded", ""],
  "variability.excludeSituationVariability": ["Situation variability excluded", ""],
  transmitPowerDbm: ["Transmit power", "dBm"],
  transmitterCableLossDb: ["Cable loss A", "dB"],
  transmitterMiscellaneousLossDb: ["Other loss A", "dB"],
  transmitterAntennaGainDbi: ["Antenna gain A", "dBi"],
  pathLossDb: ["Supplied path loss", "dB"],
  receiverAntennaGainDbi: ["Antenna gain B", "dBi"],
  receiverCableLossDb: ["Cable loss B", "dB"],
  receiverMiscellaneousLossDb: ["Other loss B", "dB"],
  receiverSensitivityDbm: ["Receiver sensitivity B", "dBm"],
  frequencyHz: ["Frequency", "Hz"],
  frequencyMHz: ["Frequency", "MHz"],
  frequencyMhz: ["Frequency", "MHz"],
  distanceMeters: ["Distance", "m"],
  txHeightMeters: ["Antenna height A", "m AGL"],
  rxHeightMeters: ["Antenna height B", "m AGL"],
  radioClimate: ["ITM climate", ""],
  refractivityNUnits: ["Refractivity", "N-units"],
  polarization: ["Polarization", ""],
  relativePermittivity: ["Relative permittivity", ""],
  conductivitySPerMeter: ["Ground conductivity", "S/m"],
};
function text(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#+.!|]/gu, "\\$&")
    .replace(/\r?\n/gu, " ");
}
/** A presentation of the assessment, never a second computation or source of truth. */
export function ptpAssessmentToMarkdown(report: PtpAssessmentReport): string {
  const lines = [
    `# PTP design review: ${text(report.context.projectName)}`,
    "",
    `Revision ${report.sourceRevision} · ${text(report.context.generatedAt)} · ${report.securityProfile} review`,
    "",
    `Scenarios: ${report.scenarios.map(({ name }) => text(name)).join(", ") || "None"}`,
    "",
    report.context.notice,
    "",
    "## Review priorities",
    "",
  ];
  for (const action of report.actions)
    lines.push(`- **${text(action.priority.replaceAll("-", " "))}**: ${text(action.message)}`);
  for (const link of report.links) {
    const scenarioName =
      report.scenarios.find(({ id }) => id === link.scenarioId)?.name ?? "Unknown scenario";
    lines.push(
      "",
      `## ${text(link.name)}${report.scenarios.length > 1 ? ` — ${text(scenarioName)}` : ""}`,
      "",
      `${text(link.endpoints[0])} → ${text(link.endpoints[1])}`,
      "",
      `Frequency: ${link.frequencyMHz === undefined ? "Not supplied" : `${link.frequencyMHz} MHz`}; channel width: ${link.channelWidthMHz === undefined ? "Not supplied" : `${link.channelWidthMHz} MHz`}.`,
      "",
    );
    if (!link.evidence.length) lines.push("No recorded RF evidence.");
    for (const evidence of link.evidence) {
      lines.push(`### ${text(evidence.model.id)} — ${evidence.status}`, "");
      for (const metric of evidence.metrics)
        lines.push(`- ${text(metric.label)}: **${metric.value} ${metric.unit}**`);
      if (!evidence.metrics.length) lines.push("No numeric results are presented for this record.");
      for (const limitation of evidence.limitations) lines.push(`- ${text(limitation)}`);
      if (evidence.warningCount && !evidence.warnings)
        lines.push(
          `- ${evidence.warningCount} model warning(s) are retained in the internal engineering review; review them before accepting this evidence.`,
        );
      for (const warning of evidence.warnings ?? [])
        lines.push(`- Model warning: ${text(warning)}`);
      for (const reference of evidence.references)
        lines.push(
          `- Source: ${text(reference.kind)}${reference.source ? ` — ${text(reference.source)}` : ""}${reference.checksum ? ` · checksum ${text(reference.checksum)}` : ""}${reference.coverage ? ` · coverage ${text(reference.coverage)}` : ""}`,
        );
      for (const missing of evidence.missingInputs) lines.push(`- Missing input: ${text(missing)}`);
      if (Object.keys(evidence.assumptions).length) {
        lines.push("", "Recorded inputs:", "");
        for (const [key, value] of Object.entries(evidence.assumptions)) {
          const [label, unit] = INPUT_LABELS[key] ?? [key, ""];
          lines.push(`- ${text(label)}: ${text(String(value))}${unit ? ` ${unit}` : ""}`);
        }
      }
      lines.push(
        "",
        `Evidence: ${text(evidence.calculationId)} · design ${text(evidence.designId)} revision ${evidence.designRevision} · model ${text(evidence.model.version)}`,
        `Input checksum: ${text(evidence.inputChecksum)}`,
        "",
      );
    }
  }
  lines.push("", "## Assigned equipment and procurement", "");
  for (const line of report.bom.lines)
    lines.push(
      `- ${line.quantity} × ${text(line.manufacturer)} ${text(line.model)} (${text(line.catalogStatus)}, revision ${text(line.catalogRevision)})`,
    );
  if (!report.bom.procurementLines.length)
    lines.push(
      "No orderable items have been resolved. Inventory names are not a procurement recommendation.",
    );
  for (const line of report.bom.procurementLines)
    lines.push(
      `- **${text(line.necessity)}**: ${line.quantity} × ${text(line.partNumber)} — ${text(line.description)}. ${line.reasons.map(text).join("; ")}`,
    );
  for (const unresolved of report.bom.procurementUnresolved)
    lines.push(`- Unresolved: ${text(unresolved.message)}`);
  for (const source of report.catalogSources)
    lines.push(
      `- Catalog source: ${text(source.pin.recordId)} revision ${source.pin.revision} — ${source.resolved ? "exact revision available" : "unresolved revision"}; ${source.sources.map((item) => text(item.title ?? item.type)).join("; ") || "no source metadata"}.`,
    );
  lines.push(
    "",
    "## Source and model boundaries",
    "",
    ...report.limitations.map((value) => `- ${text(value)}`),
  );
  if (report.excludedNonPtpLinkCount)
    lines.push(
      `- ${report.excludedNonPtpLinkCount} non-PTP link(s) were excluded from engineering assessment.`,
    );
  lines.push("", `State checksum: ${text(report.stateChecksum)}`, "");
  return lines.join("\n");
}
