# History and scenario consumer contract

This is the stable transport-free contract for CLI, MCP, web client, and collaboration adapters. The
source of truth is the exported `@ayrical-rf/project-core` types; adapters may translate field names to
their established wire convention, but must not change the semantics below.

## Revision coordinates

- `currentSnapshot(ledger).revision` is the ledger head and equals the transaction count.
- `NamedRevision.projectRevision` is the state revision immediately **before** its marker
  transaction. Creating a marker at head `N` produces a transaction committed at `N + 1` whose
  `NamedRevision.projectRevision` remains `N`.
- A named-revision ID is deterministic content identity. A transaction ID is the idempotency key for
  the marker write. They are not interchangeable.
- `listNamedRevisions` returns marker creation order, oldest first. Resolve durable references by ID
  with `resolveNamedRevision`; names are display labels, even though normalized names are unique.

## Public functions

```ts
createNamedRevision(
  ledger: ProjectLedger,
  input: { name: string; description?: string; scenarioId?: string },
  metadata: CommitMetadata,
): ProjectLedger

compareProjectRevisions(
  ledger: ProjectLedger,
  leftRevision: number,
  rightRevision: number,
  options?: {
    scenarioId?: string;
    maxChanges?: number;
    maxPathsPerChange?: number;
    maxSerializedBytes?: number;
  },
): RevisionDiff

compareNamedRevisions(
  ledger: ProjectLedger,
  leftRevisionId: string,
  rightRevisionId: string,
  options?: { maxChanges?: number; maxPathsPerChange?: number; maxSerializedBytes?: number },
): RevisionDiff

planRestoreScenarioFromRevision(
  ledger: ProjectLedger,
  input: { revisionId: string; sourceScenarioId?: string; target: ScenarioCreateInput },
  provenance: Provenance,
): RestoreScenarioFromRevisionPlan
```

`compareProjectRevisions` defaults to 10,000 returned record changes, 100 changed paths per record,
and a 10 MiB serialized result ceiling. The count/path limits must be from 1 through 100,000;
`maxSerializedBytes` must be from 1 KiB through 50 MiB. `counts` describes all detected record
changes even when `changes` is shortened and `truncated` is true. Byte truncation is deterministic
and removes whole changes only. Each change contains identity, kind, fingerprints, and bounded RFC
6901 JSON-pointer paths—not full record payloads.

`compareNamedRevisions` scopes automatically only when both markers name the same scenario. If one
marker is project-wide or the scenario IDs differ, it deliberately performs a project-wide diff.
Callers that require an explicit scenario scope must resolve the markers and call
`compareProjectRevisions` with `scenarioId`.

Restore is a plan, not a write. The caller must display or otherwise account for
`omittedEvidence`, then persist `plan.commands` through `commitTransaction` with a fresh transaction
ID and current expected revision. Restore never changes head implicitly and never resets later work.

## Conflict and scope rules

Consumers must branch on `HistoryConflictError.kind`, not message text:

| Kind | Consumer meaning |
| --- | --- |
| `idempotency` | A transaction ID was reused with different immutable input. Do not retry with that ID. |
| `revision` | Head changed. Reload, review, and retry with a new expected revision if still intended. |
| `dependency` | A name, scenario, checksum, or current-value precondition failed. User/domain action is required. |
| `lock` | Persistence contention. A bounded retry is allowed. |

An exact `createNamedRevision` retry returns an unchanged ledger. Marker transactions cannot be
reverted, renamed, or deleted. A scenario-bound marker is visible in that scenario's redacted audit
view and hidden from other scenario scopes; a project-wide marker is hidden from all scenario-scoped
views. Either remains a project-level immutable write for authorization and reversal decisions.

## Adapter guidance

- Import every file through `importProjectJson` before calling these APIs and export through
  `exportProjectJson`. Do not switch on raw format versions in CLI or MCP adapters. Import accepts
  versions 1–6 and canonical export emits version 6.
- Keep the CLI's existing exact-transaction event view distinct from revision diff. The revision
  form should map `RevisionDiff` fields mechanically to its schema-v1 snake_case envelope; it must
  preserve both truncation flags and must not fetch full records to decorate the response.
- MCP marker authoring is unavailable. A future marker-write result must not advertise the
  generic `revert_transaction` reversal returned for reversible writes. MCP list/compare tools must
  retain the core limits and scenario visibility rules.
- Persistence adapters save the returned complete ledger with their existing revision-plus-content
  compare-and-swap contract. They must not persist a separate mutable marker index.
