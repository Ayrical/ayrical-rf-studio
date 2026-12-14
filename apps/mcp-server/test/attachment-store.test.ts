import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachmentDirectory,
  attachmentSha256,
  LocalAttachmentStore,
  MAX_ATTACHMENT_BYTES,
} from "../src/attachment-store.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("LocalAttachmentStore", () => {
  it("verifies digests and treats an existing digest path as immutable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-attachments-"));
    directories.push(directory);
    const project = join(directory, "test.rfstudio");
    const store = new LocalAttachmentStore(project);
    const bytes = Buffer.from("inspection");
    const digest = await store.put(bytes);
    expect(digest).toBe(attachmentSha256(bytes));
    await expect(store.put(bytes, "0".repeat(64))).rejects.toThrow("digest mismatch");
    await writeFile(store.path(digest), "corrupt");
    await expect(store.put(bytes)).rejects.toThrow("corrupt");
  });

  it("keeps immutable bytes when metadata lifecycle removes its reference", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-attachments-"));
    directories.push(directory);
    const project = join(directory, "test.rfstudio");
    const store = new LocalAttachmentStore(project);
    const digest = await store.put(Buffer.from("photo"));
    expect(await readFile(join(attachmentDirectory(project), digest), "utf8")).toBe("photo");
  });

  it("enforces the decoded MCP attachment bound", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-attachments-"));
    directories.push(directory);
    await expect(
      new LocalAttachmentStore(join(directory, "test.rfstudio")).put(
        new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
      ),
    ).rejects.toThrow("byte limit");
  });
});
