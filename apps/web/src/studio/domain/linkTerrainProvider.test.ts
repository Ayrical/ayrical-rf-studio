import {
  parseTerrainProfilePackage,
  serializeTerrainProfilePackage,
  USGS_EPQS_ENDPOINT,
} from "@ayrical-rf/terrain-core";
import { describe, expect, it, vi } from "vitest";
import { serverlessTerrainEvidence } from "../../local/localWorkspace";
import { usgsEpqsTerrainProvider } from "./linkTerrainProvider";
import { putTerrainBlob, readCogRange, readTerrainBlob } from "./terrainPersistence";
import { terrainLinkContext } from "./terrainWorkflow";

const NOW = "2026-10-12T12:00:00.000Z";
const scope = {
  projectId: "local:test",
  userId: "user:local",
  evidence: serverlessTerrainEvidence,
};
const sites = [
  {
    id: "site:a",
    name: "A",
    coordinates: [-105.5, 39.7] as [number, number],
  },
  {
    id: "site:b",
    name: "B",
    coordinates: [-105.48, 39.71] as [number, number],
  },
];
const link = {
  id: "link:ab",
  name: "A ↔ B",
  endpointIds: ["site:a", "site:b"] as [string, string],
  antennaHeightsMetersAgl: [20, 20] as [number, number],
};

function epqs(value: (url: URL) => number) {
  return vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    return new Response(
      JSON.stringify({
        location: { x: Number(url.searchParams.get("x")), y: Number(url.searchParams.get("y")) },
        value: String(value(url)),
        rasterId: 40171,
        resolution: 1,
        attributes: { AcquisitionDate: "9/1/2023" },
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
}

describe("USGS EPQS link terrain", () => {
  it("samples the planned path directly from USGS into a verified, hashed package", async () => {
    const plan = terrainLinkContext(link as never, sites as never).plan;
    const fetch = epqs(() => 2900);
    const provider = usgsEpqsTerrainProvider({ fetch, now: () => NOW });

    const { terrain, evidenceBytes } = await provider.acquire(scope, link.id, plan, {});

    expect(evidenceBytes).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(plan.samples.length);
    for (const [input, init] of fetch.mock.calls) {
      const url = new URL(String(input));
      expect(`${url.origin}${url.pathname}`).toBe(USGS_EPQS_ENDPOINT);
      expect(url.searchParams.get("wkid")).toBe("4326");
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    }
    expect(terrain.profile).toMatchObject({ linkId: link.id, providerId: "usgs-epqs" });
    expect(terrain.profile.diagnostics.complete).toBe(true);
    expect(terrain.profile.samples[0]?.source).toMatchObject({
      providerId: "usgs-epqs",
      endpoint: USGS_EPQS_ENDPOINT,
      retrievedAt: NOW,
      rasterId: 40171,
      resolutionMeters: 1,
    });
    expect(terrain.profile.samples[0]?.source.responseSha256).toMatch(/^[a-f0-9]{64}$/);
    // The same parser that guards imported `.rfstudio-terrain` packages accepts it unchanged.
    expect(parseTerrainProfilePackage(serializeTerrainProfilePackage(terrain))).toEqual(terrain);
  });

  it("refuses a path with missing samples rather than recording an incomplete profile", async () => {
    const plan = terrainLinkContext(link as never, sites as never).plan;
    const fetch = epqs(() => -1_000_000);
    const provider = usgsEpqsTerrainProvider({ fetch, now: () => NOW });
    await expect(provider.acquire(scope, link.id, plan, {})).rejects.toThrow(
      /missing terrain samples.*nothing was recorded/,
    );
  });
});

describe("terrain evidence in a workspace without a server", () => {
  it("refuses COG evidence reads and writes without any request", async () => {
    const server = vi.fn();
    vi.stubGlobal("fetch", server);
    try {
      const sha256 = "a".repeat(64);
      await expect(readTerrainBlob(scope, sha256, 10)).rejects.toThrow(
        /stored on an Ayrical RF Studio server/,
      );
      await expect(putTerrainBlob(scope, new Uint8Array([1, 2, 3]))).rejects.toThrow(
        /stored on an Ayrical RF Studio server/,
      );
      await expect(readCogRange(scope, { sha256, byteSize: 10 }, 0, 4)).rejects.toThrow(
        /Ayrical RF Studio server/,
      );
      expect(server).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
