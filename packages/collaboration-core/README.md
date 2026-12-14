# `@ayrical-rf/collaboration-core`

Pure offline-first reconciliation for Ayrical RF Studio project ledgers. It has no browser, filesystem,
credential, Supabase, or network dependency.

The engine verifies pulled transaction replay and resulting-state checksums, applies cloud history in strict
revision order, rebases disjoint local commands, and emits explicit conflicts for same-object edits or
dependency failures. It never performs last-write-wins merging. `synchronizeProject` pages the immutable
history, reconciles it, durably prepares each push, sends it in revision order, and clears it only after an
exact server acknowledgement. A prepared transaction found on the next pull is treated as the acknowledgement
for a response lost after commit, so retries do not duplicate edits.

`CollaborationTransport` is the narrow transport boundary; `@ayrical-rf/collaboration-http` implements it
against the hosted Studio API.
`JsonDurableOutboxStore` is the checked, bounded reference format. Its `AtomicOutboxBackend` must provide a
process-safe compare-and-swap implemented with a lock and atomic replacement (temporary file, fsync, rename)
inside an encrypted local store. Generation checks prevent a sync pass from overwriting an edit
enqueued concurrently. Corrupt or tampered outboxes fail closed. Realtime notifications are hints only;
pull-by-revision remains authoritative.

Outbox format version 3 stores a predecessor-linked conflict-resolution hash chain, migrates version-one/two
files, and rolls checked immutable segments into archive keys. A write-ahead intent binds each resolution
to its project revision, outbox generation, and pending checksum; startup recovery completes interrupted
ledger/journal transitions deterministically. `planConflictResolution` supports three explicit choices:

- `choose-remote` keeps the verified cloud state, removes the pending item only when an audit record is
  atomically appended, and can be reversed by restoring the retained pending payload.
- `reapply-local` commits the retained commands as a new project transaction. It is not a hidden overwrite;
  the transaction is named in the resolution record and reversal uses the normal compensating-history API.
- `preserve-both-as-scenario` creates a draft scenario and cloned local alternatives in one audited project
  transaction. This is currently safe only for site and IP-prefix upserts from one source scenario. Devices,
  interfaces, addresses, RF links, deletes, catalog records, scenarios, and project metadata require a
  graph-aware clone and fail explicitly instead of producing a partial topology.

State-changing reversal is conditional: if affected values changed again, the API returns a typed conflict
with retained inverse commands for a compensating proposal.
Successful resolution reversal appends a separate journal record; prior audit entries are never edited or deleted.
Hosted choose-remote paths also push the resolution through the shared immutable audit transport.

`recoverProjectLedger` bootstraps from the immutable revision-zero checkpoint, replays the complete paginated
transaction stream, and compares the result with the independently stored current head. Revision-100
checkpoints remain available through `loadCheckpoint` for diagnostics and future compact-ledger support;
the current portable ledger retains the full audit stream, so it cannot safely start at a sparse checkpoint.

The web client and CLI currently use `recoverProjectLedger` and the transport types; neither uses
`synchronizeProject` or the durable outbox. A client that adopts the outbox needs a platform
`AtomicOutboxBackend` that passes filesystem crash/recovery tests. Credential storage is deliberately
outside this package.
