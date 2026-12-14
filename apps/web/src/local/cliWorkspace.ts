import { currentSnapshot, importProjectJson } from "@ayrical-rf/project-core";
import { useEffect, useState } from "react";
import { z } from "zod";
import { usgsEpqsTerrainProvider } from "../studio/domain/linkTerrainProvider";
import { downloadTextFile } from "../studio/domain/projectDownload";
import type {
  ProjectDocument,
  ProjectDocumentInput,
  ProjectWorkspace,
  RunSplat,
} from "../studio/domain/projectWorkspace";
import { LOCAL_ACTOR_ID, LocalProjectSession } from "./localProjectSession";
import { serverlessTerrainEvidence } from "./localWorkspace";
import { PROJECT_MEDIA_TYPE, projectFileName, serializeProjectFile } from "./projectFile";

const splatResult = z.object({
  pathLossDb: z.number().finite(),
  model: z.enum(["itm", "itwom"]),
  report: z.string(),
  warnings: z.array(z.string()).default([]),
  provenance: z.record(z.string(), z.unknown()),
});

function requireTag(response: Response): string {
  const tag = response.headers.get("etag");
  if (!tag || tag.startsWith("W/"))
    throw new Error("The CLI did not confirm the project revision. Reopen the workspace.");
  return tag;
}

async function check(response: Response) {
  if (response.ok) return;
  if (response.status === 409 || response.status === 412)
    throw new Error(
      "The file changed on disk. Copy your draft, close this panel and review the latest revision.",
    );
  if (response.status === 401 || response.status === 403)
    throw new Error("Open the current workspace link printed by rf-studio serve.");
  const data = await response.json().catch(() => null);
  throw new Error(
    typeof data?.error === "string"
      ? data.error
      : `CLI workspace request failed (${response.status}).`,
  );
}

export async function connectCliWorkspace(
  grant: string,
  signal: AbortSignal,
): Promise<ProjectWorkspace> {
  const request = (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${grant}`);
    return fetch(path, {
      ...init,
      headers,
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      mode: "same-origin",
    });
  };
  const path = "/workspace/project";
  const response = await request(path, { signal });
  await check(response);
  const ledger = importProjectJson(await response.text());
  let tag = requireTag(response);
  const session = new LocalProjectSession(async (_head, _candidate, json) => {
    const result = await request(path, {
      method: "PUT",
      headers: { "If-Match": tag, "Content-Type": "application/json" },
      body: json,
    });
    await check(result);
    tag = requireTag(result);
  }, ledger);

  const runSplat: RunSplat = async (study, signal) => {
    const result = await request("/workspace/splat", {
      method: "POST",
      headers: { "If-Match": tag, "Content-Type": "application/json" },
      body: JSON.stringify(study),
      signal,
    });
    await check(result);
    const parsed = splatResult.safeParse(await result.json());
    if (!parsed.success || parsed.data.model !== study.model)
      throw new Error("The CLI did not return a valid result for this model.");
    return parsed.data;
  };

  async function refresh(signal: AbortSignal) {
    const before = tag;
    const latest = await request(path, { headers: { "If-None-Match": before }, signal });
    if (latest.status === 304) return;
    await check(latest);
    const next = importProjectJson(await latest.text());
    const nextTag = requireTag(latest);
    if (signal.aborted || session.getSnapshot().busy || before !== tag) return;
    session.follow(next);
    tag = nextTag;
  }

  function useDocument(project: ProjectDocumentInput): ProjectDocument {
    const [problem, setProblem] = useState<string>();
    useEffect(() => {
      if (project.editing || project.busy) return;
      const controller = new AbortController();
      const { signal } = controller;
      let timer: number;
      async function poll() {
        try {
          await refresh(signal);
          if (!signal.aborted) setProblem(undefined);
        } catch (error) {
          if (!signal.aborted)
            setProblem(error instanceof Error ? error.message : "Cannot reach the CLI.");
        }
        if (!signal.aborted) timer = window.setTimeout(poll, 2000);
      }
      void poll();
      return () => {
        controller.abort();
        window.clearTimeout(timer);
      };
    }, [project.editing, project.busy]);

    const label = problem ? "CLI disconnected" : project.busy ? "Saving to file…" : "CLI connected";
    return {
      status: {
        state: problem ? "unsaved" : project.busy ? "pending" : "saved",
        label,
        summary: label,
      },
      ...(problem ? { warning: problem } : {}),
      headerAction: {
        command: "file.saveAs",
        label: "Download",
        ariaLabel: "Download project",
        title: "Download a separate project copy",
      },
      commandTitles: {
        save: "Changes save directly to the CLI file",
        saveAs: "Download a separate project copy",
      },
      canSave: false,
      save: async () => undefined,
      saveAs: async () => {
        downloadTextFile(
          serializeProjectFile(project.ledger),
          projectFileName(project.projectName),
          PROJECT_MEDIA_TYPE,
        );
        return undefined;
      },
    };
  }

  return {
    store: { session, actorId: LOCAL_ACTOR_ID },
    terrainScope: {
      projectId: `cli:${currentSnapshot(ledger).state.project.id}`,
      userId: LOCAL_ACTOR_ID,
      evidence: serverlessTerrainEvidence,
    },
    terrainProvider: usgsEpqsTerrainProvider(),
    cli: { runSplat: response.headers.get("X-Splat-Available") === "1" ? runSplat : null },
    useDocument,
  };
}
