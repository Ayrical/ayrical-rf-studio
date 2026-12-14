import type { ProjectLedger } from "@ayrical-rf/project-core";

/** What the planner renders from the ledger it is editing. */
export interface ProjectSessionSnapshot {
  readonly ledger: ProjectLedger;
  /** An edit was sent but is not confirmed; no further edit is accepted until it is resolved. */
  readonly pending: boolean;
  readonly busy: boolean;
  readonly warning: string | undefined;
  readonly pendingDraftSerialized: string | undefined;
}

export interface ProjectSessionActionResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * Persistence behind every planner edit (#542).
 *
 * Two implementations: `CloudProjectSession` commits to a server ledger and confirms each edit
 * against verified server history; `LocalProjectSession` commits to a working copy in browser
 * storage. Both accept exactly one appended transaction per commit, validate the candidate with
 * project-core before accepting it, and publish the new ledger only after it is stored. A commit
 * that fails leaves the published ledger unchanged and rejects, so editors keep their drafts.
 */
export interface ProjectSession {
  readonly getSnapshot: () => ProjectSessionSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  commit(candidate: ProjectLedger): Promise<void>;
  /** Records a failure from planning an edit (before commit) and returns its message. */
  reportError(error: unknown): string;
  /** Pending-edit recovery. A session that never leaves an edit pending answers without work. */
  readonly reconcilePending: () => Promise<ProjectSessionActionResult>;
  readonly retryPending: () => Promise<ProjectSessionActionResult>;
  readonly discardPending: () => Promise<ProjectSessionActionResult>;
}
