# Review and apply an alternative

Scenarios are independent plans. In Studio, open **Scenarios**, choose **Try an
alternative** on the current plan, and edit the new copy. The original stays
unchanged. Each alternative's **Review changes** button selects its original as
the destination and opens **Compare changes**.

Choose **Review changes to apply** to see added, changed, and removed records.
Expand a record to review named fields and their before/after values. Move the
alternative from draft to review, then approve it when satisfied. Approval means
ready for review and application; it is not RF engineering certification.
Refresh the review after approval, check the confirmation, then choose **Apply
to [destination]**. A project edit or selection change disables the old preview.
The transaction appears in History and can be undone through the normal audited
reversal workflow. The alternative remains available.

## Agent and CLI contracts

Agents can prepare and explain a review. Applying it requires explicit human
review and authorization to update the destination. Branch-scoped and
scenario-scoped connections cannot apply a merge. An unscoped writer must supply
the exact preview token, current revision, `confirm_reviewed: true`, and the
ordinary write envelope. The CLI additionally requires `--yes` noninteractively.

Discover the complete contracts rather than constructing guessed flags:

```sh
rf-studio scenario merge preview --help --json
rf-studio scenario merge apply --help --json
```

The preview input is `source_scenario_id` (alternative) and `target_scenario_id`
(original). Its result includes `preview` with field changes, blocking conflicts,
`ready`, and `token`, plus the project `revision`. After human review, pass those
scenario IDs with `preview_token`, `confirm_reviewed: true`, and the standard
write envelope to apply. MCP equivalents are `preview_scenario_merge` and
`merge_scenario`. Apply returns the standard transaction, idempotency, and
reversal contract. A retry of an already committed request returns the original
transaction; it does not apply the merge twice.

## Supported scope and conservative conflict policy

The merge command supports whole-alternative topology changes: sites,
devices, interfaces, IP prefixes, IP addresses, and wireless links. Ordinary
additions receive deterministic destination IDs and their foreign keys are
rewritten together. Removals are checked against the final project graph. A
change to any field of the same destination record since the fork blocks that
record's merge, even if the alternative changed a different field. No records
are silently skipped: any conflict blocks the entire transaction. Unchanged
alternative records leave independently edited destination records intact.

There is no overwrite-conflict button or field-by-field cherry-picking. Resolve
a conflict by creating a fresh alternative from the updated destination and
making the intended changes there. After a successful merge, create a fresh
alternative for subsequent work; repeated incremental merges from the same old
fork are not supported. The UI does not designate or protect a project-wide
main scenario; the target is explicitly selected and must be the original.

## Fork evidence, equipment, and RF evidence

The existing optional `forkManifest` is now persisted on ordinary clones too;
this does not change the portable schema or format version. For a merge, retained
ledger history must prove the transaction that created the current incarnation of
the alternative. If Undo removed an earlier clone and its ID was reused, that
earlier creation is not a fork point for the new clone. The
entire newly cloned topology, including reverse identity and foreign keys, must
match the original at that transaction's base revision. Legacy ordinary clones
without a manifest can pass that same check. History-free exports, unrelated
scenarios, re-parented scenarios, and historical restores without this exact
fork proof are refused. The preview token binds the complete current state and
revision; apply recomputes and validates the proposal before committing.

Equipment records are project-shared. A topology change may rebind a device or
antenna to an existing project equipment binding (including a scenario copy),
but merge does not mutate, copy, or deduplicate equipment records. The complete
preview state includes those bindings, so an intervening equipment edit also
invalidates the token. This is not equipment three-way merge support.

RF designs and calculations remain in their original scenario. Merge never
copies calculated results onto rewritten link identities. The ordinary
transaction engine invalidates destination RF evidence when engineering inputs
change; those invalidations are part of the same reversible transaction. A
wireless link with recorded destination RF evidence cannot be removed by this
merge: retire the link instead so evidence remains inspectable. Recalculate
affected destination links after applying an alternative. A preview reports
this evidence policy even when it finds no conflicts.
