# Project import application

`@ayrical-rf/import-project` is the shared boundary between normalized external data and Ayrical RF Studio project commands. The web client, CLI, and MCP use the same functions so a reviewed import has identical validation, parent resolution, provenance, stable identifiers, and transaction contents on every surface.

Supported applications:

- sites with explicit coordinates;
- devices assigned to an existing site and an explicit role;
- IP addresses assigned to an existing device and named interface, with an explicit policy for creating missing interfaces;
- deterministic IP-prefix creation from IPv4 or IPv6 address/prefix pairs;
- RF links from a vendor migration (KML/KMZ or `.lpp`), with an explicit link kind, endpoints
  resolved to sites that already exist in the project, and every engineering input the source
  could not supply persisted as an explicitly unresolved reference.

## Imported RF links

An imported link asserts its geometry, its identity, and the engineering values its source
genuinely states — nothing more. Anything else is recorded in the link's `unresolvedInputs`,
which keeps three states distinguishable:

- **resolved** — the field holds a value from the source, or from an explicit caller mapping;
- **unresolved** — the field is absent and named in `unresolvedInputs` with a reason and, when the
  source supplied a token that could not be resolved, that token verbatim;
- **inapplicable** — the field is absent and unnamed, because the source never referenced it.

`rfLinkSchema` enforces this: a required RF value is either present or named, never quietly
missing. Equipment binds only through the application's `equipmentIds` map from a verbatim vendor
token to an existing project equipment record; nothing is matched by name or by catalog similarity.
`importLinkResolutions` reports, before any commit, exactly what an apply will and will not
resolve — derived from the same builder the apply uses, so the preview cannot drift from what
lands.

This package returns commands; callers commit them as one audited transaction. Every
`importCommands` and `importApplicationIssues` call supplies an explicit collision policy:

- `{ mode: "create-only" }` is the customer-safe default used by the web client and MCP. Any existing ID
  raises `ImportCollisionError`, whose `collisions` list contains entity types, IDs, and checksums.
- `{ mode: "update", expectedPriorChecksums, mergeReason }` permits reviewed replacement only when
  every `"<entityType>:<entityId>"` checksum equals current project state. The merge reason is copied
  into imported provenance.

This makes repeated and conflicting imports fail closed in the package rather than relying on a UI
preview guard.
