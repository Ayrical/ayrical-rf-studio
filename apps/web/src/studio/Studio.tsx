import { COORDINATE_REGIONS } from "@ayrical-rf/import-core";
import type { ProjectCogSource } from "@ayrical-rf/terrain-core";
import {
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  Command as CommandIcon,
  Download,
  FileOutput,
  GitBranch,
  History,
  RadioTower,
  Redo2,
  Save,
  Search,
  Settings,
  Undo2,
  Upload,
} from "lucide-react";
import {
  lazy,
  type MouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { BrandMark } from "../components/Brand";
import { AgentMenu } from "./components/AgentMenu";
import { CommandPalette, type PaletteJumpTarget } from "./components/CommandPalette";
import { HistoryDrawer } from "./components/HistoryDrawer";
import { Inspector } from "./components/Inspector";
import type { MapAction } from "./components/MapCanvas";
import { MapControls } from "./components/MapControls";
import { ProfileTray } from "./components/ProfileTray";
import { ScenarioCompare } from "./components/ScenarioCompare";
import { SplatDialog } from "./components/SplatDialog";
import { TerrainDatasetPanel } from "./components/TerrainDatasetPanel";
import { ToastQueue } from "./components/ToastQueue";
import { TopologyExplorer } from "./components/TopologyExplorer";
import { WorkspaceSplitter } from "./components/WorkspaceSplitter";
import { type Command, createCommands, formatShortcutHint } from "./domain/commands";
import { describeUndoRedoLabels } from "./domain/historyView";
import { WORKSPACE_LAYOUT_BOUNDS } from "./domain/localSettings";
import { useMapContextPreference } from "./domain/mapContext";
import { downloadProjectLedger } from "./domain/projectDownload";
import { useProjectStore } from "./domain/projectStore";
import type { ProjectDocument, ProjectWorkspace } from "./domain/projectWorkspace";
import { CoordinateRegionContext, useCoordinateRegionPreference } from "./domain/regionPreference";
import { collectRecordedCogSources } from "./domain/rfAudit";
import type { EditorIntent } from "./domain/topologyEditor";
import { UnitSystemContext, useUnitSystemPreference } from "./domain/unitPreference";
import { formatDistance } from "./domain/units";
import { useCommandShortcuts } from "./domain/useCommandShortcuts";
import { useNotices } from "./domain/useNotices";
import { useWorkspaceLayout } from "./domain/useWorkspaceLayout";
import type { Selection } from "./types";
import "./styles/index.css";
import "./styles/web.css";

const MapCanvas = lazy(() =>
  import("./components/MapCanvas").then((m) => ({ default: m.MapCanvas })),
);
const ImportPanel = lazy(() =>
  import("./components/ImportPanel").then((m) => ({ default: m.ImportPanel })),
);
const ExportPanel = lazy(() =>
  import("./components/ExportPanel").then((m) => ({ default: m.ExportPanel })),
);
const PmpReviewPanel = lazy(() =>
  import("./components/PmpReviewPanel").then((m) => ({ default: m.PmpReviewPanel })),
);
const BomPanel = lazy(() => import("./components/BomPanel").then((m) => ({ default: m.BomPanel })));
const EntityEditor = lazy(() =>
  import("./components/EntityEditor").then((m) => ({ default: m.EntityEditor })),
);
const NewSiteSheet = lazy(() =>
  import("./components/NewSiteSheet").then((m) => ({ default: m.NewSiteSheet })),
);

export interface StudioProps {
  /** Where the project lives: a server organization or a local working copy (#542). */
  workspace: ProjectWorkspace;
  canEdit: boolean;
}

const NO_TERRAIN_SOURCES_SERVER =
  "Terrain COG sources are stored on an Ayrical RF Studio server. Use the profile tray to acquire a USGS profile or import a terrain package.";

export default function Studio({ workspace: projectWorkspace, canEdit }: StudioProps) {
  const project = useProjectStore(projectWorkspace.store);
  const { links, scenarios, sites } = project;
  const [terrainSources, setTerrainSources] = useState<readonly ProjectCogSource[]>(() =>
    collectRecordedCogSources(project.projectState),
  );
  // Project-level unit system (item 05): one system for both read surfaces and entry.
  const [unitSystem, setUnitSystem] = useUnitSystemPreference(project.projectState.project.id);
  const [coordinateRegion, setCoordinateRegion] = useCoordinateRegionPreference(
    project.projectState.project.id,
  );
  const [mapContext, updateMapContext] = useMapContextPreference();
  const [onlineMapFallback, setOnlineMapFallback] = useState(false);
  const [mapFitRequest, setMapFitRequest] = useState(0);
  const activeScenario =
    scenarios.find(({ id }) => id === project.activeScenarioId) ?? scenarios[0];
  if (!activeScenario) throw new Error("Project does not contain a scenario");
  const scenarioReadOnly =
    !canEdit || project.pending || project.busy || activeScenario.state === "archived";
  // Governance attribution for the scenario workbench, sourced from ledger provenance.
  const scenarioGovernance = useMemo(
    () =>
      Object.fromEntries(
        project.projectState.scenarios.map((scenario) => [
          scenario.id,
          { actorId: scenario.provenance.actorId, recordedAt: scenario.provenance.recordedAt },
        ]),
      ),
    [project.projectState.scenarios],
  );
  const [activeLinkId, setActiveLinkId] = useState<string | undefined>(() => links[0]?.id);
  const link = links.find(({ id }) => id === activeLinkId) ?? links[0] ?? null;
  const [selection, setSelection] = useState<Selection>(() =>
    link
      ? { kind: "link", id: link.id }
      : sites[0]
        ? { kind: "site", id: sites[0].id }
        : { kind: "project", id: project.projectName },
  );
  const [search, setSearch] = useState("");
  // Resizable/collapsible workspace layout, persisted per machine (item 21).
  const workspaceRef = useRef<HTMLElement>(null);
  const workspace = useWorkspaceLayout(project.projectState.project.id, Boolean(link));
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [bomOpen, setBomOpen] = useState(false);
  const [pmpReviewOpen, setPmpReviewOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [editorIntent, setEditorIntent] = useState<EditorIntent>();
  // A site placed on the map opens the focused "New site" sheet rather than the
  // seven-entity topology editor; this holds the click that opened it.
  const [newSiteCoordinates, setNewSiteCoordinates] = useState<{
    latitude: number;
    longitude: number;
  }>();
  const [placementActive, setPlacementActive] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [splatOpen, setSplatOpen] = useState(false);
  const projectDocument = projectWorkspace.useDocument({
    ledger: project.ledger,
    projectName: project.projectName,
    pending: project.pending,
    busy: project.busy,
    editing: Boolean(
      editorIntent || newSiteCoordinates || importOpen || historyOpen || compareOpen || splatOpen,
    ),
    retryPending: project.retryPending,
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [terrainOpen, setTerrainOpen] = useState(false);
  const [recentCommandIds, setRecentCommandIds] = useState<string[]>([]);
  const { notices, notify, dismiss } = useNotices();
  const notifyOk = useCallback(
    (message: string) => notify({ severity: "success", message }),
    [notify],
  );
  const notifyWarn = useCallback(
    (message: string) => notify({ severity: "warning", message }),
    [notify],
  );
  const { undoLabel, redoLabel } = describeUndoRedoLabels(project.ledger);
  const downloadLedger = (contents: string, suffix = "") =>
    downloadProjectLedger(contents, project.projectName, suffix);
  const runDocumentAction = (action: ProjectDocument["save"]) => {
    void action().then((result) => {
      if (result) (result.ok ? notifyOk : notifyWarn)(result.message);
    });
  };
  const saveDocument = () => runDocumentAction(projectDocument.save);
  const saveDocumentAs = () => runDocumentAction(projectDocument.saveAs);
  const openTerrainSources = () => {
    if (projectWorkspace.hosted) setTerrainOpen(true);
    else notifyWarn(NO_TERRAIN_SOURCES_SERVER);
  };
  const applyImportAndFit = async (...args: Parameters<typeof project.applyImportPreview>) => {
    const result = await project.applyImportPreview(...args);
    if (result.ok) setMapFitRequest((request) => request + 1);
    return result;
  };
  const handleSelection = useCallback((nextSelection: Selection) => {
    if (nextSelection.kind === "link") setActiveLinkId(nextSelection.id);
    setSelection(nextSelection);
  }, []);
  const openEditor = useCallback(
    (intent: EditorIntent) => {
      if (scenarioReadOnly) {
        notifyWarn(
          "Editing requires the editor role, a draft scenario, and no pending cloud change.",
        );
        return;
      }
      setEditorIntent(intent);
    },
    [scenarioReadOnly, notifyWarn],
  );
  const beginPlacement = useCallback(() => {
    if (scenarioReadOnly) {
      notifyWarn(
        "Editing requires the editor role, a draft scenario, and no pending cloud change.",
      );
      return;
    }
    setPlacementActive(true);
  }, [notifyWarn, scenarioReadOnly]);
  const placeSiteAt = useCallback(
    (coordinates: { longitude: number; latitude: number }) => {
      setPlacementActive(false);
      if (scenarioReadOnly) {
        notifyWarn(
          "Editing requires the editor role, a draft scenario, and no pending cloud change.",
        );
        return;
      }
      setNewSiteCoordinates({ latitude: coordinates.latitude, longitude: coordinates.longitude });
    },
    [notifyWarn, scenarioReadOnly],
  );
  const handleMapAction = useCallback(
    (action: MapAction) => {
      switch (action.kind) {
        case "edit-site":
          openEditor({ mode: "edit", entityType: "site", entityId: action.id });
          break;
        case "add-device":
          openEditor({ mode: "create", entityType: "device", parentId: action.siteId });
          break;
        case "plan-link-from":
          openEditor({ mode: "create", entityType: "rfLink", parentId: action.siteId });
          break;
        case "delete-site":
          openEditor({ mode: "edit", entityType: "site", entityId: action.id });
          break;
        case "edit-link":
          openEditor({ mode: "edit", entityType: "rfLink", entityId: action.id });
          break;
        case "view-profile":
          handleSelection({ kind: "link", id: action.id });
          break;
      }
    },
    [handleSelection, openEditor],
  );
  const editSelection = useCallback(() => {
    if (scenarioReadOnly) {
      notifyWarn(
        "Editing requires the editor role, a draft scenario, and no pending cloud change.",
      );
    } else if (selection.kind === "site" || selection.kind === "device")
      setEditorIntent({ mode: "edit", entityType: selection.kind, entityId: selection.id });
    else if (selection.kind === "link")
      setEditorIntent({ mode: "edit", entityType: "rfLink", entityId: selection.id });
  }, [scenarioReadOnly, selection, notifyWarn]);

  const commands = createCommands({
    canUndo: project.canUndo && !scenarioReadOnly,
    canRedo: project.canRedo && !scenarioReadOnly,
    canEditScenario: !scenarioReadOnly,
    canSaveDocument: projectDocument.canSave,
    ...(undoLabel ? { undoLabel } : {}),
    ...(redoLabel ? { redoLabel } : {}),
    ...(projectDocument.commandTitles
      ? {
          saveTitle: projectDocument.commandTitles.save,
          saveAsTitle: projectDocument.commandTitles.saveAs,
        }
      : {}),
    newProject: () => {
      window.location.assign("/app");
    },
    openProject: () => {
      window.location.assign("/app");
    },
    saveProject: saveDocument,
    saveProjectAs: saveDocumentAs,
    openImport: () => setImportOpen(true),
    openExport: () => setExportOpen(true),
    undo: () => {
      void project.undo();
    },
    redo: () => {
      void project.redo();
    },
    openCommandPalette: () => setPaletteOpen(true),
    openHistory: () => setHistoryOpen(true),
    openScenarios: () => setCompareOpen(true),
    openBom: () => setBomOpen(true),
    openPmpReview: () => setPmpReviewOpen(true),
    openOffline: openTerrainSources,
    openSettings: () => setSettingsOpen(true),
    addSite: () => openEditor({ mode: "create", entityType: "site" }),
    planLink: () => openEditor({ mode: "create", entityType: "rfLink" }),
  }).filter(({ id }) => !projectWorkspace.cli || (id !== "file.new" && id !== "file.open"));
  useCommandShortcuts(commands);
  const shortcutTitle = (label: string, commandId: string) => {
    const shortcut = commands.find(({ id }) => id === commandId)?.shortcut;
    return shortcut ? `${label} (${formatShortcutHint(shortcut)})` : label;
  };
  const guardLeave = (event: MouseEvent) => {
    if (project.pending) {
      event.preventDefault();
      notifyWarn("Resolve the pending change before leaving this project.");
    }
  };
  const jumpTargets = useMemo<PaletteJumpTarget[]>(
    () => [
      ...sites.map((site) => ({ id: site.id, kind: "site" as const, label: site.name })),
      ...links.map((link) => ({
        id: link.id,
        kind: "link" as const,
        label: link.name,
        sublabel: formatDistance(link.distanceMeters, unitSystem),
      })),
    ],
    [sites, links, unitSystem],
  );
  const runPaletteCommand = (command: Command) => {
    setRecentCommandIds((previous) =>
      [command.id, ...previous.filter((id) => id !== command.id)].slice(0, 5),
    );
    setPaletteOpen(false);
    command.run();
  };
  const jumpToTarget = (target: PaletteJumpTarget) => {
    setPaletteOpen(false);
    handleSelection({ kind: target.kind, id: target.id });
  };
  useEffect(() => {
    if (!project.pending) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [project.pending]);
  return (
    <UnitSystemContext.Provider value={unitSystem}>
      <CoordinateRegionContext.Provider value={coordinateRegion}>
        <div className="studio">
          <div className="app-shell">
            <header className="topbar studio-header">
              <div className="studio-header__context">
                <span className="studio-header__mark">
                  <BrandMark />
                </span>
                {!projectWorkspace.cli ? (
                  <nav className="studio-header__crumb" aria-label="Breadcrumb">
                    <Link to="/app" onClick={guardLeave}>
                      Projects
                    </Link>
                    <span aria-hidden="true">/</span>
                  </nav>
                ) : null}
                <div className="studio-header__project">
                  <strong className="truncate" title={project.projectName}>
                    {project.projectName}
                  </strong>
                  <span className="studio-header__meta">
                    <span className="truncate">
                      {activeScenario.name} · r{project.revision}
                    </span>
                    <span
                      role="status"
                      className="save-state"
                      data-state={projectDocument.status.state}
                    >
                      {projectDocument.status.label}
                    </span>
                    {!canEdit ? <span className="read-only-tag">Read only</span> : null}
                    {projectWorkspace.locationNote ? (
                      <span className="location-tag">{projectWorkspace.locationNote}</span>
                    ) : null}
                  </span>
                </div>
              </div>
              <div className="studio-header__tools">
                <div className="tool-group">
                  <button
                    type="button"
                    className="tool"
                    aria-label="Undo"
                    title={shortcutTitle(undoLabel ?? "Undo", "edit.undo")}
                    disabled={project.pending || scenarioReadOnly || !project.canUndo}
                    onClick={() => {
                      void project.undo();
                    }}
                  >
                    <Undo2 size={16} aria-hidden="true" />
                    <span className="tool__label">Undo</span>
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="Redo"
                    title={shortcutTitle(redoLabel ?? "Redo", "edit.redo")}
                    disabled={project.pending || scenarioReadOnly || !project.canRedo}
                    onClick={() => {
                      void project.redo();
                    }}
                  >
                    <Redo2 size={16} aria-hidden="true" />
                    <span className="tool__label">Redo</span>
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="History"
                    title={shortcutTitle("History", "view.history")}
                    onClick={() => setHistoryOpen(true)}
                  >
                    <History size={16} aria-hidden="true" />
                    <span className="tool__label">History</span>
                  </button>
                </div>
                <div className="tool-group">
                  <button
                    type="button"
                    className="tool"
                    aria-label="Import"
                    title="Import survey or LINKPlanner files"
                    disabled={scenarioReadOnly}
                    onClick={() => setImportOpen(true)}
                  >
                    <Upload size={16} aria-hidden="true" />
                    <span className="tool__label">Import</span>
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="Export"
                    title="Export to LINKPlanner, Google Earth and other formats"
                    onClick={() => setExportOpen(true)}
                  >
                    <FileOutput size={16} aria-hidden="true" />
                    <span className="tool__label">Export</span>
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label={projectDocument.headerAction.ariaLabel}
                    title={shortcutTitle(
                      projectDocument.headerAction.title,
                      projectDocument.headerAction.command,
                    )}
                    onClick={
                      projectDocument.headerAction.command === "file.save"
                        ? saveDocument
                        : saveDocumentAs
                    }
                  >
                    {projectDocument.headerAction.command === "file.save" ? (
                      <Save size={16} aria-hidden="true" />
                    ) : (
                      <Download size={16} aria-hidden="true" />
                    )}
                    <span className="tool__label">{projectDocument.headerAction.label}</span>
                  </button>
                </div>
                <div className="tool-group">
                  <button
                    type="button"
                    className="tool"
                    aria-label="Scenarios"
                    title="Scenarios"
                    onClick={() => setCompareOpen(true)}
                  >
                    <GitBranch size={16} aria-hidden="true" />
                    <span className="tool__label">Scenarios</span>
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="Commands"
                    title={shortcutTitle("Commands", "view.commandPalette")}
                    onClick={() => setPaletteOpen(true)}
                  >
                    <CommandIcon size={16} aria-hidden="true" />
                    <span className="tool__label">Commands</span>
                  </button>
                </div>
              </div>
              <label className="search-field studio-header__search">
                <Search size={15} aria-hidden="true" />
                <input
                  aria-label="Search project"
                  placeholder="Search sites and links"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <div className="studio-header__end">
                {projectWorkspace.cli ? (
                  <button
                    type="button"
                    className="tool tool--agent"
                    aria-label="SPLAT!"
                    title="SPLAT! terrain path study"
                    onClick={() => setSplatOpen(true)}
                  >
                    <RadioTower size={16} aria-hidden="true" />
                    <span className="tool__label">SPLAT!</span>
                  </button>
                ) : null}
                {projectWorkspace.hosted ? (
                  <AgentMenu projectId={projectWorkspace.hosted.projectId} onLeave={guardLeave} />
                ) : null}
                <button
                  type="button"
                  className="tool tool--icon"
                  aria-label="Settings"
                  title={shortcutTitle("Settings", "view.settings")}
                  onClick={() => setSettingsOpen(true)}
                >
                  <Settings size={16} aria-hidden="true" />
                </button>
              </div>
            </header>
            <ToastQueue notices={notices} onDismiss={dismiss} />
            {project.unresolvedLinks.length > 0 ? (
              <section className="unresolved-links" aria-label="Unresolved engineering inputs">
                <strong>Unresolved engineering inputs</strong>
                {project.unresolvedLinks.map((link) => (
                  <p key={link.id}>
                    <button
                      type="button"
                      disabled={scenarioReadOnly}
                      onClick={() =>
                        openEditor({ mode: "edit", entityType: "rfLink", entityId: link.id })
                      }
                    >
                      {link.name}
                    </button>
                    {": "}
                    {link.unresolvedInputs
                      .map(({ path, reason }) => `${path}: ${reason}`)
                      .join("; ")}
                  </p>
                ))}
              </section>
            ) : null}
            {splatOpen && projectWorkspace.cli ? (
              <SplatDialog
                run={projectWorkspace.cli.runSplat}
                sites={sites}
                link={link}
                scenario={activeScenario}
                onClose={() => setSplatOpen(false)}
              />
            ) : null}
            {project.warning || projectDocument.warning ? (
              <div role="alert" className="project-conflict">
                {project.warning ?? projectDocument.warning}
              </div>
            ) : null}
            {project.pending ? (
              <div role="alert" className="project-conflict">
                <span>
                  {project.busy
                    ? "Confirming the change with the cloud…"
                    : "Resolve the pending change before editing again."}
                </span>
                <button
                  type="button"
                  disabled={project.busy}
                  onClick={() => {
                    void project.reconcilePending();
                  }}
                >
                  Check cloud status
                </button>
                <button
                  type="button"
                  disabled={project.busy}
                  onClick={() => {
                    void project.retryPending();
                  }}
                >
                  Retry unchanged change
                </button>
                <button
                  type="button"
                  disabled={!project.pendingDraftSerialized}
                  onClick={() => {
                    if (project.pendingDraftSerialized)
                      downloadLedger(project.pendingDraftSerialized, "-pending-draft");
                  }}
                >
                  Download pending draft
                </button>
                <button
                  type="button"
                  disabled={project.busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Discard the pending edit after verifying the current cloud history? Download the pending draft first if you want to keep it.",
                      )
                    )
                      void project.discardPending();
                  }}
                >
                  Discard pending edit
                </button>
                <a href="/sign-in" target="_blank" rel="noreferrer">
                  Restore sign-in in another tab
                </a>
              </div>
            ) : null}
            {settingsOpen ? (
              <div role="dialog" aria-label="Studio settings" className="popover studio-settings">
                <h2>Settings</h2>
                <label className="field">
                  Units
                  <select
                    className="field__control"
                    value={unitSystem}
                    onChange={(event) => setUnitSystem(event.target.value as typeof unitSystem)}
                  >
                    <option value="metric">Metric</option>
                    <option value="imperial">Imperial</option>
                  </select>
                </label>
                <label className="field">
                  Coordinate region
                  <select
                    className="field__control"
                    value={coordinateRegion.id}
                    onChange={(event) => {
                      const region = COORDINATE_REGIONS.find(
                        (region) => region.id === event.target.value,
                      );
                      if (region) setCoordinateRegion(region);
                    }}
                  >
                    {COORDINATE_REGIONS.map((region) => (
                      <option value={region.id} key={region.id}>
                        {region.label}
                      </option>
                    ))}
                  </select>
                </label>
                {projectWorkspace.hosted ? (
                  <p>
                    To work on this project with Claude, Cursor or Codex, use the Agent menu or{" "}
                    <Link to="/app/connect" onClick={guardLeave}>
                      Connect an agent
                    </Link>
                    .
                  </p>
                ) : projectWorkspace.cli ? (
                  <p>
                    Changes save directly to the file opened by <code>rf-studio serve</code>.
                    Connect an agent with <code>rf-studio mcp</code> on that file. Close edit panels
                    to see new revisions.
                  </p>
                ) : (
                  <p>
                    To work on this project with Claude, Cursor or Codex, save it to a file and run
                    the <code>rf-studio</code> CLI's local MCP server on that file.
                  </p>
                )}
                <p>
                  <a href="/legal/NTIA-ITM-LICENSE.md" target="_blank" rel="noreferrer">
                    NTIA ITM attribution and license
                  </a>
                </p>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => setSettingsOpen(false)}
                >
                  Close
                </button>
              </div>
            ) : null}
            {projectWorkspace.hosted ? (
              <TerrainDatasetPanel
                open={terrainOpen}
                projectId={projectWorkspace.hosted.projectId}
                userId={projectWorkspace.hosted.userId}
                sources={terrainSources}
                onSourcesChange={setTerrainSources}
                onClose={() => setTerrainOpen(false)}
              />
            ) : null}
            {exportOpen ? (
              <Suspense fallback={<div className="export-loading">Loading export tools…</div>}>
                <ExportPanel
                  open
                  projectName={project.projectName}
                  projectState={project.scenarioProjectState}
                  sourceRevision={project.revision}
                  calculationCommitOrder={project.rfCalculationCommitOrder}
                  onClose={() => setExportOpen(false)}
                  onSaved={notifyOk}
                />
              </Suspense>
            ) : null}
            {pmpReviewOpen ? (
              <Suspense fallback={<div className="export-loading">Loading PMP results…</div>}>
                <PmpReviewPanel
                  open
                  ledger={project.ledger}
                  scenarioId={project.activeScenarioId}
                  onClose={() => setPmpReviewOpen(false)}
                />
              </Suspense>
            ) : null}
            {bomOpen ? (
              <Suspense fallback={<div className="export-loading">Loading bill of materials…</div>}>
                <BomPanel
                  open
                  projectName={project.projectName}
                  projectState={project.scenarioProjectState}
                  onClose={() => setBomOpen(false)}
                />
              </Suspense>
            ) : null}
            <HistoryDrawer
              canEdit={canEdit && !project.pending}
              open={historyOpen}
              ledger={project.ledger}
              revision={project.revision}
              onRevert={project.revertTransactionById}
              onNameRevision={project.nameCurrentRevision}
              onPlanRestore={(request) =>
                project.planScenarioRestoreFromRevision(request, project.revision)
              }
              onRestoreRevision={(request) =>
                project.restoreScenarioFromRevision(request, project.revision)
              }
              onClose={() => setHistoryOpen(false)}
              onNotice={notifyOk}
            />
            <CommandPalette
              open={paletteOpen}
              commands={commands}
              jumpTargets={jumpTargets}
              recentCommandIds={recentCommandIds}
              onRunCommand={runPaletteCommand}
              onJump={jumpToTarget}
              onClose={() => setPaletteOpen(false)}
            />
            {editorIntent ? (
              <Suspense
                fallback={<div className="entity-editor-loading">Loading topology editor…</div>}
              >
                <EntityEditor
                  key={`${editorIntent.mode}:${editorIntent.entityType}:${editorIntent.entityId ?? "new"}:${editorIntent.parentId ?? "none"}`}
                  open
                  intent={editorIntent}
                  projectState={project.projectState}
                  activeScenarioId={project.activeScenarioId}
                  revision={project.revision}
                  onApply={project.applyTopologyCommands}
                  onClose={() => setEditorIntent(undefined)}
                  onSaved={notifyOk}
                />
              </Suspense>
            ) : null}
            {newSiteCoordinates ? (
              <Suspense fallback={<div className="entity-editor-loading">Loading site form…</div>}>
                <NewSiteSheet
                  open
                  coordinates={newSiteCoordinates}
                  scenarioId={project.activeScenarioId}
                  sites={project.scenarioProjectState.sites}
                  revision={project.revision}
                  onApply={project.applyTopologyCommands}
                  onClose={() => setNewSiteCoordinates(undefined)}
                  onSaved={notifyOk}
                  onOpenFullEditor={() => {
                    setNewSiteCoordinates(undefined);
                    openEditor({
                      mode: "create",
                      entityType: "site",
                      initialCoordinates: newSiteCoordinates,
                    });
                  }}
                />
              </Suspense>
            ) : null}
            <main ref={workspaceRef} className="workspace" {...workspace.gridProps}>
              <TopologyExplorer
                unitSystem={unitSystem}
                sites={sites}
                links={links}
                selection={selection}
                search={search}
                onSelect={handleSelection}
                ipNetworkCount={project.scenarioProjectState.ipPrefixes.length}
                inventoryCount={project.projectState.equipment.length}
                ipPrefixes={project.scenarioProjectState.ipPrefixes.map((prefix) => ({
                  id: prefix.id,
                  label: prefix.name ?? prefix.cidr,
                  ...(prefix.name ? { detail: prefix.cidr } : {}),
                }))}
                equipment={project.projectState.equipment.map((binding) => ({
                  id: binding.id,
                  label: binding.displayName,
                }))}
                rfLinkCount={project.scenarioProjectState.rfLinks.length}
                documentSaved={!project.pending}
                documentStatus={projectDocument.status.summary}
                scenarioName={activeScenario.name}
                scenarioState={activeScenario.state}
                onAddSite={() => openEditor({ mode: "create", entityType: "site" })}
                onPlanLink={() => openEditor({ mode: "create", entityType: "rfLink" })}
                onManageNetworks={() => openEditor({ mode: "create", entityType: "ipPrefix" })}
                onManageInventory={() => openEditor({ mode: "create", entityType: "equipment" })}
              />
              {workspace.layout.explorerCollapsed ? (
                <button
                  type="button"
                  className="workspace-rail workspace-rail--explorer"
                  aria-expanded={false}
                  aria-label="Expand explorer panel"
                  onClick={workspace.toggleExplorer}
                >
                  <ChevronsRight size={16} aria-hidden />
                  <span className="workspace-rail__label">Explorer</span>
                </button>
              ) : (
                <WorkspaceSplitter
                  orientation="vertical"
                  className="workspace-splitter--a"
                  label="Resize explorer panel"
                  value={workspace.layout.explorerWidth}
                  min={WORKSPACE_LAYOUT_BOUNDS.explorerWidth.min}
                  max={WORKSPACE_LAYOUT_BOUNDS.explorerWidth.max}
                  onResize={workspace.setExplorerWidth}
                  onReset={workspace.resetExplorerWidth}
                  collapse={{
                    label: "Collapse explorer panel",
                    icon: <ChevronsLeft size={13} aria-hidden />,
                    onCollapse: workspace.toggleExplorer,
                  }}
                  workspaceRef={workspaceRef}
                />
              )}
              <div className="map-workspace">
                <Suspense fallback={<div className="map-loading">Loading map workspace…</div>}>
                  <MapCanvas
                    unitSystem={unitSystem}
                    mapContext={mapContext}
                    onOnlineFallbackChange={setOnlineMapFallback}
                    fitToSitesRequest={mapFitRequest}
                    sites={sites}
                    links={links}
                    selection={selection}
                    onSelect={handleSelection}
                    placementActive={placementActive}
                    onPlaceSite={placeSiteAt}
                    onCancelPlacement={() => setPlacementActive(false)}
                    onAction={handleMapAction}
                  />
                </Suspense>
                <MapControls
                  mapContext={mapContext}
                  onlineFallback={onlineMapFallback}
                  onMapContextChange={updateMapContext}
                  placementActive={placementActive}
                  onSelect={() => setPlacementActive(false)}
                  onAddSite={beginPlacement}
                  onPlanLink={() => {
                    setPlacementActive(false);
                    openEditor({ mode: "create", entityType: "rfLink" });
                  }}
                  onOpenOffline={openTerrainSources}
                  onOpenImport={() => {
                    setPlacementActive(false);
                    if (scenarioReadOnly) {
                      notifyWarn(
                        "Importing requires the editor role, a draft scenario, and no pending cloud change.",
                      );
                    } else {
                      setImportOpen(true);
                    }
                  }}
                />
                {importOpen ? (
                  <Suspense fallback={<div className="import-loading">Loading import tools…</div>}>
                    <ImportPanel
                      open
                      revision={project.revision}
                      projectState={project.projectState}
                      activeScenarioId={project.activeScenarioId}
                      onClose={() => setImportOpen(false)}
                      onApply={applyImportAndFit}
                    />
                  </Suspense>
                ) : null}
                {compareOpen ? (
                  <ScenarioCompare
                    canEdit={canEdit && !project.pending}
                    scenarios={scenarios}
                    scenarioGovernance={scenarioGovernance}
                    activeScenarioId={project.activeScenarioId}
                    revision={project.revision}
                    ledger={project.ledger}
                    rfCalculationCommitOrder={project.rfCalculationCommitOrder}
                    unitSystem={unitSystem}
                    open
                    onClose={() => setCompareOpen(false)}
                    onSelect={(scenarioId) => {
                      setEditorIntent(undefined);
                      setImportOpen(false);
                      project.setActiveScenarioId(scenarioId);
                    }}
                    onCreate={(name) => project.createScenario(name, project.revision)}
                    onMerge={project.mergeScenario}
                    onClone={(sourceScenarioId, name) =>
                      project.cloneScenario(sourceScenarioId, name, project.revision)
                    }
                    onChangeState={(scenarioId, state, note) =>
                      project.updateScenario(scenarioId, { state }, project.revision, note)
                    }
                    onArchive={(scenarioId, note) =>
                      project.archiveScenario(scenarioId, project.revision, note)
                    }
                    onRename={(scenarioId, name) =>
                      project.updateScenario(scenarioId, { name }, project.revision)
                    }
                    onJumpToLink={(scenarioId, linkId) => {
                      setEditorIntent(undefined);
                      setImportOpen(false);
                      project.setActiveScenarioId(scenarioId);
                      setActiveLinkId(linkId);
                      setSelection({ kind: "link", id: linkId });
                      setCompareOpen(false);
                    }}
                  />
                ) : null}
              </div>
              {link && !workspace.layout.profileCollapsed ? (
                <WorkspaceSplitter
                  orientation="horizontal"
                  className="workspace-splitter--h"
                  label="Resize profile panel"
                  value={workspace.layout.profileHeight}
                  min={WORKSPACE_LAYOUT_BOUNDS.profileHeight.min}
                  max={WORKSPACE_LAYOUT_BOUNDS.profileHeight.max}
                  invert
                  onResize={workspace.setProfileHeight}
                  onReset={workspace.resetProfileHeight}
                  collapse={{
                    label: "Collapse profile panel",
                    icon: <ChevronsDown size={13} aria-hidden />,
                    onCollapse: workspace.toggleProfile,
                  }}
                  workspaceRef={workspaceRef}
                />
              ) : null}
              <Inspector
                unitSystem={unitSystem}
                selection={selection}
                sites={sites}
                link={link}
                rfCalculations={project.projectState.rfCalculations}
                rfCalculationCommitOrder={project.rfCalculationCommitOrder}
                onEdit={editSelection}
                onAddDevice={(siteId) =>
                  openEditor({ mode: "create", entityType: "device", parentId: siteId })
                }
                onAddInterface={(deviceId) =>
                  openEditor({ mode: "create", entityType: "interface", parentId: deviceId })
                }
              />
              {workspace.layout.inspectorCollapsed ? (
                <button
                  type="button"
                  className="workspace-rail workspace-rail--inspector"
                  aria-expanded={false}
                  aria-label="Expand inspector panel"
                  onClick={workspace.toggleInspector}
                >
                  <ChevronsLeft size={16} aria-hidden />
                  <span className="workspace-rail__label">Inspector</span>
                </button>
              ) : (
                <WorkspaceSplitter
                  orientation="vertical"
                  className="workspace-splitter--b"
                  label="Resize inspector panel"
                  value={workspace.layout.inspectorWidth}
                  min={WORKSPACE_LAYOUT_BOUNDS.inspectorWidth.min}
                  max={WORKSPACE_LAYOUT_BOUNDS.inspectorWidth.max}
                  invert
                  onResize={workspace.setInspectorWidth}
                  onReset={workspace.resetInspectorWidth}
                  collapse={{
                    label: "Collapse inspector panel",
                    icon: <ChevronsRight size={13} aria-hidden />,
                    onCollapse: workspace.toggleInspector,
                  }}
                  workspaceRef={workspaceRef}
                />
              )}
              {link ? (
                <ProfileTray
                  unitSystem={unitSystem}
                  projectId={project.projectState.project.id}
                  cloudProjectId={projectWorkspace.terrainScope.projectId}
                  userId={projectWorkspace.terrainScope.userId}
                  terrainSources={terrainSources}
                  {...(projectWorkspace.terrainProvider
                    ? { terrainProvider: projectWorkspace.terrainProvider }
                    : {})}
                  {...(projectWorkspace.terrainScope.evidence
                    ? { terrainEvidence: projectWorkspace.terrainScope.evidence }
                    : {})}
                  scenarioId={project.activeScenarioId}
                  link={link}
                  sites={sites}
                  projectRevision={project.revision}
                  collapsed={workspace.layout.profileCollapsed}
                  onToggle={workspace.toggleProfile}
                  onCompare={() => setCompareOpen(true)}
                  canCompare
                  durableDesigns={project.projectState.rfDesigns.filter(
                    ({ rfLinkId }) => rfLinkId === link.id,
                  )}
                  durableCalculations={project.projectState.rfCalculations.filter(
                    ({ rfLinkId }) => rfLinkId === link.id,
                  )}
                  durableCalculationCommitOrder={project.rfCalculationCommitOrder}
                  {...(scenarioReadOnly
                    ? {}
                    : {
                        onRecordIdealFspl: project.recordIdealFspl,
                        onRecordTerrain: project.recordTerrainPackage,
                        onRecordItm: project.recordItmCalculation,
                        onRecordEngineeringModels: project.recordEngineeringCalculations,
                      })}
                />
              ) : null}
            </main>
          </div>
        </div>
      </CoordinateRegionContext.Provider>
    </UnitSystemContext.Provider>
  );
}
