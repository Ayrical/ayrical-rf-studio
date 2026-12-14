# A local workspace for RF planning

**Recommendation for [#1](https://github.com/Ayrical/ayrical-rf-studio/issues/1).** Rebuild the way people open, compare and share plans. Keep the RF engines, importers, transaction history and scenario model. Ship the CLI as the default installation, with a browser map in the same download. Keep Docker as the team option.

The first implementation includes the [shared local workspace](user-guide.md#shared-local-workspace)
and [SPLAT! point-to-point adapter](splat.md). Platform downloads, integrated agent
proposal review and coverage overlays remain proposals.

## Starting point before the rebuild

| Surface | Good fit | Where the workflow breaks |
| --- | --- | --- |
| CLI and local MCP | Repeatable calculations, scripts, offline files, agent tools with machine-readable schemas | A first-time user needs Node, pnpm, Rust and C++ to build from source. [Opening a file](../apps/cli/src/runner.ts) hands it off to the OS. `project open` returns metadata. Neither opens a live map of the CLI session. |
| Local browser | Inspect terrain and profiles, place sites on a map, try a design without an account | The [local session](../apps/web/src/local/localProjectSession.ts) edits a browser copy. The [save guard](../apps/web/src/local/projectFile.ts) catches an external CLI edit but can require Save As. Two copies then need reconciliation. |
| Hosted web and MCP | Shared projects, permissions and history | The [hosted MCP server](../apps/server/src/hosted-mcp.ts) disables terrain and attachment operations. A hosted-only workflow would lose important local capabilities. |

The [native and WebAssembly engines](ntia-itm-integration.md) share the NTIA implementation, typed inputs and reference vectors. The [project ledger](history-api-contract.md) and [scenario comparison](revisions-and-scenarios.md) already provide the basis for reviewing agent work. Replacing this code would require revalidating numerical results, formats and reversals.

The largest RF gap is interpretation. The [coverage screen](../packages/rf-core/src/batch.ts) ranks candidate-to-subscriber pairs with free-space loss, ignoring terrain and antenna heights. It cannot show the shadow behind a ridge. The [browser ITM input builder](../apps/web/src/studio/domain/terrainWorkflow.ts) fixes climate, ground constants, refractivity and variability. A planner needs to see and change those assumptions before comparing sites.

## Proposed experience

1. **Install once.** Provide checksummed platform builds containing the CLI, native helpers and compiled UI. Verify on a machine without a compiler. Keep commands usable headlessly with stable JSON.
2. **Open one plan.** A proposed `rf-studio serve ridge.rfstudio` starts a loopback-only workspace. The browser, CLI and MCP use one project writer. Bind access to this file, require a session grant and validate the browser origin. Coordinate concurrent commands by revision. Show stale edits and preserve drafts. Test simultaneous editing, restart and recovery with a single history.
3. **Review a suggestion on the map.** Select two sites, inspect a profile below the map and ask an agent to find the lowest antenna height meeting a chosen clearance target. Start agents read-only. Give an authorized writer a separate scenario. Show changed sites, before/after clearance and margin, assumptions and warnings together. Accept or reject the proposal and verify undo restores the baseline.
4. **Share the calculation contract.** Expose the same model settings, elevation checksum, units and warnings in CLI JSON, MCP responses, the profile tray and exported reports. Reproduce results across surfaces with a common fixture. Label rapid screening, terrain-based predictions and measured data separately.

## Optional SPLAT! integration

Start with an adapter for an independently installed [SPLAT! executable](https://manpages.debian.org/unstable/splat/splat.1.en.html). Its command-line interface supports path studies and coverage maps. Keep NTIA ITM available without that dependency. Review distribution terms before including a binary in a release.

- Run the local adapter in an isolated job directory with bounded runtime and output, cancellation and progress. Use typed arguments. Detect the installed version and available models. Show the selected model explicitly, including the distinction between ITWOM and Longley–Rice.
- Convert project sites to QTH inputs with tested longitude conventions and height units. Require matching SDF elevation tiles. Preserve the terrain source, resolution, model version, antenna pattern, frequency, assumptions and raw report. Mark missing data as unknown.
- Render a georeferenced coverage layer with a legend and a point inspector. Toggle scenarios and show where predictions differ. An agent should be able to propose a run and explain the difference between two pixels using the same stored inputs as the map.
- Qualify one clear path, one ridge obstruction and one missing-tile case against the same standalone SPLAT! version. Compare positions, loss values and warnings. Different propagation models can legitimately disagree.

**First release criterion.** An engineer installs one download, opens a plan, asks an agent to test a mast-height change, checks the result on the profile and accepts or rejects it without copying a file. Verify this loop before expanding the list of engines. These are proposed changes. For commands available today, use the [agent guide](agent-guide.md).
