import type { JsonValue, RfCalculationRecord, RfDesignRecord } from "@ayrical-rf/project-core";
import {
  type ProjectCogSource,
  TERRAIN_PACKAGE_MAX_BYTES,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Database,
  GitCompareArrows,
  Mountain,
  Square,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { replayCogEvidence } from "../domain/cogAcquisition";
import { redactDiagnosticText } from "../domain/diagnostics";
import {
  buildLinkEngineeringAudits,
  buildLinkEngineeringResults,
  type EngineeringModelAudit,
  type LinkEngineeringExplicitInputs,
  type LinkTerrainEngineeringEvidence,
} from "../domain/engineeringResults";
import {
  calculateItmPointToPoint,
  getItmEngineCapability,
  ITM_IMPLEMENTATION,
  ITM_MODEL_NAME,
  ITM_SOURCE_COMMIT,
  ITM_SOURCE_REPOSITORY,
  type ItmPointToPointResult,
} from "../domain/itmClient";
import { latestRfCalculation } from "../domain/linkConfidence";
import { cogTerrainProvider, type LinkTerrainProvider } from "../domain/linkTerrainProvider";
import { LinkTerrainWorkflowController } from "../domain/linkTerrainWorkflowController";
import { latestTerrainDesign } from "../domain/rfAudit";
import {
  CALCULATION_FAILED_MESSAGE,
  calculationWarningMessage,
  missingCalculationInputMessage,
} from "../domain/rfCalculationCopy";
import {
  loadTerrainProfile,
  persistTerrainProfile,
  type TerrainEvidenceStore,
} from "../domain/terrainPersistence";
import {
  analyzeTerrainResultForLink,
  assertTerrainPackageForLink,
  importTerrainForLink,
  terrainLinkContext,
  terrainToItmInput,
} from "../domain/terrainWorkflow";
import type { UnitSystem } from "../domain/units";
import type { PlannedLink, Site } from "../types";
import { EmptyState } from "./EmptyState";
import { EngineeringReadiness } from "./EngineeringReadiness";
import { ProfileChart } from "./ProfileChart";
import { type Severity, StatusPill } from "./StatusBanner";

interface ProfileTrayProps {
  projectId: string;
  cloudProjectId: string;
  userId: string;
  terrainSources?: readonly ProjectCogSource[];
  /** Link-profile acquisition; defaults to sampling `terrainSources` (uploaded project COGs). */
  terrainProvider?: LinkTerrainProvider;
  /** Evidence storage replacing the server blob store, for workspaces without a server. */
  terrainEvidence?: TerrainEvidenceStore;
  scenarioId: string;
  link: PlannedLink;
  sites: readonly Site[];
  projectRevision: number;
  collapsed: boolean;
  onToggle: () => void;
  onCompare: () => void;
  canCompare: boolean;
  /** Project unit system for display (item 05). Defaults to metric. */
  unitSystem?: UnitSystem;
  engineeringInputs?: LinkEngineeringExplicitInputs;
  durableDesigns?: readonly RfDesignRecord[];
  durableCalculations?: readonly RfCalculationRecord[];
  durableCalculationCommitOrder?: ReadonlyMap<string, number>;
  onRecordIdealFspl?: (
    rfLinkId: string,
    expectedRevision: number,
  ) => RfActionResult | Promise<RfActionResult>;
  onRecordTerrain?: (
    rfLinkId: string,
    terrain: TerrainProfilePackage,
    expectedRevision: number,
  ) => RfActionResult | Promise<RfActionResult>;
  onRecordItm?: (
    input: {
      readonly designId: string;
      readonly inputs: ReturnType<typeof terrainToItmInput>;
      readonly result?: ItmPointToPointResult;
      readonly failure?: { readonly code: string; readonly message: string };
    },
    expectedRevision: number,
  ) => RfActionResult | Promise<RfActionResult>;
  onRecordEngineeringModels?: (
    designId: string,
    audits: readonly EngineeringModelAudit[],
    expectedRevision: number,
  ) => RfActionResult | Promise<RfActionResult>;
}

interface RfActionResult {
  readonly ok: boolean;
  readonly message: string;
}

const EMPTY_ENGINEERING_INPUTS: LinkEngineeringExplicitInputs = {};
const EMPTY_DESIGNS: readonly RfDesignRecord[] = [];
const EMPTY_CALCULATIONS: readonly RfCalculationRecord[] = [];
const EMPTY_CALCULATION_ORDER: ReadonlyMap<string, number> = new Map();

type ProfileView = "profile" | "engineering";

/** Tab order in the tablist; drives arrow / Home / End navigation. */
const PROFILE_VIEWS: readonly ProfileView[] = ["profile", "engineering"];
const PROFILE_TAB_IDS: Record<ProfileView, string> = {
  profile: "profile-tray-profile-tab",
  engineering: "profile-tray-engineering-tab",
};
const PROFILE_PANEL_IDS: Record<ProfileView, string> = {
  profile: "profile-tray-profile-panel",
  engineering: "profile-tray-engineering-panel",
};

function nestedNumber(value: JsonValue | undefined, ...path: string[]): number | undefined {
  let current = value;
  for (const segment of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = current[segment];
  }
  return typeof current === "number" && Number.isFinite(current) ? current : undefined;
}

function resultStatusLabel(status: string): string {
  switch (status) {
    case "complete":
      return "Ready";
    case "calculated":
      return "Preview available";
    case "blocked":
    case "missing-input":
      return "More information needed";
    case "failed":
      return "Couldn't calculate";
    case "partial":
      return "Partial result";
    case "unsupported":
      return "Not supported";
    case "stale":
      return "Needs updating";
    default:
      return "Not available";
  }
}

const EMPTY_COG_SOURCES: readonly ProjectCogSource[] = [];

export function ProfileTray({
  projectId,
  cloudProjectId,
  userId,
  terrainSources = EMPTY_COG_SOURCES,
  terrainProvider,
  terrainEvidence,
  scenarioId,
  link,
  sites,
  projectRevision,
  collapsed,
  onToggle,
  onCompare,
  canCompare,
  unitSystem = "metric",
  engineeringInputs,
  durableDesigns = EMPTY_DESIGNS,
  durableCalculations = EMPTY_CALCULATIONS,
  durableCalculationCommitOrder = EMPTY_CALCULATION_ORDER,
  onRecordIdealFspl,
  onRecordTerrain,
  onRecordItm,
  onRecordEngineeringModels,
}: ProfileTrayProps) {
  const scope = useMemo(
    () => ({
      projectId: cloudProjectId,
      userId,
      ...(terrainEvidence ? { evidence: terrainEvidence } : {}),
    }),
    [cloudProjectId, userId, terrainEvidence],
  );
  const provider = useMemo(
    () => terrainProvider ?? cogTerrainProvider(terrainSources),
    [terrainProvider, terrainSources],
  );
  const [verifiedEvidence, setVerifiedEvidence] = useState<string>();
  const context = useMemo(() => {
    try {
      return terrainLinkContext(link, sites);
    } catch {
      return undefined;
    }
  }, [link, sites]);
  const [storedTerrain, setTerrain] = useState<TerrainProfilePackage>();
  const [progress, setProgress] = useState<number>();
  const [message, setMessage] = useState<string>();
  const [cacheStatus, setCacheStatus] = useState<string>();
  const [transientItm, setTransientItm] = useState<ItmPointToPointResult>();
  const [activeView, setActiveView] = useState<ProfileView>("profile");
  const [recordingCalculation, setRecordingCalculation] = useState(false);
  const [recordingEngineering, setRecordingEngineering] = useState<string>();
  const [runningItm, setRunningItm] = useState(false);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const loadedCacheKeyRef = useRef<string | undefined | null>(null);
  const engineeringRecordingRef = useRef<string | undefined>(undefined);
  const workflowRef = useRef(new LinkTerrainWorkflowController());
  const fileRef = useRef<HTMLInputElement>(null);
  const workflowToken = useMemo(
    () =>
      context
        ? {
            projectId: `${userId}:${cloudProjectId}:${projectId}`,
            scenarioId,
            linkId: link.id,
            cacheKey: context.cacheKey,
            projectRevision,
          }
        : undefined,
    [context, link.id, projectId, projectRevision, scenarioId, cloudProjectId, userId],
  );
  const durableTerrain = useMemo(
    () => latestTerrainDesign(durableDesigns, link.id),
    [durableDesigns, link.id],
  );
  const evidenceKey = useCallback(
    (value: TerrainProfilePackage) =>
      `${userId}:${cloudProjectId}:${value.integrity.payloadSha256}`,
    [userId, cloudProjectId],
  );
  useEffect(() => {
    const value = durableTerrain?.terrain;
    if (!value?.profile.cogEvidence) return;
    const key = `${userId}:${cloudProjectId}:${value.integrity.payloadSha256}`;
    const controller = new AbortController();
    setCacheStatus("Verifying durable terrain byte evidence…");
    void replayCogEvidence(scope, value, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          setVerifiedEvidence(key);
          setCacheStatus("Durable source bytes replayed and verified");
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setCacheStatus(
            error instanceof Error ? error.message : "Terrain evidence could not be verified",
          );
      });
    return () => controller.abort();
  }, [durableTerrain, scope, cloudProjectId, userId]);
  const terrain = useMemo(() => {
    const candidate = durableTerrain?.terrain ?? storedTerrain;
    if (
      !candidate ||
      (candidate.profile.cogEvidence && verifiedEvidence !== evidenceKey(candidate))
    )
      return undefined;
    try {
      assertTerrainPackageForLink(candidate, link, sites);
      return candidate;
    } catch {
      return undefined;
    }
  }, [durableTerrain, link, sites, storedTerrain, verifiedEvidence, evidenceKey]);
  const analysisResult = useMemo(() => {
    if (!terrain?.profile.diagnostics.complete) return undefined;
    try {
      return analyzeTerrainResultForLink(terrain, link, sites);
    } catch {
      return undefined;
    }
  }, [link, sites, terrain]);
  const analysis = analysisResult?.value;
  const terrainEngineeringEvidence = useMemo<LinkTerrainEngineeringEvidence | undefined>(() => {
    if (!terrain?.profile.diagnostics.complete || !analysis) return undefined;
    const elevations = terrain.profile.samples.flatMap(({ elevationMeters }) =>
      elevationMeters === null ? [] : [elevationMeters],
    );
    if (elevations.length !== terrain.profile.samples.length) return undefined;
    const criticalPoint =
      analysis.criticalPointIndex === null
        ? undefined
        : analysis.points[analysis.criticalPointIndex];
    const source = terrain.profile.samples[0]?.source;
    const terrainAreaSquareMeters = terrain.profile.samples
      .slice(1)
      .reduce((area, sample, index) => {
        const previous = terrain.profile.samples[index];
        if (!previous || previous.elevationMeters === null || sample.elevationMeters === null)
          return area;
        return (
          area +
          ((previous.elevationMeters + sample.elevationMeters) / 2) *
            (sample.distanceMeters - previous.distanceMeters)
        );
      }, 0);
    return {
      transmitterAntennaAltitudeMetersAmsl: analysis.transmitterElevationMetersAmsl,
      receiverAntennaAltitudeMetersAmsl: analysis.receiverElevationMetersAmsl,
      meanTerrainElevationMetersAmsl: terrainAreaSquareMeters / analysis.pathDistanceMeters,
      ...(criticalPoint === undefined
        ? {}
        : {
            significantObstruction: {
              distanceFromTransmitterKilometers:
                criticalPoint.distanceFromTransmitterMeters / 1_000,
              distanceToReceiverKilometers:
                (analysis.pathDistanceMeters - criticalPoint.distanceFromTransmitterMeters) / 1_000,
              pathClearanceMeters: criticalPoint.lineOfSightClearanceMeters,
            },
          }),
      provenance: [
        {
          sourceId: `terrain-package:${terrain.profile.id}`,
          sourceType: source?.endpoint === undefined ? "import" : "remote-dataset",
          name: source?.datasetName ?? "Verified terrain profile package",
          ...(source?.serviceVersion === undefined ? {} : { version: source.serviceVersion }),
          ...(source?.endpoint === undefined ? {} : { uri: source.endpoint }),
          ...(source?.retrievedAt === undefined ? {} : { retrievedAt: source.retrievedAt }),
          checksum: terrain.integrity.payloadSha256,
          ...(source?.resolutionMeters === null || source?.resolutionMeters === undefined
            ? {}
            : { resolutionMeters: source.resolutionMeters }),
        },
      ],
    };
  }, [analysis, terrain]);
  const engineeringContext = useMemo(
    () => ({
      frequencyGigahertz: link.frequencyGhz,
      pathLengthKilometers: link.distanceMeters / 1_000,
      ...(terrainEngineeringEvidence === undefined ? {} : { terrain: terrainEngineeringEvidence }),
    }),
    [link.distanceMeters, link.frequencyGhz, terrainEngineeringEvidence],
  );
  const explicitEngineeringInputs = engineeringInputs ?? EMPTY_ENGINEERING_INPUTS;
  const engineeringResults = useMemo(
    () => buildLinkEngineeringResults(engineeringContext, explicitEngineeringInputs),
    [engineeringContext, explicitEngineeringInputs],
  );
  const engineeringAudits = useMemo(
    () =>
      buildLinkEngineeringAudits(engineeringContext, explicitEngineeringInputs, engineeringResults),
    [engineeringContext, explicitEngineeringInputs, engineeringResults],
  );
  const latestEngineeringCalculations = useMemo(
    () =>
      engineeringAudits.map(({ model }) =>
        latestRfCalculation(
          durableCalculations.filter(
            (calculation) => calculation.rfLinkId === link.id && calculation.model.id === model.id,
          ),
          durableCalculationCommitOrder,
        ),
      ),
    [engineeringAudits, durableCalculations, durableCalculationCommitOrder, link.id],
  );
  const auditableModels = useMemo<readonly EngineeringModelAudit[]>(() => {
    if (!terrain || terrain.profile.diagnostics.complete || !context) return engineeringAudits;
    return [
      ...engineeringAudits,
      {
        model: {
          id: "ntia-itm-point-to-point",
          version: ITM_SOURCE_COMMIT,
          implementation: `${ITM_MODEL_NAME}; ${ITM_IMPLEMENTATION}; ${ITM_SOURCE_REPOSITORY}`,
        },
        inputs: JSON.parse(
          JSON.stringify({
            txHeightMeters: context.antennaHeightAMetersAgl,
            rxHeightMeters: context.antennaHeightBMetersAgl,
            terrainProfile: {
              spacingMeters: terrain.profile.spacingMeters,
              elevationsMeters: terrain.profile.samples.map(({ elevationMeters }) =>
                elevationMeters === null ? null : elevationMeters,
              ),
            },
            radioClimate: "continentalTemperate",
            refractivityNUnits: 301,
            frequencyMhz: link.frequencyGhz * 1_000,
            polarization:
              link.polarization?.toLowerCase() === "horizontal" ? "horizontal" : "vertical",
            relativePermittivity: 15,
            conductivitySPerMeter: 0.005,
            variability: {
              mode: "singleMessage",
              timePercent: 50,
              locationPercent: 50,
              situationPercent: 50,
            },
          }),
        ),
        attempt: {
          status: "blocked",
          missingInputs: [
            {
              path: "inputs.terrainProfile.elevationsMeters",
              reason: "The verified terrain package contains missing elevation samples.",
              requiredBy: ["ntia-itm-point-to-point"],
            },
          ],
          warnings: [
            "The ITM WebAssembly engine was not invoked because terrain coverage is incomplete.",
          ],
        },
      },
    ];
  }, [context, engineeringAudits, link.frequencyGhz, link.polarization, terrain]);
  const latestDurableCalculation = useMemo(
    () =>
      latestRfCalculation(
        durableCalculations.filter(
          (calculation) =>
            calculation.rfLinkId === link.id && calculation.model.id === "free-space-path-loss",
        ),
        durableCalculationCommitOrder,
      ),
    [durableCalculationCommitOrder, durableCalculations, link.id],
  );
  const durableDesign = useMemo(() => {
    if (latestDurableCalculation)
      return durableDesigns.find(({ id }) => id === latestDurableCalculation.designId);
    return [...durableDesigns]
      .reverse()
      .find(({ rfLinkId, status }) => rfLinkId === link.id && status !== "superseded");
  }, [durableDesigns, latestDurableCalculation, link.id]);
  const durablePathLossDb =
    nestedNumber(latestDurableCalculation?.outputs, "pathLossDb") ??
    nestedNumber(latestDurableCalculation?.outputs, "freeSpacePathLoss", "pathLossDb");
  const durableDistanceMeters =
    nestedNumber(latestDurableCalculation?.inputs, "distanceMeters") ??
    nestedNumber(latestDurableCalculation?.outputs, "geodesic", "distanceMeters");
  const selectedLinkChangedSinceDesign = Boolean(
    latestDurableCalculation &&
      durableDesign &&
      (durableDesign.path.frequencyMHz === undefined ||
        Math.abs(durableDesign.path.frequencyMHz - link.frequencyGhz * 1_000) > 0.000_001 ||
        durableDesign.path.channelWidthMHz === undefined ||
        Math.abs(durableDesign.path.channelWidthMHz - link.channelMhz) > 0.000_001 ||
        durableDesign.path.distanceKm === undefined ||
        Math.abs(durableDesign.path.distanceKm * 1_000 - link.distanceMeters) > 0.01),
  );
  const durableDisplayStatus = selectedLinkChangedSinceDesign
    ? "stale"
    : latestDurableCalculation?.status;
  const latestItmCalculation = useMemo(
    () =>
      durableCalculations
        .filter(
          ({ rfLinkId, model }) => rfLinkId === link.id && model.id === "ntia-itm-point-to-point",
        )
        .sort(
          (left, right) =>
            (durableCalculationCommitOrder.get(left.id) ?? -1) -
              (durableCalculationCommitOrder.get(right.id) ?? -1) ||
            left.id.localeCompare(right.id),
        )
        .at(-1),
    [durableCalculationCommitOrder, durableCalculations, link.id],
  );
  const durableItmLossDb = nestedNumber(latestItmCalculation?.outputs, "basicTransmissionLossDb");

  // Profile status pill — four distinct states derived from real terrain/ledger
  // state (item 04), never a fixed "Preliminary". Worst-first, fail-closed.
  const profileStatus: { readonly severity: Severity; readonly label: string } =
    durableDisplayStatus === "failed" || latestItmCalculation?.status === "failed"
      ? { severity: "danger", label: "Couldn't calculate" }
      : durableDisplayStatus === "blocked" ||
          durableDisplayStatus === "partial" ||
          latestItmCalculation?.status === "blocked" ||
          latestItmCalculation?.status === "partial"
        ? { severity: "warn", label: "More information needed" }
        : durableDisplayStatus === "stale" || latestItmCalculation?.status === "stale"
          ? { severity: "stale", label: "Needs updating" }
          : analysis && latestDurableCalculation?.status === "complete"
            ? { severity: "ok", label: "Verified" }
            : analysis
              ? { severity: "info", label: "Terrain loaded" }
              : { severity: "neutral", label: "Preliminary" };

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = undefined;
    },
    [],
  );

  useEffect(() => {
    const cacheKey = context ? `${userId}:${cloudProjectId}:${context.cacheKey}` : undefined;
    if (loadedCacheKeyRef.current === cacheKey) return;
    loadedCacheKeyRef.current = cacheKey;
    abortRef.current?.abort();
    abortRef.current = undefined;
    setTransientItm(undefined);
    setMessage(undefined);
    setCacheStatus(undefined);
    setTerrain(undefined);
    if (!context || !workflowToken) {
      setTerrain(undefined);
      setMessage(
        "Terrain and propagation analysis require distinct endpoints at least 1 metre apart. Use Edit site to change the site coordinates.",
      );
      return;
    }
    workflowRef.current.activate(workflowToken);
    const workflow = workflowRef.current;
    const request = workflow.begin("cache");
    setCacheStatus("Checking verified terrain cache…");
    void loadTerrainProfile(scope, context.cacheKey).then(
      async (cached) => {
        if (!cached) {
          workflow.commit(request, () => setCacheStatus("No cached profile for this path"));
          return;
        }
        try {
          assertTerrainPackageForLink(cached, link, sites);
          await replayCogEvidence(scope, cached);
          if (!workflow.isCurrent(request)) return;
          setVerifiedEvidence(evidenceKey(cached));
          workflow.commit(request, () => {
            setTerrain(cached);
            setCacheStatus(
              `Loaded ${cached.profile.samples.length} verified terrain samples from this session cache.`,
            );
          });
        } catch {
          workflow.commit(request, () =>
            setCacheStatus(
              `The cached terrain profile no longer matches this path. ${provider.actionLabel} or import an updated package.`,
            ),
          );
        }
      },
      (error: unknown) =>
        workflow.commit(request, () =>
          setCacheStatus(
            error instanceof Error
              ? `Could not read the terrain cache: ${error.message}`
              : "Could not read the terrain cache.",
          ),
        ),
    );
  }, [
    context,
    workflowToken,
    link,
    sites,
    scope,
    userId,
    cloudProjectId,
    evidenceKey,
    provider.actionLabel,
  ]);

  useEffect(() => {
    const design = durableTerrain?.design;
    if (
      !design ||
      !terrain ||
      !onRecordEngineeringModels ||
      !workflowToken ||
      (design.status !== "ready" &&
        auditableModels.some(({ attempt }) => attempt.status !== "blocked"))
    )
      return;
    const pendingAudits = auditableModels.filter(
      (audit) =>
        !durableCalculations.some(
          ({ designId, model }) => designId === design.id && model.id === audit.model.id,
        ),
    );
    if (pendingAudits.length === 0) {
      if (engineeringRecordingRef.current === design.id)
        engineeringRecordingRef.current = undefined;
      return;
    }
    if (engineeringRecordingRef.current === design.id) return;
    engineeringRecordingRef.current = design.id;
    setRecordingEngineering(design.id);
    const workflow = workflowRef.current;
    workflow.activate(workflowToken);
    const request = workflow.begin("calculation");
    void Promise.resolve(onRecordEngineeringModels(design.id, pendingAudits, projectRevision))
      .then(
        (result) => {
          if (!result.ok) {
            engineeringRecordingRef.current = undefined;
            workflow.commit(request, () => setMessage(result.message));
          }
        },
        (error: unknown) => {
          engineeringRecordingRef.current = undefined;
          workflow.commit(request, () =>
            setMessage(
              `${error instanceof Error ? error.message : "Could not record the results."} Use ${provider.actionLabel} or Import package to try again.`,
            ),
          );
        },
      )
      .finally(() =>
        setRecordingEngineering((current) => (current === design.id ? undefined : current)),
      );
  }, [
    terrain,
    durableCalculations,
    durableTerrain,
    auditableModels,
    onRecordEngineeringModels,
    projectRevision,
    workflowToken,
    provider.actionLabel,
  ]);

  const acquire = async () => {
    if (!context || !workflowToken) {
      setMessage(
        "Terrain acquisition requires distinct endpoints at least 1 metre apart. Use Edit site to change the site coordinates.",
      );
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const workflow = workflowRef.current;
    workflow.activate(workflowToken);
    const request = workflow.begin("acquire");
    workflow.commit(request, () => {
      setProgress(0);
      setMessage(provider.progressMessage);
    });
    try {
      const { terrain: value, evidenceBytes } = await provider.acquire(
        scope,
        link.id,
        context.plan,
        {
          signal: controller.signal,
          onProgress: ({ completed, total }) =>
            workflow.commit(request, () => setProgress(Math.round((completed / total) * 100))),
        },
      );
      if (
        controller.signal.aborted ||
        abortRef.current !== controller ||
        !workflow.isCurrent(request)
      )
        return;
      await replayCogEvidence(scope, value, controller.signal, evidenceBytes);
      await persistTerrainProfile(scope, context.cacheKey, value, evidenceBytes, controller.signal);
      if (!workflow.isCurrent(request)) return;
      setVerifiedEvidence(evidenceKey(value));
      if (!workflow.isCurrent(request)) return;
      workflow.commit(request, () =>
        setCacheStatus(provider.cachedMessage(value.profile.samples.length)),
      );
      const recorded = onRecordTerrain
        ? await onRecordTerrain(link.id, value, request.token.projectRevision)
        : undefined;
      workflow.commit(request, () => {
        if (!onRecordTerrain) setTerrain(value);
        setMessage(recorded?.message ?? provider.cachedMessage(value.profile.samples.length));
      });
    } catch (error) {
      workflow.commit(request, () =>
        setMessage(
          error instanceof DOMException && error.name === "AbortError"
            ? "Terrain acquisition cancelled."
            : `${error instanceof Error ? error.message : "Terrain acquisition failed."} Use ${provider.actionLabel} to retry or Import package instead.`,
        ),
      );
    } finally {
      // Not gated on the workflow token: recording the profile advances the project revision,
      // which retires this request, and the Cancel control must not outlive its acquisition.
      // A newer acquisition owns `abortRef` and its own progress.
      if (abortRef.current === controller) abortRef.current = undefined;
      if (abortRef.current === undefined) setProgress(undefined);
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file || !context || !workflowToken) return;
    const workflow = workflowRef.current;
    workflow.activate(workflowToken);
    const request = workflow.begin("import");
    try {
      if (file.size > TERRAIN_PACKAGE_MAX_BYTES)
        throw new RangeError(
          "Terrain profile package exceeds the 5 MiB import limit. Select a smaller package.",
        );
      const text = await file.text();
      if (!workflow.isCurrent(request)) return;
      const value = importTerrainForLink(text, link, sites);
      await replayCogEvidence(scope, value);
      await persistTerrainProfile(scope, context.cacheKey, value);
      if (!workflow.isCurrent(request)) return;
      setVerifiedEvidence(evidenceKey(value));
      if (!workflow.isCurrent(request)) return;
      workflow.commit(request, () =>
        setCacheStatus(
          `Cached ${value.profile.samples.length} imported terrain samples with durable source evidence.`,
        ),
      );
      const recorded = onRecordTerrain
        ? await onRecordTerrain(link.id, value, request.token.projectRevision)
        : undefined;
      workflow.commit(request, () => {
        if (!onRecordTerrain) setTerrain(value);
        setMessage(
          recorded?.message ??
            `Imported and verified ${file.name}; cached with durable source evidence.`,
        );
      });
    } catch (error) {
      workflow.commit(request, () =>
        setMessage(
          `${error instanceof Error ? error.message : "Could not import terrain profile."} Select a package and use Import package to try again.`,
        ),
      );
    } finally {
      workflow.commit(request, () => {
        if (fileRef.current) fileRef.current.value = "";
      });
    }
  };

  const runItm = async () => {
    if (!terrain || !workflowToken || !durableTerrain || runningItm || recordingEngineering) return;
    setRunningItm(true);
    const workflow = workflowRef.current;
    workflow.activate(workflowToken);
    const request = workflow.begin("itm");
    workflow.commit(request, () =>
      setMessage("Running NTIA ITM in this browser with displayed planning assumptions…"),
    );
    const inputs = terrainToItmInput(terrain, link, sites);
    try {
      const result = await calculateItmPointToPoint(inputs);
      if (!workflow.isCurrent(request)) return;
      const recorded = onRecordItm
        ? await onRecordItm(
            { designId: durableTerrain.design.id, inputs, result },
            request.token.projectRevision,
          )
        : undefined;
      workflow.commit(request, () => {
        if (!onRecordItm) setTransientItm(result);
        setMessage(
          recorded?.message ??
            (result.status === "modelError"
              ? result.modelError.message
              : "Browser NTIA ITM completed."),
        );
      });
    } catch (error) {
      if (!workflow.isCurrent(request)) return;
      const structuredError =
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
          ? error
          : undefined;
      const failure: { code: string; message: string } = {
        code:
          structuredError && "code" in structuredError
            ? String(structuredError.code)
            : "ITM_BROWSER_WORKER_FAILED",
        message: `${structuredError === undefined ? "NTIA ITM failed." : String(structuredError.message)} The failed attempt was recorded; use Run ITM to try again.`,
      };
      const recorded = onRecordItm
        ? await onRecordItm(
            { designId: durableTerrain.design.id, inputs, failure },
            request.token.projectRevision,
          )
        : undefined;
      workflow.commit(request, () => setMessage(recorded?.message ?? failure.message));
    } finally {
      setRunningItm(false);
    }
  };

  const recordIdealFspl = async () => {
    if (!onRecordIdealFspl || recordingCalculation) return;
    setRecordingCalculation(true);
    setMessage("Recording an audited ideal free-space baseline…");
    try {
      const result = await onRecordIdealFspl(link.id, projectRevision);
      setMessage(result.message);
    } catch (error) {
      setMessage(
        `${error instanceof Error ? error.message : "Could not record the RF calculation."} Use Record ideal FSPL to try again.`,
      );
    } finally {
      setRecordingCalculation(false);
    }
  };

  // Automatic activation (selection follows focus), matching the scenario workbench
  // tablist: both panels are already mounted state, so there is nothing expensive to
  // defer and a keyboard user should not have to press Enter after arrowing.
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const origin = PROFILE_VIEWS.indexOf(
      event.currentTarget.id === PROFILE_TAB_IDS.engineering ? "engineering" : "profile",
    );
    let index: number;
    switch (event.key) {
      case "ArrowLeft":
        index = (origin - 1 + PROFILE_VIEWS.length) % PROFILE_VIEWS.length;
        break;
      case "ArrowRight":
        index = (origin + 1) % PROFILE_VIEWS.length;
        break;
      case "Home":
        index = 0;
        break;
      case "End":
        index = PROFILE_VIEWS.length - 1;
        break;
      default:
        return;
    }
    const next = PROFILE_VIEWS[index];
    if (next === undefined) return;
    event.preventDefault();
    setActiveView(next);
    document.getElementById(PROFILE_TAB_IDS[next])?.focus();
  };

  return (
    <section
      className={`profile-tray ${collapsed ? "is-collapsed" : ""}`}
      aria-label="Link profile and results"
    >
      <div className="profile-tabs">
        {/* The two view triggers are a WAI-ARIA tab set (same pattern as the scenario
            workbench). Only they belong inside the tablist — the status pill, Scenarios
            button and collapse toggle are not tabs and must stay outside it. */}
        <div className="profile-tabs__views" role="tablist" aria-label="Link profile views">
          <button
            id={PROFILE_TAB_IDS.profile}
            type="button"
            role="tab"
            aria-selected={activeView === "profile"}
            aria-controls={collapsed ? undefined : PROFILE_PANEL_IDS.profile}
            tabIndex={activeView === "profile" ? 0 : -1}
            className={activeView === "profile" ? "is-active" : undefined}
            onClick={() => setActiveView("profile")}
            onKeyDown={onTabKeyDown}
          >
            <Mountain size={14} /> Path profile
          </button>
          <button
            id={PROFILE_TAB_IDS.engineering}
            type="button"
            role="tab"
            aria-selected={activeView === "engineering"}
            aria-controls={collapsed ? undefined : PROFILE_PANEL_IDS.engineering}
            tabIndex={activeView === "engineering" ? 0 : -1}
            className={activeView === "engineering" ? "is-active" : undefined}
            onClick={() => setActiveView("engineering")}
            onKeyDown={onTabKeyDown}
          >
            <Activity size={14} /> Results
          </button>
        </div>
        <div className="profile-tabs__spacer" />
        <StatusPill
          status={profileStatus.severity}
          label={profileStatus.label}
          role="status"
          className="profile-status-pill"
        />
        <button type="button" onClick={onCompare} disabled={!canCompare}>
          <GitCompareArrows size={14} /> Scenarios
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onToggle}
          aria-label={collapsed ? "Show profile" : "Hide profile"}
        >
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </div>
      {!collapsed && activeView === "profile" ? (
        <div
          id={PROFILE_PANEL_IDS.profile}
          className="profile-content"
          role="tabpanel"
          aria-labelledby={PROFILE_TAB_IDS.profile}
        >
          <ProfileChart
            terrain={terrain}
            analysis={analysis}
            distanceMeters={link.distanceMeters}
            unitSystem={unitSystem}
            stale={profileStatus.severity === "stale"}
            assumptions={analysisResult?.calculation.assumptions}
          />
          <div className="profile-results">
            <div className="profile-result">
              <span>Terrain clearance</span>
              <strong>
                {analysis?.minimumLineOfSightClearanceMeters === null ||
                analysis?.minimumLineOfSightClearanceMeters === undefined
                  ? "Not calculated"
                  : `${analysis.minimumLineOfSightClearanceMeters.toFixed(1)} m`}
              </strong>
              <small>
                {analysis
                  ? analysis.lineOfSightClear
                    ? "Line of sight clear"
                    : "Terrain intersects line of sight"
                  : "Elevation data required"}
              </small>
            </div>
            <div className="profile-result">
              <span>Fresnel clearance</span>
              <strong>
                {analysis?.minimumFresnelClearanceRatio === null ||
                analysis?.minimumFresnelClearanceRatio === undefined
                  ? "Not calculated"
                  : `${(analysis.minimumFresnelClearanceRatio * 100).toFixed(0)}%`}
              </strong>
              <small>{analysis ? "4/3 Earth; 60% target" : "Terrain profile required"}</small>
            </div>
            <div className="profile-result profile-result--actions">
              {progress === undefined ? (
                <>
                  <button
                    type="button"
                    onClick={acquire}
                    disabled={!context || !provider.ready}
                    title={provider.actionTitle}
                  >
                    <Database size={12} /> {provider.actionLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={!context}
                  >
                    <Upload size={12} /> Import package
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => abortRef.current?.abort()}>
                  <Square size={11} /> Cancel {progress}%
                </button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept=".rfstudio-terrain,.json,application/json"
                className="visually-hidden"
                onChange={(event) => void importFile(event.target.files?.[0])}
                aria-label="Import terrain profile package"
              />
            </div>
            <div className="profile-result data-source">
              <CircleAlert size={13} />
              <span>
                {terrain
                  ? `${terrain.profile.providerId}; checksum verified`
                  : "Terrain: not loaded"}
                <br />
                Cache: {cacheStatus ?? "not checked"}
                <br />
                {durableItmLossDb !== undefined
                  ? `ITM loss: ${durableItmLossDb.toFixed(1)} dB${latestItmCalculation?.status === "stale" ? " · needs updating" : ""}`
                  : transientItm?.status === "success" ||
                      transientItm?.status === "successWithWarnings"
                    ? `ITM loss: ${transientItm.basicTransmissionLossDb.toFixed(1)} dB`
                    : latestItmCalculation?.status === "failed"
                      ? "ITM: failed · recorded"
                      : "ITM: not run"}
              </span>
              {terrain?.profile.diagnostics.complete &&
              durableTerrain?.design.status === "ready" &&
              getItmEngineCapability().available ? (
                <button
                  type="button"
                  className="profile-itm-button"
                  onClick={runItm}
                  disabled={runningItm || Boolean(recordingEngineering)}
                >
                  Run ITM
                </button>
              ) : null}
            </div>
            {terrain?.profile.cogEvidence ? (
              <div className="profile-result data-source" role="note">
                <strong>Source classification and datum</strong>
                <ul>
                  {terrain.profile.diagnostics.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {analysisResult ? (
              <details className="profile-result data-source">
                <summary>Terrain calculation evidence</summary>
                <strong>Assumptions</strong>
                <ul>
                  {analysisResult.calculation.assumptions.map((assumption) => (
                    <li key={assumption}>{assumption}</li>
                  ))}
                </ul>
                <strong>Warnings</strong>
                {analysisResult.warnings.length > 0 ? (
                  <ul>
                    {analysisResult.warnings.map((warning) => (
                      <li key={`${warning.code}:${warning.message}`}>
                        {warning.code}: {warning.message}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState size="inline" body="No model warnings" />
                )}
                <strong>Input provenance</strong>
                <ul>
                  {analysisResult.provenance.map((source) => (
                    <li key={`${source.sourceType}:${source.sourceId}`}>
                      {source.name} · {source.sourceType} · <code>{source.sourceId}</code>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {message ? (
              <p className="profile-message" role="status">
                {message}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {!collapsed && activeView === "engineering" ? (
        <section
          id={PROFILE_PANEL_IDS.engineering}
          className="engineering-results"
          role="tabpanel"
          aria-labelledby={PROFILE_TAB_IDS.engineering}
        >
          <div className="engineering-results__intro">
            <div>
              <strong>Review this link</strong>
              <span>See what the evidence supports and what to check next.</span>
            </div>
            <small>{link.name}</small>
          </div>
          <article className="engineering-readiness__terrain">
            <h3>Will the path clear terrain?</h3>
            <p>
              {!analysis
                ? "Not calculated. Load a complete terrain profile and verify site and antenna heights."
                : !analysis.lineOfSightClear
                  ? "Terrain intersects the direct signal path. Review the obstruction and possible antenna-height or route changes."
                  : !analysis.meetsRequiredFresnelClearance
                    ? "The direct path clears terrain, but the space around the signal path is too restricted for the clearance target. Review antenna heights and obstructions."
                    : "The loaded terrain clears the direct path and meets the clearance target under the current model assumptions."}
            </p>
            {analysis ? (
              <p>
                Based on the loaded terrain profile and current antenna heights, using a 4/3 Earth
                model and a 60% Fresnel clearance target. This does not verify unrecorded trees or
                buildings.
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setActiveView("profile");
                document.getElementById(PROFILE_TAB_IDS.profile)?.focus();
              }}
            >
              Review terrain profile
            </button>
          </article>
          <article className="durable-engineering-record" aria-label="Recorded RF calculation">
            <header>
              <div>
                <strong>What signal level should we expect?</strong>
                <span>
                  The recorded baseline below estimates signal loss in an ideal unobstructed path.
                  It is not a received signal level. Review the selected radios, antennas and other
                  losses in the PTP design review before judging signal strength.
                </span>
              </div>
              {onRecordIdealFspl ? (
                <button
                  type="button"
                  onClick={() => void recordIdealFspl()}
                  disabled={recordingCalculation}
                >
                  {recordingCalculation ? "Recording…" : "Record signal-loss baseline"}
                </button>
              ) : null}
            </header>
            {latestDurableCalculation ? (
              <div
                className={`durable-engineering-record__result durable-engineering-record__result--${durableDisplayStatus}`}
              >
                <div>
                  <span>Recorded path loss</span>
                  <strong>
                    {durablePathLossDb === undefined
                      ? "No output"
                      : `${durablePathLossDb.toFixed(2)} dB${durableDisplayStatus === "stale" ? " · needs updating" : ""}`}
                  </strong>
                  <small>
                    {durableDistanceMeters === undefined
                      ? "Distance unavailable"
                      : `${(durableDistanceMeters / 1_000).toFixed(3)} km`}
                  </small>
                  <span>{resultStatusLabel(durableDisplayStatus ?? "unknown")}</span>
                </div>
                <details>
                  <summary>Baseline engineering details</summary>
                  <dl>
                    <div>
                      <dt>Status</dt>
                      <dd>{resultStatusLabel(durableDisplayStatus ?? "unknown")}</dd>
                    </div>
                    <div>
                      <dt>Model</dt>
                      <dd>
                        {latestDurableCalculation.model.id} {latestDurableCalculation.model.version}
                      </dd>
                    </div>
                    <div>
                      <dt>Design</dt>
                      <dd>
                        {durableDesign?.name ?? latestDurableCalculation.designId} · revision{" "}
                        {latestDurableCalculation.designRevision}
                      </dd>
                    </div>
                    <div>
                      <dt>Input checksum</dt>
                      <dd>
                        <code>{latestDurableCalculation.inputChecksum}</code>
                      </dd>
                    </div>
                  </dl>
                </details>
                {(latestDurableCalculation.status === "blocked" ||
                  latestDurableCalculation.status === "partial") &&
                latestDurableCalculation.missingInputs.length > 0 ? (
                  <div className="durable-engineering-record__alert" role="alert">
                    <strong>More information needed</strong>
                    <ul>
                      {latestDurableCalculation.missingInputs.map((input) => (
                        <li key={`${input.path}:${input.reason}`}>
                          {missingCalculationInputMessage(input.path)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {latestDurableCalculation.status === "failed" &&
                latestDurableCalculation.failure ? (
                  <div className="durable-engineering-record__alert" role="alert">
                    <strong>Results couldn't be calculated</strong>
                    <span>{CALCULATION_FAILED_MESSAGE}</span>
                    <details>
                      <summary>Technical details</summary>
                      <p>
                        <code>{latestDurableCalculation.failure.code}</code>:{" "}
                        {redactDiagnosticText(latestDurableCalculation.failure.message)}
                      </p>
                    </details>
                  </div>
                ) : null}
                {durableDisplayStatus === "stale" ? (
                  <div className="durable-engineering-record__alert" role="alert">
                    <strong>Results need updating</strong>
                    <span>
                      The link changed after these results were calculated. Recalculate them.
                    </span>
                  </div>
                ) : null}
                {latestDurableCalculation.warnings.length > 0 ? (
                  <details>
                    <summary>
                      {latestDurableCalculation.warnings.length} model limitation(s)
                    </summary>
                    <ul>
                      {latestDurableCalculation.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </div>
            ) : (
              <EmptyState
                size="inline"
                body="Not calculated. Record the ideal signal-loss baseline to save a reviewable starting point. It does not include terrain, trees, buildings, weather, service availability or capacity."
              />
            )}
          </article>
          {message ? (
            <p className="engineering-message" role="status">
              {message}
            </p>
          ) : null}
          <EngineeringReadiness
            results={engineeringResults}
            savedStatuses={Object.fromEntries(
              engineeringResults.map((result, index) => [
                result.id,
                latestEngineeringCalculations[index]?.status,
              ]),
            )}
          />
          <details className="engineering-details">
            <summary>Engineering details</summary>
            <p>No climate, clutter, or terrain applicability facts are inferred.</p>
            <div className="engineering-results__grid">
              {engineeringResults.map((result, index) => {
                const durableResult = latestEngineeringCalculations[index];
                const displayStatus =
                  durableResult?.status === "failed"
                    ? "failed"
                    : durableResult?.status === "stale"
                      ? "stale"
                      : durableResult?.status === "blocked" || durableResult?.status === "partial"
                        ? durableResult.status
                        : result.status;
                const savedResultUnavailable =
                  displayStatus === "failed" ||
                  displayStatus === "stale" ||
                  displayStatus === "blocked" ||
                  displayStatus === "partial";
                return (
                  <article
                    key={result.id}
                    className={`engineering-result engineering-result--${displayStatus}`}
                  >
                    <header>
                      <span>{result.title}</span>
                      <div className="engineering-result__meta">
                        <em>{resultStatusLabel(displayStatus)}</em>
                        <a href={result.sourceUri} target="_blank" rel="noreferrer">
                          {result.recommendation}
                        </a>
                      </div>
                    </header>
                    <strong>
                      {savedResultUnavailable ? "No current result" : result.primaryValue}
                    </strong>
                    <p>{result.explanation}</p>
                    {displayStatus === "failed" ? (
                      <div role="alert">
                        <p>Last saved attempt failed. {CALCULATION_FAILED_MESSAGE}</p>
                        {durableResult?.failure ? (
                          <p>
                            <code>{durableResult.failure.code}</code>:{" "}
                            {redactDiagnosticText(durableResult.failure.message)}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {displayStatus === "blocked" || displayStatus === "partial" ? (
                      <div role="alert">
                        <p>
                          The last saved run is incomplete. Supply its missing evidence and record a
                          new calculation.
                        </p>
                        <ul>
                          {durableResult?.missingInputs.map((input) => (
                            <li key={`${input.path}:${input.reason}`}>
                              {missingCalculationInputMessage(input.path)} <code>{input.path}</code>
                              : {redactDiagnosticText(input.reason)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {displayStatus === "stale" ? (
                      <p role="alert">
                        The link changed after these results were calculated. Recalculate them.
                      </p>
                    ) : null}
                    {result.requiredInputs.length > 0 ? (
                      <details open>
                        <summary>
                          {result.requiredInputs.length}{" "}
                          {result.requiredInputs.length === 1 ? "detail" : "details"} needed
                        </summary>
                        <ul>
                          {result.requiredInputs.map((input) => (
                            <li key={input.field}>
                              {missingCalculationInputMessage(`inputs.${input.field}`)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                    {result.warnings[0] ? (
                      <small title={result.warnings.map(calculationWarningMessage).join("\n")}>
                        {calculationWarningMessage(result.warnings[0])}
                        {result.warnings.length > 1 ? ` (+${result.warnings.length - 1} more)` : ""}
                      </small>
                    ) : null}
                    {result.assumptions.length > 0 ? (
                      <details>
                        <summary>{result.assumptions.length} model assumption(s)</summary>
                        <ul>
                          {result.assumptions.map((assumption) => (
                            <li key={assumption}>{assumption}</li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                    {result.provenance.length > 0 ? (
                      <details>
                        <summary>{result.provenance.length} input source(s)</summary>
                        <ul>
                          {result.provenance.map((source) => (
                            <li key={`${source.sourceType}:${source.sourceId}`}>
                              {source.name} · {source.sourceType} · <code>{source.sourceId}</code>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </details>
        </section>
      ) : null}
    </section>
  );
}
