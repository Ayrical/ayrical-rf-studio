# Revisions and scenarios

Use a **named revision** when the current plan has reached a point you may want to compare or recover
later—for example, “Survey accepted” or “Customer review 1.” Open **History & audit**, enter a unique
name, and choose **Name current**. Ayrical RF Studio records the marker in the same audited project history as
every other change.

Keep editing normally after the marker. History shows how many records changed since each named
revision. The marker is immutable: it cannot be renamed, deleted, or undone, and Undo skips over it
to the preceding reversible edit.

Choose a named revision in **History & audit** to see the individual records created, updated, and
deleted since it, with the fields that changed. A very large comparison lists a bounded number of
records and says so; the counts always cover every change. If the marked scenario has since been
deleted, Ayrical RF Studio says that instead of listing changes—the marker can still restore it.

Use a **scenario** for an alternative design. A cloned scenario receives its own materialized
topology, so changing its sites, devices, or links does not edit the source topology. Exact RF design
and calculation evidence stays in the source when IDs change; recalculate the alternative rather
than presenting copied evidence as current.

**Restore as new scenario…** on a selected named revision recovers that scenario's historical state
as a new scenario at the current project head. It never resets the whole project or discards later
work: the restored scenario is created as a new draft alongside everything else, and Undo reverses
it like any other change. Before it commits, the confirmation lists the RF design and calculation
evidence that stays in the source scenario, because every restored record gets a new ID—recalculate
RF in the restored scenario before relying on it. Restoring an archived scenario produces an
editable draft and leaves the archived scenario untouched.

Equipment records are shared across scenarios. Once two scenarios use the same record, it becomes a
fixed dependency: editing it is refused unless you say which scenario the edit belongs to, and the
edit is then applied to a new copy owned by that scenario. The other scenario keeps exactly the
values it was planned with.

Comparing two scenarios reports each site, device, and link as matched, added, removed, or
ambiguous. "Ambiguous" means Ayrical RF Studio could not tell which record corresponds to which — most often
two records sharing one name — and it lists every candidate instead of guessing.

## Choosing the right action

- **Undo**: step backward through recent local reversible edits.
- **Redo**: reverse the most recent Undo.
- **Revert this change**: compensate one selected transaction when its affected values still match.
- **Name current**: create an immutable comparison/recovery point.
- **Clone scenario**: start a safe alternative from current scenario topology.
- **Restore as new scenario…**: create a new draft scenario from a named revision's historical
  state, without changing anything that already exists.

Named revision IDs and checksums detect accidental corruption; they are not digital signatures.
Keep normal backups of important `.rfstudio` files.

Developers integrating another surface should use the stable
[history and scenario consumer contract](history-api-contract.md). In particular, the marker's
`projectRevision` identifies the protected pre-marker state; the marker transaction itself advances
the ledger head by one.
