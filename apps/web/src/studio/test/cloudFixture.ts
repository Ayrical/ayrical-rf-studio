import { commitRequestSchema, paths } from "@ayrical-rf/cloud-api";
import {
  appendRecordedTransaction,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
  rechainRecordedTransaction,
  stateAtRevision,
} from "@ayrical-rf/project-core";
import { vi } from "vitest";
import { CloudProjectSession, type CloudProjectStoreInput } from "../domain/cloudProjectSession";
export const NOW = "2026-09-21T12:00:00.000Z";
export const USER = "signed-in-editor";
export function initial() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "local-project",
      name: "Original",
      actorId: USER,
      createdAt: NOW,
    }),
    NOW,
  );
}
export function rename(ledger: ProjectLedger, name: string, actorId = USER) {
  const snapshot = currentSnapshot(ledger);
  return commitTransaction(
    ledger,
    [{ type: "update-project", project: { ...snapshot.state.project, name } }],
    {
      transactionId: `transaction:${name}`,
      actorId,
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: snapshot.revision,
      reason: `Rename to ${name}`,
    },
  );
}

/** Exercises the real cookie transport and recovery, not a mocked acknowledgement shortcut. */
export class CloudFixture {
  ledger: ProjectLedger;
  constructor(ledger = initial()) {
    this.ledger = ledger;
    this.genesisCreatedAt = ledger.snapshots[0]!.createdAt;
  }
  readonly projectId = `cloud-${crypto.randomUUID()}`;
  readonly orgId = `org-${crypto.randomUUID()}`;
  readonly requests: { path: string; init: RequestInit }[] = [];
  mode: "normal" | "drop-before" | "drop-after" | "deny" | "fake-ack" | "bad-ack" = "normal";
  readError = false;
  genesisCreatedAt = NOW;
  activeUser = USER;
  switchUserAtCommit = false;
  damageTail: "checksum" | "truncate" | undefined;
  postGate: Promise<void> | undefined;
  readonly fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input);
    this.requests.push({ path, init });
    const url = new URL(path, "https://studio.example.test");
    const headers = new Headers(init.headers);
    if (this.switchUserAtCommit && init.method === "POST") this.activeUser = "another-user";
    if (headers.get("X-RFStudio-Expected-User") !== this.activeUser)
      return this.error(403, "forbidden", "Session identity changed");
    if (this.readError && init.method !== "POST")
      return this.error(401, "unauthorized", "Sign in again");
    if (url.pathname === paths.me)
      return Response.json({
        user: { id: this.activeUser, name: "Editor", email: "editor@example.test" },
        organizations: [
          {
            id: this.orgId,
            name: "Organization",
            slug: "org",
            role: "editor",
          },
        ],
      });
    if (url.pathname === paths.project(this.projectId))
      return Response.json({
        id: this.projectId,
        orgId: this.orgId,
        localProjectId: currentSnapshot(this.ledger).state.project.id,
        name: currentSnapshot(this.ledger).state.project.name,
        lifecycleState: "proposed",
        portableFormat: "rfstudio.portable-project",
        portableFormatVersion: 6,
        projectSchemaVersion: 3,
        currentRevision: currentSnapshot(this.ledger).revision,
        createdBy: USER,
        createdAt: NOW,
        updatedAt: NOW,
        scenarios: [],
      });
    if (url.pathname === paths.projectHead(this.projectId))
      return Response.json(this.head(currentSnapshot(this.ledger).revision));
    if (url.pathname === paths.projectLatestCheckpoint(this.projectId)) {
      const bound = url.searchParams.get("atOrBeforeRevision");
      const revision =
        bound === "0" ? 0 : Math.floor(currentSnapshot(this.ledger).revision / 100) * 100;
      return Response.json({ ...this.head(revision), createdAt: this.genesisCreatedAt });
    }
    if (url.pathname === paths.projectTransactions(this.projectId)) {
      const after = Number(url.searchParams.get("after"));
      return Response.json({
        commits: this.ledger.transactions
          .filter((transaction) => transaction.committedRevision > after)
          .filter(
            (transaction) =>
              this.damageTail !== "truncate" || transaction !== this.ledger.transactions.at(-1),
          )
          .slice(0, 7)
          .map((transaction) => {
            const { chainChecksum: _, ...portable } = transaction;
            return {
              transaction: portable,
              snapshotChecksum:
                this.damageTail === "checksum" && transaction === this.ledger.transactions.at(-1)
                  ? "corrupted"
                  : checksum(stateAtRevision(this.ledger, transaction.committedRevision)),
            };
          }),
        headRevision: currentSnapshot(this.ledger).revision,
      });
    }
    if (url.pathname === paths.projectCommits(this.projectId)) {
      if (this.postGate) await this.postGate;
      const mode = this.mode;
      this.mode = "normal";
      if (mode === "drop-before") throw new TypeError("Connection lost before response");
      if (mode === "deny") return this.error(403, "forbidden", "Editing needs the editor role");
      const body = commitRequestSchema.parse(JSON.parse(String(init.body)));
      if (body.baseRevision !== currentSnapshot(this.ledger).revision)
        return this.error(409, "revision_conflict", "Another editor changed the project", {
          currentRevision: currentSnapshot(this.ledger).revision,
        });
      if (mode !== "fake-ack")
        this.ledger = appendRecordedTransaction(
          this.ledger,
          rechainRecordedTransaction(this.ledger, body.transaction),
          body.resultingState,
        );
      if (mode === "drop-after") throw new TypeError("Connection lost after commit");
      if (mode === "bad-ack") return Response.json({ success: true });
      return Response.json({ committedRevision: body.baseRevision + 1, wasDuplicate: false });
    }
    throw new Error(`Unexpected request ${path}`);
  };
  head(revision: number) {
    const state = stateAtRevision(this.ledger, revision);
    return { revision, state, snapshotChecksum: checksum(state), stateSha256: "0".repeat(64) };
  }
  error(status: number, code: string, message: string, details?: unknown) {
    return Response.json(
      { error: { code, message, ...(details === undefined ? {} : { details }) } },
      { status },
    );
  }
  input(): CloudProjectStoreInput {
    return {
      initialLedger: this.ledger,
      cloudProjectId: this.projectId,
      orgId: this.orgId,
      userId: USER,
    };
  }
  connect() {
    vi.stubGlobal("fetch", vi.fn(this.fetch));
    return new CloudProjectSession(this.input());
  }
  posts() {
    return this.requests.filter(({ init }) => init.method === "POST");
  }
}
