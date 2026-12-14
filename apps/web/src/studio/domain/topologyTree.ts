// topologyTree.ts — pure model behind the TopologyExplorer (plan item 18).
//
// Everything here is a deterministic, side-effect-free selector so the explorer's
// hard requirements — stable sort, filter match counts, and a flattened node list
// that honours collapse state — can be unit-tested without a DOM. The component
// turns `buildTreeNodes` output into a WAI-ARIA tree with roving tabindex and
// windowing; the ordering/visibility rules it depends on live here.

import type { PlannedLink, Selection, Site } from "../types";
import { formatDistance, type UnitSystem } from "./units";

export type SectionId = "sites" | "links" | "ipNetworks" | "inventory";

/** Records the explorer lists inline once App wires them through (see ui-explorer notes). */
export interface IpPrefixSummary {
  id: string;
  label: string;
  detail?: string;
}
export interface EquipmentSummary {
  id: string;
  label: string;
  detail?: string;
}

export type SiteSort = "name" | "code" | "status";
export type LinkSort = "name" | "frequency" | "distance";

export type TreeNodeKind =
  | "section"
  | "site"
  | "device"
  | "link"
  | "ipPrefix"
  | "equipment"
  | "manage"
  | "action"
  | "empty";

export interface TreeNode {
  /** Unique, stable DOM key and roving-tabindex identity. */
  key: string;
  kind: TreeNodeKind;
  /** 1-based aria-level. */
  level: number;
  label: string;
  detail?: string;
  /** App selection this node maps to, if any. */
  selection?: Selection;
  /** Only set on section nodes; identifies which collapse key toggles. */
  sectionId?: SectionId;
  expandable: boolean;
  expanded: boolean;
  /** Key of the enclosing expandable node, for Left-arrow / collapse-to-parent. */
  parentKey?: string;
  /** Participates in keyboard navigation and roving tabindex. Empty rows do not. */
  focusable: boolean;
  status?: Site["status"] | PlannedLink["status"];
  /** First device on a site drives the antenna vs. router glyph. */
  deviceIndex?: number;
  /** Section header badge counts (filtered / total). */
  matchCount?: number;
  totalCount?: number;
  /** WAI-ARIA position within the enclosing group; assigned by the component. */
  posInSet?: number;
  setSize?: number;
}

export interface BuildTreeArgs {
  sites: Site[];
  links: PlannedLink[];
  ipPrefixes: IpPrefixSummary[];
  equipment: EquipmentSummary[];
  linkTotal: number;
  ipNetworkTotal: number;
  inventoryTotal: number;
  search: string;
  siteSort: SiteSort;
  linkSort: LinkSort;
  /** Collapse state keyed by node key; absent keys fall back to `defaultExpanded`. */
  expanded: Record<string, boolean>;
  unitSystem: UnitSystem;
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

// "planned" sites and "warning"/"draft" links sort after settled ones so the
// list leads with the network that is actually live.
const SITE_STATUS_RANK: Record<Site["status"], number> = { online: 0, planned: 1 };
const LINK_STATUS_RANK: Record<PlannedLink["status"], number> = {
  healthy: 0,
  warning: 1,
  draft: 2,
};

/**
 * Total order over sites for `sort`, always broken by the immutable id so equal
 * primary keys never reorder as unrelated data changes (no jitter). Callers must
 * not rely on the engine's stable-sort of input order — the comparator alone is
 * deterministic regardless of how the array arrived.
 */
export function compareSites(sort: SiteSort): (a: Site, b: Site) => number {
  return (a, b) => {
    let primary = 0;
    if (sort === "name") primary = COLLATOR.compare(a.name, b.name);
    else if (sort === "code") primary = COLLATOR.compare(a.code ?? a.name, b.code ?? b.name);
    else primary = SITE_STATUS_RANK[a.status] - SITE_STATUS_RANK[b.status];
    return primary !== 0 ? primary : COLLATOR.compare(a.id, b.id);
  };
}

export function compareLinks(sort: LinkSort): (a: PlannedLink, b: PlannedLink) => number {
  return (a, b) => {
    let primary = 0;
    if (sort === "name") primary = COLLATOR.compare(a.name, b.name);
    else if (sort === "frequency") primary = a.frequencyGhz - b.frequencyGhz;
    else if (sort === "distance") primary = a.distanceMeters - b.distanceMeters;
    else primary = LINK_STATUS_RANK[a.status] - LINK_STATUS_RANK[b.status];
    return primary !== 0 ? primary : COLLATOR.compare(a.id, b.id);
  };
}

export function siteMatches(site: Site, query: string): boolean {
  if (!query) return true;
  const haystack = `${site.name} ${site.code ?? ""} ${site.devices
    .map((device) => `${device.name} ${device.managementIp}`)
    .join(" ")}`.toLowerCase();
  return haystack.includes(query);
}

export function linkMatches(link: PlannedLink, query: string): boolean {
  if (!query) return true;
  return `${link.name} ${link.frequencyGhz}`.toLowerCase().includes(query);
}

function recordMatches(record: IpPrefixSummary | EquipmentSummary, query: string): boolean {
  if (!query) return true;
  return `${record.label} ${record.detail ?? ""}`.toLowerCase().includes(query);
}

/** Sections/sites open by default; browse-only sections (IP, inventory) start closed. */
export function defaultExpanded(key: string): boolean {
  return key === "section:sites" || key === "section:links" || key.startsWith("site:");
}

function isExpanded(expanded: Record<string, boolean>, key: string): boolean {
  return expanded[key] ?? defaultExpanded(key);
}

/**
 * Flatten the four sections into an ordered, render-ready node list containing
 * only the rows currently visible under the given collapse state, filter, and
 * sort. This single list is what the component windows and navigates, which is
 * what keeps scrollbar geometry, roving tabindex, and keyboard order in lockstep.
 */
export function buildTreeNodes(args: BuildTreeArgs): TreeNode[] {
  const query = args.search.trim().toLowerCase();
  const nodes: TreeNode[] = [];

  // ---- Sites -------------------------------------------------------------
  const sitesKey = "section:sites";
  const sitesOpen = isExpanded(args.expanded, sitesKey);
  const filteredSites = args.sites.filter((site) => siteMatches(site, query));
  const sortedSites = [...filteredSites].sort(compareSites(args.siteSort));
  nodes.push({
    key: sitesKey,
    kind: "section",
    level: 1,
    label: "Sites",
    sectionId: "sites",
    expandable: true,
    expanded: sitesOpen,
    focusable: true,
    matchCount: filteredSites.length,
    totalCount: args.sites.length,
  });
  if (sitesOpen) {
    if (sortedSites.length === 0) {
      nodes.push(emptyRow("empty:sites", query ? "No sites match the filter" : "No sites yet"));
    }
    for (const site of sortedSites) {
      const siteKey = `site:${site.id}`;
      const hasDevices = site.devices.length > 0;
      const siteOpen = hasDevices && isExpanded(args.expanded, siteKey);
      nodes.push({
        key: siteKey,
        kind: "site",
        level: 2,
        label: site.name,
        ...(site.code === undefined ? {} : { detail: site.code }),
        selection: { kind: "site", id: site.id },
        expandable: hasDevices,
        expanded: siteOpen,
        parentKey: sitesKey,
        focusable: true,
        status: site.status,
      });
      if (siteOpen) {
        site.devices.forEach((device, index) => {
          nodes.push({
            key: `device:${device.id}`,
            kind: "device",
            level: 3,
            label: device.name,
            detail: device.managementIp,
            selection: { kind: "device", id: device.id },
            expandable: false,
            expanded: false,
            parentKey: siteKey,
            focusable: true,
            status: device.status,
            deviceIndex: index,
          });
        });
      }
    }
  }

  // ---- Links -------------------------------------------------------------
  const linksKey = "section:links";
  const linksOpen = isExpanded(args.expanded, linksKey);
  const filteredLinks = args.links.filter((link) => linkMatches(link, query));
  const sortedLinks = [...filteredLinks].sort(compareLinks(args.linkSort));
  nodes.push({
    key: linksKey,
    kind: "section",
    level: 1,
    label: "Links",
    sectionId: "links",
    expandable: true,
    expanded: linksOpen,
    focusable: true,
    matchCount: filteredLinks.length,
    totalCount: args.linkTotal,
  });
  if (linksOpen) {
    if (sortedLinks.length === 0) {
      nodes.push(
        emptyRow(
          "empty:links",
          query ? "No links match the filter" : "No RF links in this scenario",
        ),
      );
    }
    for (const link of sortedLinks) {
      nodes.push({
        key: `link:${link.id}`,
        kind: "link",
        level: 2,
        label: link.name,
        detail: `${link.frequencyGhz} GHz · ${formatDistance(link.distanceMeters, args.unitSystem)}`,
        selection: { kind: "link", id: link.id },
        expandable: false,
        expanded: false,
        parentKey: linksKey,
        focusable: true,
        status: link.status,
      });
    }
    // The Links branch owns its own create path (plan item 12: "+" creates).
    nodes.push({
      key: "action:plan-link",
      kind: "action",
      level: 2,
      label: sortedLinks.length > 0 ? "Plan another link" : "Plan RF link",
      expandable: false,
      expanded: false,
      parentKey: linksKey,
      focusable: true,
    });
  }

  // ---- IP networks (browse; ends in a quiet Manage… row) -----------------
  appendRecordSection({
    nodes,
    sectionId: "ipNetworks",
    label: "IP networks",
    manageLabel: "Manage IP networks…",
    records: args.ipPrefixes,
    total: args.ipNetworkTotal,
    kind: "ipPrefix",
    // Browse-only: the Inspector has no IP-prefix surface yet, so selecting a
    // prefix would blank the inspector and be bounced by the selection-repair
    // effect. Rows expand for context; "Manage IP networks…" opens the editor.
    selectionKind: undefined,
    query,
    expanded: args.expanded,
    emptyText: "No IP networks yet",
  });

  // ---- Inventory ---------------------------------------------------------
  appendRecordSection({
    nodes,
    sectionId: "inventory",
    label: "Inventory",
    manageLabel: "Manage inventory…",
    records: args.equipment,
    total: args.inventoryTotal,
    kind: "equipment",
    // Equipment is not an app Selection kind, so these rows are navigable but
    // carry no selection payload.
    selectionKind: undefined,
    query,
    expanded: args.expanded,
    emptyText: "No inventory yet",
  });

  return nodes;
}

function emptyRow(key: string, label: string): TreeNode {
  return {
    key,
    kind: "empty",
    level: 2,
    label,
    expandable: false,
    expanded: false,
    focusable: false,
  };
}

interface RecordSectionArgs {
  nodes: TreeNode[];
  sectionId: SectionId;
  label: string;
  manageLabel: string;
  records: Array<IpPrefixSummary | EquipmentSummary>;
  total: number;
  kind: Extract<TreeNodeKind, "ipPrefix" | "equipment">;
  selectionKind: Selection["kind"] | undefined;
  query: string;
  expanded: Record<string, boolean>;
  emptyText: string;
}

function appendRecordSection(args: RecordSectionArgs): void {
  const sectionKey = `section:${args.sectionId}`;
  const open = isExpanded(args.expanded, sectionKey);
  const filtered = args.records.filter((record) => recordMatches(record, args.query));
  // Badge total prefers the real list length; falls back to the count App passes
  // today while the record arrays are not yet wired through.
  const total = args.records.length > 0 ? args.records.length : args.total;
  args.nodes.push({
    key: sectionKey,
    kind: "section",
    level: 1,
    label: args.label,
    sectionId: args.sectionId,
    expandable: true,
    expanded: open,
    focusable: true,
    matchCount: args.records.length > 0 ? filtered.length : total,
    totalCount: total,
  });
  if (!open) return;
  if (filtered.length === 0) {
    args.nodes.push(emptyRow(`empty:${args.sectionId}`, args.emptyText));
  }
  for (const record of filtered) {
    const node: TreeNode = {
      key: `${args.kind}:${record.id}`,
      kind: args.kind,
      level: 2,
      label: record.label,
      expandable: false,
      expanded: false,
      parentKey: sectionKey,
      focusable: true,
    };
    if (record.detail !== undefined) node.detail = record.detail;
    if (args.selectionKind) node.selection = { kind: args.selectionKind, id: record.id };
    args.nodes.push(node);
  }
  args.nodes.push({
    key: `manage:${args.sectionId}`,
    kind: "manage",
    level: 2,
    label: args.manageLabel,
    sectionId: args.sectionId,
    expandable: false,
    expanded: false,
    parentKey: sectionKey,
    focusable: true,
  });
}
