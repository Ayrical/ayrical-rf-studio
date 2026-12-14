import type { JsonValue, ProjectState, ScenarioMergeField } from "@ayrical-rf/project-core";

export const SCENARIO_RECORD_LABELS: Record<string, string> = {
  site: "Site",
  device: "Device",
  interface: "Interface",
  ipPrefix: "IP prefix",
  ipAddress: "IP address",
  rfLink: "Wireless link",
};
const LABELS: Record<string, string> = {
  frequencyMHz: "Frequency (MHz)",
  channelWidthMHz: "Channel width (MHz)",
  txPowerDbm: "Transmit power (dBm)",
  antennaHeightM: "Antenna height (m)",
  groundElevationM: "Ground elevation (m)",
  structureHeightM: "Structure height (m)",
  targetAvailabilityPercent: "Target availability (%)",
  azimuthDeg: "Azimuth (°)",
  mechanicalTiltDeg: "Mechanical tilt (°)",
  latitude: "Latitude (°)",
  longitude: "Longitude (°)",
  endpointA: "End A",
  endpointB: "End B",
  siteId: "Site",
  deviceId: "Device",
  interfaceId: "Interface",
  equipmentId: "Equipment",
  antennaEquipmentId: "Antenna",
  prefixId: "Prefix",
  unresolvedInputs: "Unresolved inputs",
  mtu: "MTU (bytes)",
  vlanIds: "VLAN IDs",
  macAddress: "MAC address",
};
const REFERENCE_FIELDS = new Map([
  ["siteId", "site"],
  ["deviceId", "device"],
  ["interfaceId", "interface"],
  ["equipmentId", "equipment"],
  ["antennaEquipmentId", "equipment"],
  ["prefixId", "ipPrefix"],
]);
export function scenarioRecordNameKey(entityType: string, id: string): string {
  return JSON.stringify([entityType, id]);
}
function referenceNameKey(path: string, id: string): string {
  return scenarioRecordNameKey(REFERENCE_FIELDS.get(path.split(".").at(-1) ?? "") ?? "", id);
}
function fieldLabel(path: string): string {
  return path
    .split(".")
    .map(
      (part) =>
        LABELS[part] ??
        part.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()),
    )
    .join(" · ");
}
function valueLabel(
  value: JsonValue | null,
  names: ReadonlyMap<string, string>,
  path: string,
): string {
  if (value === null) return "Not set";
  if (typeof value === "string")
    return REFERENCE_FIELDS.has(path.split(".").at(-1) ?? "")
      ? (names.get(referenceNameKey(path, value)) ?? value)
      : value || "Empty text";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value))
    return value.length ? value.map((item) => valueLabel(item, names, path)).join("; ") : "None";
  return Object.entries(value)
    .map(([key, item]) => `${fieldLabel(key)}: ${valueLabel(item, names, key)}`)
    .join("; ");
}

/** Resolve only reference fields; ordinary notes and source tokens must stay verbatim. */
export function scenarioRecordNames(state: ProjectState): Map<string, string> {
  const names = new Map<string, string>();
  for (const site of state.sites) names.set(scenarioRecordNameKey("site", site.id), site.name);
  for (const device of state.devices)
    names.set(
      scenarioRecordNameKey("device", device.id),
      `${device.name} @ ${names.get(scenarioRecordNameKey("site", device.siteId)) ?? device.siteId}`,
    );
  for (const record of state.interfaces)
    names.set(
      scenarioRecordNameKey("interface", record.id),
      `${record.name} @ ${names.get(scenarioRecordNameKey("device", record.deviceId)) ?? record.deviceId}`,
    );
  for (const record of state.ipPrefixes)
    names.set(
      scenarioRecordNameKey("ipPrefix", record.id),
      record.name ? `${record.name} (${record.cidr})` : record.cidr,
    );
  for (const record of state.ipAddresses)
    names.set(scenarioRecordNameKey("ipAddress", record.id), record.address);
  for (const record of state.rfLinks)
    names.set(scenarioRecordNameKey("rfLink", record.id), record.name);
  for (const record of state.equipment)
    names.set(scenarioRecordNameKey("equipment", record.id), record.displayName);
  return names;
}

export function ScenarioFieldTable({
  caption,
  fields,
  beforeLabel,
  afterLabel,
  beforeNames,
  afterNames = beforeNames,
}: {
  caption: string;
  fields: readonly ScenarioMergeField[];
  beforeLabel: string;
  afterLabel: string;
  beforeNames: ReadonlyMap<string, string>;
  afterNames?: ReadonlyMap<string, string>;
}) {
  return (
    <table className="scenario-compare__table scenario-field-table">
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">{beforeLabel}</th>
          <th scope="col">{afterLabel}</th>
        </tr>
      </thead>
      <tbody>
        {fields.map((field) => {
          const before = valueLabel(field.before, beforeNames, field.path);
          const after = valueLabel(field.after, afterNames, field.path);
          // A real rebind between same-named records must not look like no change.
          const distinguish =
            REFERENCE_FIELDS.has(field.path.split(".").at(-1) ?? "") &&
            typeof field.before === "string" &&
            typeof field.after === "string" &&
            field.before !== field.after &&
            before === after;
          return (
            <tr key={field.path}>
              <th scope="row">{fieldLabel(field.path)}</th>
              <td>{distinguish ? `${before} (${field.before})` : before}</td>
              <td>{distinguish ? `${after} (${field.after})` : after}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
