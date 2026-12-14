import { describe, expect, it } from "vitest";
import {
  type LinkTerrainOperation,
  type LinkTerrainRequestToken,
  LinkTerrainWorkflowController,
} from "./linkTerrainWorkflowController";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const linkA: LinkTerrainRequestToken = {
  projectId: "project:one",
  scenarioId: "scenario:one",
  linkId: "link:a",
  cacheKey: "cache:a",
  projectRevision: 10,
};
const linkB: LinkTerrainRequestToken = { ...linkA, linkId: "link:b", cacheKey: "cache:b" };

async function expectStaleCompletionSuppressed(operation: LinkTerrainOperation) {
  const controller = new LinkTerrainWorkflowController();
  controller.activate(linkA);
  const request = controller.begin(operation);
  const completion = deferred<string>();
  const surfaced: string[] = [];
  const work = completion.promise.then((value) =>
    controller.commit(request, () => surfaced.push(value)),
  );

  controller.activate(linkB);
  completion.resolve(`${operation}:link-a`);

  await expect(work).resolves.toBe(false);
  expect(surfaced).toEqual([]);
}

describe("link terrain workflow controller", () => {
  it.each(["cache", "acquire", "itm"] as const)(
    "suppresses a stale %s completion after switching links",
    expectStaleCompletionSuppressed,
  );

  it("suppresses imported-file state after persistence completes on the old link", async () => {
    const controller = new LinkTerrainWorkflowController();
    controller.activate(linkA);
    const request = controller.begin("import");
    const persistence = deferred<void>();
    const surfaced: string[] = [];
    const work = persistence.promise.then(() =>
      controller.commit(request, () => surfaced.push("imported link A")),
    );

    controller.activate(linkB);
    persistence.resolve();

    await expect(work).resolves.toBe(false);
    expect(surfaced).toEqual([]);
  });

  it("uses an operation generation so an older ITM invocation cannot replace a newer one", () => {
    const controller = new LinkTerrainWorkflowController();
    controller.activate(linkA);
    const first = controller.begin("itm");
    const second = controller.begin("itm");

    expect(controller.isCurrent(first)).toBe(false);
    expect(controller.isCurrent(second)).toBe(true);
  });
});
