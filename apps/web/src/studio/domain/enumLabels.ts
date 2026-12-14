import type { LifecycleState } from "@ayrical-rf/project-core";

/*
 * One enum-label module (plan item 12). Raw enum codes ("ptp", "in-review",
 * "licensed-microwave") are storage identifiers, never user-facing copy. Every
 * dropdown, chip, and inspector formats through here so a label is defined in
 * exactly one place. Unknown values degrade to a humanized code rather than
 * throwing — labels must never crash a read surface.
 */

function humanize(code: string): string {
  return code
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function labelFrom(map: Record<string, string>, value: string): string {
  return map[value] ?? humanize(value);
}

const LINK_KIND: Record<string, string> = {
  ptp: "Point-to-point",
  pmp: "Point-to-multipoint",
  mesh: "Mesh",
  "licensed-microwave": "Licensed microwave",
  unlicensed: "Unlicensed",
};

const LIFECYCLE_STATE: Record<LifecycleState, string> = {
  proposed: "Proposed",
  quoted: "Quoted",
  approved: "Approved",
  installed: "Installed",
  live: "Live",
  retired: "Retired",
};

const SCENARIO_STATE: Record<string, string> = {
  draft: "Draft",
  "in-review": "In review",
  approved: "Approved",
  archived: "Archived",
};

const DEVICE_ROLE: Record<string, string> = {
  radio: "Radio",
  router: "Router",
  switch: "Switch",
  firewall: "Firewall",
  server: "Server",
  power: "Power",
  other: "Other",
};

const INTERFACE_KIND: Record<string, string> = {
  ethernet: "Ethernet",
  fiber: "Fiber",
  wireless: "Wireless",
  loopback: "Loopback",
  tunnel: "Tunnel",
  other: "Other",
};

const ADDRESS_ROLE: Record<string, string> = {
  primary: "Primary",
  secondary: "Secondary",
  management: "Management",
  loopback: "Loopback",
  other: "Other",
};

const POLARIZATION: Record<string, string> = {
  horizontal: "Horizontal",
  vertical: "Vertical",
  dual: "Dual",
  circular: "Circular",
};

/**
 * Link topology, as an engineer names it on a path design. The stored codes are the
 * catalog's resolution vocabulary (ADR 0005); these are the words that appear on a
 * link record, expanded because "1+1-hsb" is a code, not a phrase a reader parses.
 */
const LINK_TOPOLOGY: Record<string, string> = {
  "1+0": "1+0 unprotected",
  "1+1-hsb": "1+1 hot standby",
  "2+0": "2+0 aggregated",
  "2+0-xpic": "2+0 XPIC",
  mesh: "Mesh",
};

const ANTENNA_SELECTION: Record<string, string> = {
  integrated: "Integrated",
  external: "External",
};

/**
 * BOM necessity. "Spare" is a stock decision, not a weaker requirement, so it is
 * named rather than folded into "optional".
 */
const BOM_NECESSITY: Record<string, string> = {
  required: "Required",
  recommended: "Recommended",
  optional: "Optional",
  spare: "Spare",
};

const ORDERABLE_CATEGORY: Record<string, string> = {
  radio: "Radio",
  antenna: "Antenna",
  license: "Licence",
  power: "Power",
  mount: "Mount",
  cable: "Cable",
  surge: "Surge protection",
  accessory: "Accessory",
  support: "Support",
};

/**
 * Site/device deployment state. The stored discriminant is still `online`, but the
 * app never contacts a device: `projectView.ts` derives this purely from whether the
 * site's tags contain "planned". "Online" claimed live reachability we never
 * establish, so the display label is the planning term the value actually means.
 */
const NODE_STATUS: Record<string, string> = {
  online: "Existing",
  planned: "Planned",
};

export function linkKindLabel(kind: string): string {
  return labelFrom(LINK_KIND, kind);
}

export function lifecycleStateLabel(state: LifecycleState): string {
  return LIFECYCLE_STATE[state] ?? humanize(state);
}

export function scenarioStateLabel(state: string): string {
  return labelFrom(SCENARIO_STATE, state);
}

export function deviceRoleLabel(role: string): string {
  return labelFrom(DEVICE_ROLE, role);
}

export function interfaceKindLabel(kind: string): string {
  return labelFrom(INTERFACE_KIND, kind);
}

export function addressRoleLabel(role: string): string {
  return labelFrom(ADDRESS_ROLE, role);
}

export function polarizationLabel(value: string): string {
  return labelFrom(POLARIZATION, value);
}

export function nodeStatusLabel(status: string): string {
  return labelFrom(NODE_STATUS, status);
}

export function linkTopologyLabel(topology: string): string {
  return labelFrom(LINK_TOPOLOGY, topology);
}

export function antennaSelectionLabel(selection: string): string {
  return labelFrom(ANTENNA_SELECTION, selection);
}

export function bomNecessityLabel(necessity: string): string {
  return labelFrom(BOM_NECESSITY, necessity);
}

export function orderableCategoryLabel(category: string): string {
  return labelFrom(ORDERABLE_CATEGORY, category);
}
