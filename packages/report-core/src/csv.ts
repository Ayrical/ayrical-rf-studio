import type { BomReport, CapacityReport, LicensingWorksheetReport } from "./types.js";

function safeCell(value: unknown): string {
  const raw = value === undefined || value === null ? "" : String(value);
  const formulaSafe = /^[=+@\t\r]/.test(raw) || /^-\D/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(formulaSafe) ? `"${formulaSafe.replaceAll('"', '""')}"` : formulaSafe;
}

function rowsToCsv(rows: unknown[][]): string {
  return `${rows.map((row) => row.map(safeCell).join(",")).join("\r\n")}\r\n`;
}

export function bomReportToCsv(report: BomReport): string {
  return rowsToCsv([
    [
      "manufacturer",
      "model",
      "kind",
      "catalog_revision",
      "catalog_status",
      "quantity",
      "site_ids",
      "device_ids",
    ],
    ...report.lines.map((line) => [
      line.manufacturer,
      line.model,
      line.kind,
      line.catalogRevision,
      line.catalogStatus,
      line.quantity,
      line.siteIds.join(";"),
      line.deviceIds.join(";"),
    ]),
  ]);
}

export function bomProcurementToCsv(report: BomReport): string {
  return rowsToCsv([
    [
      "part_number",
      "description",
      "category",
      "necessity",
      "quantity",
      "reason",
      "site_ids",
      "device_ids",
      "link_ids",
    ],
    ...report.procurementLines.map((line) => [
      line.partNumber,
      line.description,
      line.category,
      line.necessity,
      line.quantity,
      line.reasons.join("; "),
      line.siteIds.join(";"),
      line.deviceIds.join(";"),
      line.linkIds.join(";"),
    ]),
  ]);
}

export function licensingWorksheetToCsv(report: LicensingWorksheetReport): string {
  return rowsToCsv([
    [
      "link_id",
      "link_name",
      "state",
      "endpoint_a",
      "a_latitude",
      "a_longitude",
      "a_antenna_height_m",
      "endpoint_b",
      "b_latitude",
      "b_longitude",
      "b_antenna_height_m",
      "frequency_mhz",
      "channel_width_mhz",
      "polarization",
      "tx_power_dbm",
      "missing_inputs",
    ],
    ...report.links.map((link) => [
      link.linkId,
      link.linkName,
      link.state,
      link.endpointA.siteName ?? link.endpointA.siteId,
      link.endpointA.latitude,
      link.endpointA.longitude,
      link.endpointA.antennaHeightM,
      link.endpointB.siteName ?? link.endpointB.siteId,
      link.endpointB.latitude,
      link.endpointB.longitude,
      link.endpointB.antennaHeightM,
      link.frequencyMHz,
      link.channelWidthMHz,
      link.polarization,
      link.txPowerDbm,
      link.missingInputs.join(";"),
    ]),
  ]);
}

export function capacityReportToCsv(report: CapacityReport): string {
  return rowsToCsv([
    [
      "link_id",
      "link_name",
      "engineered_mbps",
      "required_mbps",
      "observed_peak_mbps",
      "utilization_percent",
      "headroom_mbps",
      "status",
      "source",
      "confidence",
    ],
    ...report.links.map((link) => [
      link.linkId,
      link.linkName,
      link.engineeredCapacityMbps,
      link.requiredCapacityMbps,
      link.observedPeakMbps,
      link.utilizationPercent,
      link.headroomMbps,
      link.status,
      link.source,
      link.confidence,
    ]),
  ]);
}
