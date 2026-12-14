import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileProjectRepository } from "@ayrical-rf/mcp-server/application";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  exportProjectJson,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWorkspace } from "../src/workspace.js";

const now = "2026-01-01T00:00:00.000Z";
let directory: string;
let repository: FileProjectRepository;
let workspace: Awaited<ReturnType<typeof startWorkspace>>;
let origin: string;
let headers: Record<string, string>;
let initial: ProjectLedger;

function rename(ledger: ProjectLedger, name: string, actorId = "user:local") {
  return commitTransaction(
    ledger,
    [{ type: "update-project", project: { ...currentState(ledger).project, name } }],
    { transactionId: name, occurredAt: now, actorId, actorType: "human", reason: "Workspace test" },
  );
}

function save(candidate: ProjectLedger, tag: string) {
  return fetch(`${origin}/workspace/project`, {
    method: "PUT",
    headers: { ...headers, "If-Match": tag },
    body: exportProjectJson(candidate),
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rf-workspace-"));
  repository = new FileProjectRepository(join(directory, "plan.rfstudio"));
  initial = createProjectLedger(
    createEmptyProject({
      projectId: "ridge",
      name: "Ridge",
      createdAt: now,
      actorId: "user:local",
    }),
  );
  await writeFile(repository.path, exportProjectJson(initial));
  await writeFile(join(directory, "index.html"), "Planner");
  workspace = await startWorkspace(repository.path, { uiDirectory: directory });
  const url = new URL(workspace.url);
  origin = url.origin;
  headers = { Origin: origin, Authorization: `Bearer ${url.hash.slice(1)}` };
});

afterEach(async () => {
  workspace.server.close();
  await rm(directory, { recursive: true, force: true });
});

describe("file-backed browser workspace", () => {
  it("serves only planner assets and requires a local session for project access", async () => {
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    expect(await (await fetch(workspace.url)).text()).toBe("Planner");
    expect((await fetch(`${origin}/plan.rfstudio`)).status).toBe(404);
    expect((await fetch(`${origin}/workspace/project`)).status).toBe(401);
    expect(
      (
        await fetch(`${origin}/workspace/project`, {
          headers: { ...headers, Origin: "https://example.org" },
        })
      ).status,
    ).toBe(403);
  });

  it("shares one transaction history across browser and external writes and refuses stale edits", async () => {
    const endpoint = `${origin}/workspace/project`;
    const response = await fetch(endpoint, { headers });
    const tag = response.headers.get("etag") ?? "";
    const ledger = importProjectJson(await response.text());
    expect((await fetch(endpoint, { headers: { ...headers, "If-None-Match": tag } })).status).toBe(
      304,
    );
    const changed = rename(ledger, "Browser");
    const saved = await save(changed, tag);
    expect(saved.status).toBe(204);
    const nextTag = saved.headers.get("etag") ?? "";
    expect(nextTag).not.toBe(tag);
    expect(
      (await fetch(endpoint, { headers: { ...headers, "If-None-Match": nextTag } })).status,
    ).toBe(304);
    const external = await repository.loadForUpdate();
    expect(currentState(external.ledger).project.name).toBe("Browser");
    await repository.save(rename(external.ledger, "External", "cli"), 1, external.contentSha256);
    expect((await save(rename(changed, "Stale"), nextTag)).status).toBe(409);
    const current = await fetch(endpoint, { headers: { ...headers, "If-None-Match": nextTag } });
    expect(currentState(importProjectJson(await current.text())).project.name).toBe("External");
  });

  it("checks the actor, original history and revision before committing", async () => {
    const endpoint = `${origin}/workspace/project`;
    const response = await fetch(endpoint, { headers });
    const tag = response.headers.get("etag") ?? "";
    expect((await save(rename(initial, "Fake", "other"), tag)).status).toBe(400);
    expect((await save(rename(rename(initial, "one"), "two"), tag)).status).toBe(400);
    expect((await save(rename(initial, "NoToken"), "")).status).toBe(409);
    expect((await repository.load()).transactions).toHaveLength(0);
    expect(response.headers.get("X-Splat-Available")).toBe("0");
    const study = await fetch(`${origin}/workspace/splat`, {
      method: "POST",
      headers: { ...headers, "If-Match": tag },
      body: "{}",
    });
    expect(study.status).toBe(400);
    expect(await study.text()).toContain("--splat-terrain");
  });
});
