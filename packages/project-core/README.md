# `@ayrical-rf/project-core`

Strict, runtime-validated, local-first project model for Ayrical RF Studio. This package has no I/O,
database, or browser dependency, so the same command and history semantics can be used by the web
client, the hosted Worker, the CLI, and MCP tools.

## Public API

- `createEmptyProject`, `createProjectLedger`, `currentState`, `stateAtRevision`
- `commitTransaction`: atomically converts commands into immutable events and a verified head snapshot
- `revertTransaction`: appends a conflict-checked compensating transaction; history is never erased
- `createNamedRevision`, `listNamedRevisions`, `compareProjectRevisions`: immutable audited markers
  and bounded structural comparison without duplicating entity payloads
- `planRestoreScenarioFromRevision`: materializes historical scenario state under a new current ID
- `analyzeTransactionScenarioImpact`, `scopeTransactionToScenario`: typed scenario ownership,
  redacted audit projection, and scoped-mutation decisions from one canonical model
- `exportProjectJson`, `importProjectJson`: deterministic, bounded, validated portable JSON
- `schemas`: versioned runtime parsers for every domain entity, project state, and ledger
- `rfDependencyFingerprint`, `sha256Checksum`: canonical RF dependency and input integrity helpers
- `importSitesFromCsv`, `importSitesFromGeoJson`: untrusted-data boundaries that return validated sites

```ts
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  exportProjectJson,
} from "@ayrical-rf/project-core";

const state = createEmptyProject({
  projectId: "project:midwest-ring",
  name: "Midwest Ring",
  scenarioId: "scenario:baseline",
  actorId: "user:42",
  createdAt: "2026-07-14T15:00:00.000Z",
});
const ledger = createProjectLedger(state);
const changed = commitTransaction(
  ledger,
  [{ type: "put-entity", entityType: "site", entity: site }],
  {
    transactionId: "tx:01",
    actorId: "user:42",
    actorType: "human",
    occurredAt: "2026-07-14T15:01:00.000Z",
    expectedRevision: 0,
  },
);
const portableFile = exportProjectJson(changed);
```

Transaction IDs are idempotency keys. Repeating an identical transaction returns an unchanged copy
of the ledger; reusing its ID with different commands or metadata raises `HistoryConflictError`.
`expectedRevision` provides optimistic concurrency control for human and agent writers.

RF design/calculation record version 2 binds every model run to a SHA-256 fingerprint of the live
link engineering fields and both endpoint coordinates. `commitTransaction` automatically marks
ready designs incomplete and marks output-bearing calculations stale when topology or design
commands invalidate that fingerprint.
Blocked and failed attempts carry no usable output and may remain as honest attempt evidence.
Validation independently rejects a complete/partial live mismatch, a tampered canonical input
checksum, or an embedded reference payload whose SHA-256 does not match.

Revert conflicts use canonical value equality. In particular, an ABA sequence (`A -> B -> C -> B`)
may revert the original `A -> B` transaction because the current value is again exactly `B`. Revert
does not track entity-version identity, so callers that need stronger causal protection must enforce
it in the collaboration layer.

## Scenario semantics

Scenarios are materialized graphs, not overlays. `baseScenarioId` records immutable lineage only;
it never causes sites, topology, or RF records to be inherited. Project validation rejects missing
or cyclic lineage, and scenario projection retains base metadata only to keep that lineage resolved.

`planCloneScenario` rewrites the complete site, device, interface, IP, and RF-link graph into one
deterministic command plan. Exact RF designs and calculations remain in the source scenario because
their stored IDs and checksums cannot be rebound honestly; the plan reports every omitted evidence
record so callers can require recalculation. Scenario removal is modeled as an audited, reversible
archive transition rather than hard deletion.

## Named revision semantics

`createNamedRevision` appends one `revision.named` transaction. The transaction advances the normal
project revision while leaving project state unchanged, so all persistence, recovery, CAS, and
replication paths observe it. A marker binds the exact pre-marker state/history checksums, optional
scenario projection, deterministic content ID, provenance, and previous marker. Names are unique
after Unicode normalization. Marker transactions are immutable, are excluded from client Undo
selection, and cannot be passed to generic revert.

`compareProjectRevisions` reports record fingerprints and bounded changed paths. It does not return
full before/after payloads. `planRestoreScenarioFromRevision` copies historical scenario topology to
a new scenario at current head; it does not reset current project state.

CLI, MCP, web client, and collaboration adapters must follow the exact revision-coordinate, truncation,
scope, conflict, and restore rules in [`docs/history-api-contract.md`](../../docs/history-api-contract.md).

## Current boundaries

- The FNV-1a checksum detects accidental corruption; it is not a cryptographic signature.
- Revert refuses to overwrite a currently different value; the value-equality ABA behavior described
  above is intentional. Scenario-level merge and CRDT collaboration belong in the sync layer.
- Full state is retained at genesis, every 100 revisions, and the current head. Integrity validation
  replays every immutable transaction, verifies the checksum chain, and checks each retained
  checkpoint. Normal commits validate and extend only the trusted head; imported packages receive
  the full replay. Portable versions one through five are strictly migrated and compacted on import.
- `catalog-core` is the sole equipment-data schema authority. Projects store an exact revision pin,
  an optional validated offline snapshot of that exact catalog record, a non-authoritative display
  fallback, and separately provenance-tracked project overrides. Missing catalog revisions are never
  silently upgraded.
- This package models engineering inputs and topology. RF propagation, terrain, licensing, BOM, and
  capacity computations are separate deterministic services that should reference project entity IDs.
- Project-state schema version 3 and portable format version 6 are current. Legacy embedded
  equipment definitions are migrated to pinned catalog snapshots plus explicit legacy overrides;
  no migrated value is promoted to a verified vendor fact.
