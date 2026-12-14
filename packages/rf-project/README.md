# `@ayrical-rf/rf-project`

UI-agnostic workflows that turn RF engineering inputs and model invocations into durable,
audited project records. The web client and MCP tools should call this package instead of duplicating
record lifecycle, checksum, provenance, or staleness rules.

`calculateStoredLinkFspl` atomically creates or reuses an RF design and
persists an ideal free-space-path-loss attempt. Existing design snapshots are authoritative: a
calculation never silently substitutes newer mutable link values. `updateRfDesignRecord` advances
the design revision and marks prior output-bearing calculations stale in the same transaction.
`reconcileRfRecordsForTopologyCommands` augments topology edits so changed engineering inputs stale
affected outputs and destructive link/dependency changes safely cascade invalid records. It remains
compatible, but project-core now enforces dependency invalidation at every commit boundary.

The model-neutral workflow accepts FSPL, ITM, gaseous, rain, multipath, diffraction, clutter, or
future model identities:

- `buildRfCalculationRecord(state, input, options)` returns a schema-validated record for inclusion
  in a larger ordinary project transaction.
- `recordRfModelCalculation(ledger, input, options)` commits one audited and reversible attempt.
- `RfModelCalculationInput` carries the exact input snapshot, model identity/version/implementation,
  optional embedded or checksummed references, and a discriminated `blocked`, `complete`, `partial`,
  or `failed` attempt. Variability and ground parameters belong in the exact `inputs` snapshot.

Both paths verify that the design fingerprint still matches live topology and compute the canonical
SHA-256 input checksum internally. The FSPL workflow uses this same record builder.
