import { currentSnapshot } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { buildHandoffExport } from "./exportWorkflow";

describe("desktop handoff export policy", () => {
  const state = currentSnapshot(createDemoLedger()).state;

  it("defaults to a customer-safe artifact that does not traverse network inventory", async () => {
    const artifact = await buildHandoffExport(state, { format: "geojson" });

    expect(artifact.securityProfile).toBe("customer");
    for (const secret of [
      state.project.id,
      state.sites[0]?.id,
      state.devices[0]?.id,
      state.interfaces[0]?.id,
      state.ipAddresses[0]?.address,
      state.equipment[0]?.id,
      state.scenarios[0]?.provenance.actorId,
    ]) {
      if (secret) expect(artifact.content).not.toContain(secret);
    }
  });

  it("adds internal topology metadata only after explicit selection", async () => {
    const artifact = await buildHandoffExport(state, {
      format: "kml",
      securityProfile: "internal",
    });

    expect(artifact.securityProfile).toBe("internal");
    expect(artifact.content).toContain(state.project.id);
    expect(artifact.content).toContain(state.sites[0]?.id);
    expect(artifact.content).not.toContain(state.ipAddresses[0]?.address);
  });

  it("requires ledger context instead of guessing the revision or latest result", async () => {
    await expect(buildHandoffExport(state, { format: "assessment" })).rejects.toThrow(
      /current project revision/,
    );
  });

  it("builds a binary native LINKPlanner handoff with explicit warnings", async () => {
    const artifact = await buildHandoffExport(state, { format: "lpp" });
    expect(artifact.fileExtension).toBe(".lpp");
    if (typeof artifact.content === "string") throw new Error("expected binary LPP content");
    expect(new TextDecoder().decode(artifact.content.slice(0, 3))).toBe("BZh");
    expect(artifact.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "lpp-export-minimal-vendor-fields" }),
      ]),
    );
  });
});
