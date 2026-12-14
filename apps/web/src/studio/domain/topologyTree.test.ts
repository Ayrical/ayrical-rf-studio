import { describe, expect, it } from "vitest";
import type { PlannedLink, Site } from "../types";
import { type BuildTreeArgs, buildTreeNodes, compareLinks, compareSites } from "./topologyTree";

function site(overrides: Partial<Site> & Pick<Site, "id" | "name" | "code">): Site {
  return {
    coordinates: [0, 0],
    elevationMeters: 0,
    structureHeightMeters: 0,
    status: "online",
    devices: [],
    ...overrides,
  };
}

function link(overrides: Partial<PlannedLink> & Pick<PlannedLink, "id" | "name">): PlannedLink {
  return {
    endpointIds: ["a", "b"],
    frequencyGhz: 11,
    channelMhz: 40,
    distanceMeters: 1000,
    initialBearingDegrees: null,
    pathLossDb: null,
    capacityMbps: null,
    availability: null,
    receiveLevelDbm: null,
    fadeMarginDb: null,
    status: "healthy",
    analysisStatus: "preliminary",
    geodesicEvidence: {
      calculationId: "calc",
      calculationVersion: "1",
      implementation: "test",
      assumptions: [],
      warnings: [],
      provenance: [],
    },
    ...overrides,
  };
}

const baseArgs = (overrides: Partial<BuildTreeArgs>): BuildTreeArgs => ({
  sites: [],
  links: [],
  ipPrefixes: [],
  equipment: [],
  linkTotal: 0,
  ipNetworkTotal: 0,
  inventoryTotal: 0,
  search: "",
  siteSort: "name",
  linkSort: "name",
  expanded: {},
  unitSystem: "metric" as const,
  ...overrides,
});

describe("compareSites", () => {
  it("produces the same order regardless of input order — the comparator alone is a total order", () => {
    // Two sites share a name so the tie must resolve on the immutable id, not on
    // however the array happened to arrive. This is the anti-jitter guarantee.
    const a = site({ id: "site-b", name: "Ridge", code: "DEN-002" });
    const b = site({ id: "site-a", name: "Ridge", code: "DEN-001" });
    const c = site({ id: "site-c", name: "Apex", code: "DEN-003" });

    const forward = [a, b, c].sort(compareSites("name")).map((s) => s.id);
    const reversed = [c, b, a].sort(compareSites("name")).map((s) => s.id);

    expect(forward).toEqual(reversed);
    // Apex first (name), then the two Ridge rows in id order: site-a before site-b.
    expect(forward).toEqual(["site-c", "site-a", "site-b"]);
  });

  it("sorts by code and by status with the same stable tiebreak", () => {
    const online = site({ id: "z", name: "Z", code: "DEN-050", status: "online" });
    const planned = site({ id: "a", name: "A", code: "DEN-010", status: "planned" });
    expect([online, planned].sort(compareSites("code")).map((s) => s.id)).toEqual(["a", "z"]);
    // status: online (0) ranks before planned (1)
    expect([planned, online].sort(compareSites("status")).map((s) => s.id)).toEqual(["z", "a"]);
  });

  it("falls back to the site name when sorting sites without codes", () => {
    const zulu = site({ id: "site:zulu", name: "Zulu" });
    const alpha = site({ id: "site:alpha", name: "Alpha" });

    expect([zulu, alpha].sort(compareSites("code")).map((s) => s.name)).toEqual(["Alpha", "Zulu"]);
  });
});

describe("compareLinks", () => {
  it("orders numerically by frequency and distance, breaking ties on id", () => {
    const low = link({ id: "l2", name: "Same", frequencyGhz: 6, distanceMeters: 5000 });
    const high = link({ id: "l1", name: "Same", frequencyGhz: 23, distanceMeters: 500 });
    expect([high, low].sort(compareLinks("frequency")).map((l) => l.id)).toEqual(["l2", "l1"]);
    expect([low, high].sort(compareLinks("distance")).map((l) => l.id)).toEqual(["l1", "l2"]);
    // equal names sort by id, not insertion order
    expect([low, high].sort(compareLinks("name")).map((l) => l.id)).toEqual(["l1", "l2"]);
  });
});

describe("buildTreeNodes", () => {
  it("shows a name-only site without using its id as row detail", () => {
    const internalId = "site:local:eb7a3ea9-b594-4d92-9050-8d8bcf022fa5";
    const nodes = buildTreeNodes(
      baseArgs({ sites: [site({ id: internalId, name: "Test Tower 1" })] }),
    );
    const siteNode = nodes.find((node) => node.kind === "site");

    expect(siteNode?.label).toBe("Test Tower 1");
    expect(siteNode?.detail).toBeUndefined();
  });

  it("keeps a short site code as row detail", () => {
    const nodes = buildTreeNodes(
      baseArgs({ sites: [site({ id: "site:lookout", name: "Lookout", code: "DEN-001" })] }),
    );

    expect(nodes.find((node) => node.kind === "site")?.detail).toBe("DEN-001");
  });

  it("omits child rows when a section is collapsed and includes them when open", () => {
    const sites = [site({ id: "s1", name: "Alpha", code: "DEN-001" })];
    const collapsed = buildTreeNodes(baseArgs({ sites, expanded: { "section:sites": false } }));
    expect(collapsed.some((n) => n.key === "site:s1")).toBe(false);

    const open = buildTreeNodes(baseArgs({ sites, expanded: { "section:sites": true } }));
    expect(open.some((n) => n.key === "site:s1")).toBe(true);
  });

  it("reports filtered vs total match counts per section", () => {
    const sites = [
      site({ id: "s1", name: "North Ridge", code: "DEN-001" }),
      site({ id: "s2", name: "South Face", code: "DEN-002" }),
    ];
    const nodes = buildTreeNodes(baseArgs({ sites, search: "north" }));
    const section = nodes.find((n) => n.sectionId === "sites");
    expect(section?.matchCount).toBe(1);
    expect(section?.totalCount).toBe(2);
    // only the matching site is emitted
    expect(nodes.filter((n) => n.kind === "site")).toHaveLength(1);
  });

  it("filters the links branch too, not only sites", () => {
    const links = [link({ id: "l1", name: "Backbone A" }), link({ id: "l2", name: "Spur B" })];
    const nodes = buildTreeNodes(baseArgs({ links, linkTotal: 2, search: "backbone" }));
    expect(nodes.filter((n) => n.kind === "link").map((n) => n.label)).toEqual(["Backbone A"]);
  });

  it("ends browse-only sections with a Manage… row and shows an empty state", () => {
    const nodes = buildTreeNodes(
      baseArgs({ ipNetworkTotal: 3, expanded: { "section:ipNetworks": true } }),
    );
    expect(nodes.some((n) => n.key === "empty:ipNetworks")).toBe(true);
    const manage = nodes.find((n) => n.key === "manage:ipNetworks");
    expect(manage?.kind).toBe("manage");
    expect(manage?.label).toBe("Manage IP networks…");
  });

  it("lists provided IP records inline above the Manage… row", () => {
    const nodes = buildTreeNodes(
      baseArgs({
        ipPrefixes: [{ id: "p1", label: "10.42.0.0/16", detail: "Backbone" }],
        expanded: { "section:ipNetworks": true },
      }),
    );
    const record = nodes.find((n) => n.kind === "ipPrefix");
    expect(record?.label).toBe("10.42.0.0/16");
    // Browse-only: the Inspector has no IP-prefix surface, so a selecting row
    // would blank the inspector and be bounced by the selection-repair effect.
    expect(record?.selection).toBeUndefined();
  });
});
