# PTP assessment and handoff

`report assessment` / `generate_ptp_assessment` is a read-only review of stored project evidence.
It collects the latest attempt per model, current scalar/FSPL/native ITM and annual BER propagation-outage metrics, explicit gaps,
assigned inventory and existing sourced procurement BOM, and prioritized review steps. It runs no
RF calculations and performs no project mutation. Its Markdown renderer uses the same structured
JSON, so agents and human reviewers see the same values and missing evidence.

```sh
rf-studio report assessment --project plan.rfstudio --scenario baseline \
  --generated-at 2026-09-04T00:00:00Z \
  --input-json '{"include_markdown":true}' --output review.md
```

Add `link_id` to the JSON input for one exact in-scope link. Its BOM counts only explicitly bound
endpoint devices and antennas; unrelated equipment at the same sites is excluded. Scenario-wide
BOMs retain the whole selected scenario's inventory, including non-PTP equipment. The engineering
assessment covers `ptp`, `unlicensed`, and `licensed-microwave` link kinds, and reports the excluded
PMP/mesh count. Named scenarios appear in the report and Markdown header; an exact-link report
names only that link’s scenario. Each link references its report-local or internal scenario ID.
It is not a sector or multi-link network simulation.

Customer output follows existing report redaction defaults: local report identifiers replace
private entity IDs; actor contacts, project descriptions/comments, management addresses, raw
reference payloads/URIs, and private source metadata are not copied. `security_profile: "internal"`
retains exact calculation/design IDs and available source/provenance identities for engineering
review. Neither form adds prices or silently substitutes catalog revisions. Catalog pins and
resolved/unresolved source status accompany the existing BOM resolver's lifecycle warnings.

Latest-attempt ordering and scalar consistency are shared with the web client through project-core.
Ledger order takes precedence over client timestamps; detached legacy records without ledger
positions use the same documented deterministic timestamp/revision/ID fallback. Effective
staleness is rechecked against live dependencies. Failed/blocked/stale results and superseded or
contradictory designs do not expose numeric metrics. Explicit path frequency/channel and recorded
distance declarations are compared for contradictions; the report does not recompute geographic distance. Partial scalar evidence can expose
finite received power while leaving fade margin absent. Explicit design loss totals must agree
with the scalar budget when fully supplied; partial loss specifications are lower bounds, not
assumed zeroes. Negative recorded fade margin is a priority to resolve. Internal reports retain
model warnings; customer reports indicate the warning count and require internal review without
copying freeform warning text. ITM variability percentages remain explicit assumptions, not achieved
availability claims.

The assessment does not verify the physical basis of a caller-supplied scalar path loss or turn
basic transmission loss into availability/capacity. Source/terrain/obstruction quality, structural
and wind loading, permits, spectrum coordination, installed configuration, and field acceptance
remain explicit review requirements. A complete report is not an RF engineering qualification.

Built transport regression: `node scripts/ptp-assessment-smoke.mjs apps/cli/dist/cli.js apps/mcp-server/dist/cli.js`
creates an isolated project, persists a scalar budget, verifies JSON/Markdown/CLI/MCP parity, and
checks unchanged project bytes before and after assessment plus stale withholding after a link edit.

## Human review in Studio

Open **Export → PTP design review** for the active scenario. The preview names the scenario and
revision, puts missing or unusable evidence first, and lets the reviewer expand each link's
recorded results. **Full handoff text, sources, and equipment** is a read-only, keyboard-accessible
preview of the exact Markdown saved by **Save design review**. Customer output is the default;
internal output is an explicit selection. Preparing or saving this report does not change the
project or approve the scenario.

## Recorded annual BER propagation evidence

A current complete `itu-r-p530-19-single-hop-propagation-outage` record now presents
its **annual BER propagation outage estimate in percent**. This is a supported
part of the engineering evidence, while overall service availability remains
unestablished (`serviceAvailability` remains null in the calculation and is not
added as a report metric). It is not a conversion to uptime or an assurance target.

When the calculation contains only a probability interval, the report shows
separate lower and upper percentage bounds and says that no point estimate is
available. It never invents a midpoint, rounds a rare result to zero in Markdown,
or changes a worst-month percentage into an annual percentage on its own. The
recorded reference BER, P.841 annual time basis, static-loss-budget assertion,
modem-signature method, below-melting-layer assertion and explicit
polarization/diversity configuration accompany the result. Input source checksums
remain visible; names, revisions and URIs of private input sources remain internal.

The projection accepts only model ID `itu-r-p530-19-single-hop-propagation-outage`,
version `P.530-19:2025-09/sections-2.3,2.4,4,5,6.2.4,6.2.5.1,7+P.841-5:2016-09`,
and implementation `@ayrical-rf/rf-core@0.1.0`. Unknown future revisions or other
implementations are withheld until their output semantics are reviewed; sharing
an ID does not authorize the report to label them with current ITU semantics.
The projection requires agreement between the recorded input checksum and output
input snapshot, a valid probability/bounds shape, matching BER and annual-conversion
basis, and no conflict with explicit design/live-link frequency, distance or
polarization. Stale, failed, blocked, partial or contradictory propagation records
withhold numeric values instead of falling back to an older success. A report reads
this evidence; it does not rerun the scientific model or establish the truth of
caller-supplied prerequisite assertions. See [propagation scope and validation](propagation-outage.md).

`node scripts/smoke-propagation-outage.mjs` checks the built CLI/MCP assessment
projection and Markdown as well as durable propagation calculation and undo.
