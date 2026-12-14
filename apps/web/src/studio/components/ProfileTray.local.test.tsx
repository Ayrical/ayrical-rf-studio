import type { createTerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverlessTerrainEvidence } from "../../local/localWorkspace";
import { usgsEpqsTerrainProvider } from "../domain/linkTerrainProvider";
import { createDemoProjectView } from "../test/demoProject";
import { ProfileTray } from "./ProfileTray";

afterEach(() => vi.unstubAllGlobals());

function epqs() {
  return vi.fn(
    async (_input: string | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          value: "2981.04",
          rasterId: 40171,
          resolution: 1,
          attributes: { AcquisitionDate: "9/1/2023" },
        }),
      ),
  );
}

function renderTray(overrides: Partial<Parameters<typeof ProfileTray>[0]> = {}) {
  const view = createDemoProjectView();
  if (!view.link) throw new Error("Expected demo link");
  const onRecordTerrain = vi.fn(async () => ({ ok: true, message: "Recorded terrain." }));
  render(
    <ProfileTray
      projectId="project:local"
      cloudProjectId={`local:${crypto.randomUUID()}`}
      userId="user:local"
      terrainEvidence={serverlessTerrainEvidence}
      scenarioId="baseline"
      link={view.link}
      sites={view.sites}
      projectRevision={3}
      collapsed={false}
      onToggle={vi.fn()}
      onCompare={vi.fn()}
      canCompare={false}
      onRecordTerrain={onRecordTerrain}
      {...overrides}
    />,
  );
  return { view, link: view.link, onRecordTerrain };
}

describe("ProfileTray in a local workspace", () => {
  it("acquires the link profile from USGS EPQS and records it, with no server request", async () => {
    const server = vi.fn(async () => {
      throw new Error("no request may reach the serving origin");
    });
    vi.stubGlobal("fetch", server);
    const fetch = epqs();
    const { link, onRecordTerrain } = renderTray({
      terrainProvider: usgsEpqsTerrainProvider({ fetch }),
    });

    const acquire = await screen.findByRole("button", { name: "Acquire USGS" });
    expect(acquire).toBeEnabled();
    await userEvent.click(acquire);

    await waitFor(() => expect(onRecordTerrain).toHaveBeenCalledTimes(1));
    const [linkId, terrain, revision] = onRecordTerrain.mock.calls[0] as unknown as [
      string,
      ReturnType<typeof createTerrainProfilePackage>,
      number,
    ];
    expect(linkId).toBe(link.id);
    expect(revision).toBe(3);
    expect(terrain.profile.providerId).toBe("usgs-epqs");
    expect(fetch).toHaveBeenCalled();
    expect(server).not.toHaveBeenCalled();
    expect(await screen.findByText("Recorded terrain.")).toBeVisible();
  });
});
