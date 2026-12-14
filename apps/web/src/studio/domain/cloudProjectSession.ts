import {
  type CollaborationRecoveryTransport,
  type RebasedChange,
  recoverProjectLedger,
} from "@ayrical-rf/collaboration-core";
import {
  canonicalEqual,
  checksum,
  cloneJson,
  currentSnapshot,
  exportProjectJson,
  importProjectJson,
  type ProjectLedger,
  stateAtRevision,
  type Transaction,
} from "@ayrical-rf/project-core";
import { type CloudProjectScope, CookieCloudProjectTransport } from "./cloudProject";
import type {
  ProjectSession,
  ProjectSessionActionResult,
  ProjectSessionSnapshot,
} from "./projectSession";

export interface CloudProjectStoreInput extends CloudProjectScope {
  initialLedger: ProjectLedger;
}
export interface CloudSessionTransport extends CollaborationRecoveryTransport {
  assertScope(scope: CloudProjectScope, localProjectId: string): Promise<void>;
}
export type CloudActionResult = ProjectSessionActionResult;
export type CloudProjectSnapshot = ProjectSessionSnapshot;
interface PendingEdit {
  change: RebasedChange;
  draft: string;
}

function portableTransaction(transaction: Transaction) {
  const { chainChecksum: _, ...portable } = transaction;
  return portable;
}

function assertContinuation(previous: ProjectLedger, next: ProjectLedger) {
  if (
    !canonicalEqual(
      previous.snapshots.find(({ revision }) => revision === 0),
      next.snapshots.find(({ revision }) => revision === 0),
    ) ||
    !canonicalEqual(
      previous.transactions.map(portableTransaction),
      next.transactions.slice(0, previous.transactions.length).map(portableTransaction),
    )
  )
    throw new Error(
      "Cloud history changed instead of extending the verified ledger. The current ledger and pending edit have been retained.",
    );
}

const unresolved = new Map<string, CloudProjectSession>();
function scopeKey(scope: CloudProjectScope) {
  return JSON.stringify([scope.userId, scope.orgId, scope.cloudProjectId]);
}
function warnBeforeUnload(event: BeforeUnloadEvent) {
  if (!unresolved.size) return;
  event.preventDefault();
  event.returnValue = "";
}

/** Only unresolved drafts survive route remounts in memory, isolated by authenticated scope. */
export function cloudProjectSession(input: CloudProjectStoreInput): CloudProjectSession {
  return unresolved.get(scopeKey(input)) ?? new CloudProjectSession(input);
}

/** Load failures may offer this exact user's draft for download, never an editable stale shell. */
export function lookupPendingCloudDraft(
  userId: string,
  cloudProjectId: string,
): { orgId: string; serializedDraft: string } | undefined {
  for (const session of unresolved.values()) {
    const draft = session.pendingDraftFor(userId, cloudProjectId);
    if (draft) return draft;
  }
  return undefined;
}

/** Serializes one exact commit envelope; canonical cloud replay is the only save acknowledgement. */
export class CloudProjectSession implements ProjectSession {
  private snapshot: CloudProjectSnapshot;
  private edit: PendingEdit | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly localProjectId: string;
  private readonly scope: CloudProjectScope;

  constructor(
    input: CloudProjectStoreInput,
    private readonly transport: CloudSessionTransport = new CookieCloudProjectTransport(
      input.userId,
    ),
  ) {
    const ledger = importProjectJson(exportProjectJson(input.initialLedger));
    this.scope = { userId: input.userId, orgId: input.orgId, cloudProjectId: input.cloudProjectId };
    this.localProjectId = currentSnapshot(ledger).state.project.id;
    this.snapshot = {
      ledger,
      pending: false,
      busy: false,
      warning: undefined,
      pendingDraftSerialized: undefined,
    };
  }

  readonly getSnapshot = () => this.snapshot;

  pendingDraftFor(userId: string, cloudProjectId: string) {
    return this.edit && this.scope.userId === userId && this.scope.cloudProjectId === cloudProjectId
      ? { orgId: this.scope.orgId, serializedDraft: this.edit.draft }
      : undefined;
  }
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(update: Partial<CloudProjectSnapshot>) {
    this.snapshot = {
      ...this.snapshot,
      ...update,
      pending: this.edit !== undefined,
      pendingDraftSerialized: this.edit?.draft,
    };
    const key = scopeKey(this.scope);
    if (this.edit) unresolved.set(key, this);
    else if (unresolved.get(key) === this) unresolved.delete(key);
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      if (unresolved.size) window.addEventListener("beforeunload", warnBeforeUnload);
    }
    for (const listener of this.listeners) listener();
  }

  private async recover(): Promise<ProjectLedger> {
    await this.transport.assertScope(this.scope, this.localProjectId);
    const ledger = await recoverProjectLedger(this.transport, this.scope.cloudProjectId);
    assertContinuation(this.snapshot.ledger, ledger);
    return ledger;
  }

  private acknowledged(ledger: ProjectLedger, edit: PendingEdit): boolean {
    const recorded = ledger.transactions.find(({ id }) => id === edit.change.transactionId);
    if (!recorded) return false;
    if (
      !canonicalEqual(
        portableTransaction(recorded),
        portableTransaction(edit.change.transaction),
      ) ||
      checksum(stateAtRevision(ledger, recorded.committedRevision)) !== edit.change.snapshotChecksum
    )
      throw new Error(
        "The pending transaction ID exists with different content. The draft is retained for review; it cannot be reported as saved.",
      );
    return true;
  }

  private accept(ledger: ProjectLedger) {
    this.edit = undefined;
    this.publish({ ledger, warning: undefined });
  }

  private failure(error: unknown): string {
    const message = error instanceof Error ? error.message : "Cloud request failed";
    return this.edit
      ? `${message} The pending edit is retained. Reconcile its status before retrying or discarding it.`
      : message;
  }

  reportError(error: unknown): string {
    const message = error instanceof Error ? error.message : "The edit could not be completed";
    this.publish({ warning: message });
    return message;
  }

  private async send(edit: PendingEdit): Promise<void> {
    await this.transport.assertScope(this.scope, this.localProjectId);
    const response = await this.transport.push(this.scope.cloudProjectId, cloneJson(edit.change));
    if (response.committedRevision !== edit.change.transaction.committedRevision)
      throw new Error("The cloud acknowledgement returned an unexpected revision");
    const canonical = await this.recover();
    if (!this.acknowledged(canonical, edit))
      throw new Error("The cloud acknowledgement could not be verified in authoritative history");
    this.accept(canonical);
  }

  async commit(candidate: ProjectLedger): Promise<void> {
    if (this.snapshot.busy || this.edit)
      throw new Error("Resolve the pending edit before making another change");
    const draft = exportProjectJson(candidate);
    const validated = importProjectJson(draft);
    const previous = this.snapshot.ledger;
    assertContinuation(previous, validated);
    const transaction = validated.transactions.at(-1);
    const baseRevision = currentSnapshot(previous).revision;
    if (
      !transaction ||
      validated.transactions.length !== previous.transactions.length + 1 ||
      transaction.baseRevision !== baseRevision
    )
      throw new Error("An edit must append exactly one transaction to the current cloud revision");
    if (transaction.actorId !== this.scope.userId || transaction.actorType !== "human")
      throw new Error("New browser transactions must identify the authenticated editor");
    this.edit = {
      draft,
      change: {
        originalTransactionId: transaction.id,
        transactionId: transaction.id,
        baseRevision,
        commands: [],
        transaction,
        resultingState: currentSnapshot(validated).state,
        snapshotChecksum: checksum(currentSnapshot(validated).state),
      },
    };
    this.publish({ busy: true, warning: undefined });
    try {
      await this.send(this.edit);
    } catch (error) {
      const message = this.failure(error);
      this.publish({ warning: message });
      throw new Error(message, { cause: error });
    } finally {
      this.publish({ busy: false });
    }
  }

  private async recoverAction(
    action: "reconcile" | "retry" | "discard",
  ): Promise<CloudActionResult> {
    if (this.snapshot.busy)
      return { ok: false, message: "Wait for the current cloud request to finish" };
    this.publish({ busy: true });
    try {
      const canonical = await this.recover();
      const edit = this.edit;
      if (action === "discard" && edit) {
        this.accept(canonical);
        return {
          ok: true,
          message:
            "Discarded the pending draft and loaded verified cloud history. Any edit already committed remains in history.",
        };
      }
      if (!edit || this.acknowledged(canonical, edit)) {
        this.accept(canonical);
        return {
          ok: true,
          message: edit
            ? "The pending edit is confirmed in cloud history."
            : "Loaded the current cloud history.",
        };
      }
      this.publish({ ledger: canonical });
      if (currentSnapshot(canonical).revision !== edit.change.baseRevision) {
        const message =
          "Cloud history advanced while this edit was pending. Download and review the draft, then discard it before editing the current revision. The old payload cannot be retried.";
        this.publish({ warning: message });
        return { ok: false, message };
      }
      if (action === "retry") {
        await this.send(edit);
        return { ok: true, message: "The unchanged pending edit is confirmed in cloud history." };
      }
      const message =
        "The pending edit is not in cloud history. You can retry its unchanged payload or explicitly discard it.";
      this.publish({ warning: message });
      return { ok: false, message };
    } catch (error) {
      const message = this.failure(error);
      this.publish({ warning: message });
      return { ok: false, message };
    } finally {
      this.publish({ busy: false });
    }
  }

  readonly reconcilePending = () => this.recoverAction("reconcile");
  readonly retryPending = () => this.recoverAction("retry");
  readonly discardPending = () => this.recoverAction("discard");
}
