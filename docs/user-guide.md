# Ayrical RF Studio user guide

## Choose where to save projects

Use **Open Studio** on a static host to store projects in your browser without an account.
When your team runs a [self-hosted server](self-hosting.md), sign in to save changes
to your organization's project history.

The [CLI](../apps/cli/README.md) and local MCP server can open the same portable project files.

## Shared local workspace

[Build the CLI and web planner together](../README.md#open-a-shared-local-workspace), then
run `rf-studio serve /path/to/plan.rfstudio` on an existing file. Use the URL it opens
on this computer. The URL grants read and write access while this process runs. Keep it
out of logs and prompts. Use Ctrl-C to end the session. For a new session, open the new URL.

- **CLI connected** means the planner is using the same file as the CLI and local MCP.
  Each browser edit adds one transaction as `user:local`. Download saves a separate copy.
- Between edits the browser checks for new revisions every two seconds. Close the active
  editor or study to refresh. A save based on stale data is refused. Copy any draft text,
  close the editor, inspect the updated plan and reapply the change. Restart the workspace
  if the file was replaced with a different project.
- **Undo** applies across the project. Check **History** before undoing a change because
  the most recent transaction may come from a CLI user or an agent.
- To inspect the project with an agent, use its absolute file path and a separate MCP
  connection. The workspace URL is for your browser only.
- For [SPLAT!](splat.md), launch with `--splat-terrain ./tiles`, choose **SPLAT!** in
  the toolbar and select two sites, heights above ground, frequency and propagation model.
  The study shows the report and inputs without changing your plan.

## Working on local files

In local mode, **Projects** lists the projects kept in this browser. Use **New project** to start
one, or **Open file…** to open an `.rfstudio` file made by Studio or by the CLI. Nothing is sent to a
server, and no account is needed.

Every change is stored in the browser as you make it and can be undone like any other change. The
file on disk is only updated when you save:

- **Save** (Ctrl/⌘ S) writes the project as an `.rfstudio` file, the same format `rf-studio` and the
  local MCP server read. In Chrome and Edge, Studio asks where to save the first time, then saves
  back to the same file. In Safari and Firefox, Save downloads a new copy of the file.
- The header shows **Not saved to a file**, **Unsaved changes**, or which file holds the latest
  revision. With unsaved changes, the browser asks before you close or reload the page.
- If the file changed outside Studio since you opened it (for example, you ran an `rf-studio`
  command on it), Save refuses rather than overwrite that work. Use **Save as** to write a separate
  copy, then reconcile the two.

Keep the saved file as your copy of record. Browsers can clear stored site data, for example when
storage runs low or when you clear browsing data, and that removes the projects listed in Studio.
To share a project, share the file.

For terrain, select a link and choose **Acquire USGS** in the profile tray. It samples the path from
the USGS 3DEP elevation service (United States only) from your browser, and records the profile
with its provenance. Then **Run ITM** calculates the path loss in the browser. Imported
`.rfstudio-terrain` packages work too. Terrain COG sources (**Regional data**) need a server in this
version.

## Settings and browser preferences

Open **Settings** from the planner header or the command palette to choose display units and the
coordinate region. Units, coordinate region, basemap, contextual 3D view, and workspace layout are
stored in this browser. They are not portable engineering inputs and never rewrite a project's
audited values.

On a server, **Regional data** manages the project's terrain sources. A source becomes selectable
only after its upload and SHA-256 readback agree; see [browser terrain](browser-terrain.md).

## Maps, visual terrain, and RF evidence

- **Offline** is a bundled Natural Earth overview.
- **Topographic**, **Satellite**, and **Hybrid** are online USGS visual basemaps.
- **Contextual 3D** adds separately attributed Mapzen/AWS terrain tiles with adjustable
  exaggeration. Tile coverage, dates, source DEMs, and resolution vary.

Visual maps and 3D terrain help with orientation. They are not surveyed control, and they never
replace the checksummed terrain profile recorded for Fresnel or NTIA ITM calculations. A missing
online tile is shown as a visual-coverage failure; it is not silently treated as zero elevation.

RF paths use each link endpoint's explicit antenna mounting height AGL. Site structure height
describes the support structure and is never used as an antenna-height fallback.

## Site coordinates and elevation

New-site latitude and longitude accept decimal degrees, degrees/decimal-minutes, and
degrees/minutes/seconds, including common Unicode symbols and hemisphere notation. Pasted pairs must
make order explicit with N/S and E/W hemispheres, latitude/longitude labels, or a `GeoJSON:` prefix.
Conflicting signs, hemispheres, order, datum, zone, and projection guesses are rejected.

For a valid new-site point, Ayrical RF Studio can request an editable USGS 3DEP EPQS elevation. The info icon
identifies it as an interpolated DEM estimate and retains retrieval/source evidence. Provider
failure leaves the form usable. Manual elevation is never silently overwritten.

FCC ASR is not a complete tower inventory. The shared matching policy treats a nearby record only
as a suggestion until selected and never maps support-structure height to antenna mounting height.
This build does not query FCC records automatically because no reviewed bounded ASR provider is
configured; name and structure fields therefore remain manual unless an interface supplies an
explicitly selected, source-attributed candidate.

## Import and export

CSV and GeoJSON use the inspect → map → preview/diagnostics → explicit atomic apply workflow.
KML/KMZ and native LINKPlanner LPP use shared bounded migration parsers as the safety boundary used
by interface adapters. The KML/KMZ parser:

- bounds source/archive bytes, entries, expansion ratio, geometry, and text;
- rejects traversal, symlinks, encryption, DTD/entities, remote `NetworkLink`, overlays, scripts,
  malformed XML, and ambiguous endpoint identity;
- retains source filename/digest, folders, inert names/descriptions, timestamps, altitude mode,
  `ExtendedData`, and unmapped line geometry in the inspection preview;
- never invents vendor-native RF settings, equipment, terrain, or calculations that are absent from
  a Google Earth export.

Applying the current migration creates Point sites only. Each applied site retains the source digest,
filename, producer hints, and its point-level KML evidence in provenance/notes. Unmapped line
geometry is preview-only and is not durable after apply; retain the source file for later explicit RF
mapping.

Only user-approved, non-sensitive exports should become repository fixtures. See
[KML/KMZ migration](kml-kmz-migration.md) and [native LPP migration](lpp-migration.md).

Customer-safe KML/GeoJSON export is separate from the complete portable project package. Review the
redaction profile before sharing.

## Connect an AI agent

Connect Claude Code, Codex, Claude Desktop, or another assistant to a project through the local MCP
server or CLI commands. See the [agent guide](agent-guide.md) and [CLI setup](../apps/cli/README.md). The assistant can also create the project from a data file you already have, so this works
before you have a project at all. For a writable local MCP connection, set `--scenario-mode branch` to isolate edits in a separate scenario.

On a server, the planner's **Settings** dialog shows the hosted MCP endpoint for the open cloud
project. In local mode there is no hosted endpoint: save the project and point the local MCP server
at the file.

Never place passwords, API tokens, or credentials in a portable project, copied prompt, MCP
configuration copied into a project, command output attached to an issue, or diagnostics.

## Troubleshooting

- If an online map fails, Ayrical RF Studio falls back to Offline and retains the preference for retry when
  connectivity returns.
- If USGS elevation fails, continue with a blank/manual elevation; do not substitute an unrelated
  tower height.
- If import diagnostics report ambiguity or rejected content, fix/map it before apply. Partial
  acceptance must be explicit.
- In local mode, if Save reports that the file changed on disk, use **Save as** and compare the two
  files; nothing was overwritten. If an edit is refused because the project changed in another tab,
  reload the page.
- On a server, if a save does not confirm, use **Check cloud status** before retrying or
  discarding, and download the pending draft before leaving the page. See
  [server backups](self-hosting.md#back-up-and-restore).
