import {
  currentSnapshot,
  exportProjectJson,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import type {
  ProjectSession,
  ProjectSessionActionResult,
  ProjectSessionSnapshot,
} from "../studio/domain/projectSession";
import { isLedgerPrefix, ledgerHead } from "./projectHead";
import type { WorkingCopyStore } from "./workingCopyStore";

/** The actor recorded on transactions made in the browser without an account. */
export const LOCAL_ACTOR_ID = "user:local";

const NOTHING_PENDING: ProjectSessionActionResult = {
  ok: true,
  message: "Every change is already stored in this browser.",
};

/**
 * A planner session on a browser working copy (#542).
 *
 * Each commit must append exactly one transaction to the current head. The candidate is exported
 * and re-imported through project-core (schema, checksums, transaction chain) before it is
 * written, and the written working copy must still be at the head this session last stored, so
 * another tab's edit is refused rather than overwritten. The new ledger is published only after
 * IndexedDB reports the write committed; a failed write leaves the ledger unchanged and rejects.
 */
export class LocalProjectSession implements ProjectSession {
  private snapshot: ProjectSessionSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: WorkingCopyStore,
    readonly workingCopyId: string,
    initialLedger: ProjectLedger,
  ) {
    this.snapshot = {
      ledger: importProjectJson(exportProjectJson(initialLedger)),
      pending: false,
      busy: false,
      warning: undefined,
      pendingDraftSerialized: undefined,
    };
  }

  readonly getSnapshot = () => this.snapshot;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(update: Partial<ProjectSessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...update, pending: false };
    for (const listener of this.listeners) listener();
  }

  async commit(candidate: ProjectLedger): Promise<void> {
    if (this.snapshot.busy) throw new Error("Wait for the previous change to be stored");
    const previous = this.snapshot.ledger;
    const ledgerJson = exportProjectJson(candidate);
    const validated = importProjectJson(ledgerJson);
    const transaction = validated.transactions.at(-1);
    if (
      !transaction ||
      validated.transactions.length !== previous.transactions.length + 1 ||
      !isLedgerPrefix(previous, validated) ||
      transaction.baseRevision !== currentSnapshot(previous).revision
    )
      throw new Error("An edit must append exactly one transaction to the current revision");
    if (transaction.actorId !== LOCAL_ACTOR_ID || transaction.actorType !== "human")
      throw new Error(`New browser transactions must be attributed to ${LOCAL_ACTOR_ID}`);
    this.publish({ busy: true, warning: undefined });
    try {
      await this.store.commit(this.workingCopyId, ledgerHead(previous), validated, ledgerJson);
      this.publish({ ledger: validated, busy: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The change could not be stored";
      this.publish({ busy: false, warning: `${message} The change was not applied.` });
      throw new Error(message, { cause: error });
    }
  }

  reportError(error: unknown): string {
    const message = error instanceof Error ? error.message : "The edit could not be completed";
    this.publish({ warning: message });
    return message;
  }

  /** Shows (or clears, with `undefined`) a message about this document outside an edit. */
  setWarning(warning: string | undefined): void {
    if (warning !== this.snapshot.warning) this.publish({ warning });
  }

  readonly reconcilePending = async () => NOTHING_PENDING;
  readonly retryPending = async () => NOTHING_PENDING;
  readonly discardPending = async () => NOTHING_PENDING;
}
