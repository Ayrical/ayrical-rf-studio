import {
  DEFAULT_IMPORT_LIMITS,
  type ImportFieldMapping,
  type ImportFormat,
  type ImportInspection,
  type ImportPreview,
  type ImportSource,
  inspectImport,
  isLppSource,
  type KmlMigrationPreview,
  kmlLinksImportPreview,
  kmlSitesImportPreview,
  type LppMigrationPreview,
  lppLinksImportPreview,
  lppSitesImportPreview,
  previewImport,
  previewKmlMigration,
  previewLppMigration,
} from "@ayrical-rf/import-core";
import { type ImportApplication, importLinkResolutions } from "@ayrical-rf/import-project";
import type { ProjectState } from "@ayrical-rf/project-core";
import { AlertTriangle, CheckCircle2, FileSearch, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { planPartialAccept } from "../domain/importPartialAccept";
import {
  clearImportSession,
  type ImportSessionSnapshot,
  importSessionKey,
  loadImportSession,
  saveImportSession,
  snapshotIsResumable,
} from "../domain/importSession";
import { projectImportIssues } from "../domain/importWorkflow";
import { useFocusTrap } from "./useFocusTrap";

type RecordKind = ImportFieldMapping["kind"];
type MigrationPass = "places" | "subscriber-places" | "links";

const SUBSCRIBER_SITE_MAPPING = {
  kind: "site",
  name: "subscriber_places.attrs.name",
} as const;

interface MappingState {
  kind: RecordKind;
  externalKey: string;
  name: string;
  latitude: string;
  longitude: string;
  address: string;
  description: string;
  siteExternalKey: string;
  vendor: string;
  model: string;
  serialNumber: string;
  ipAddress: string;
  prefixLength: string;
  deviceExternalKey: string;
  interfaceName: string;
}

export interface ImportApplyResponse {
  ok: boolean;
  message: string;
  transactionId?: string;
}

interface ImportPanelProps {
  open: boolean;
  revision: number;
  projectState: ProjectState;
  activeScenarioId: string;
  onClose: () => void;
  onApply: (
    preview: ImportPreview,
    reason: string,
    expectedRevision: number,
    application: ImportApplication,
    scenarioId: string,
  ) => Promise<ImportApplyResponse>;
}

const DEVICE_ROLES = ["radio", "router", "switch", "firewall", "server", "power", "other"] as const;
const ADDRESS_ROLES = ["primary", "secondary", "management", "loopback", "other"] as const;
const INTERFACE_KINDS = ["ethernet", "fiber", "wireless", "loopback", "tunnel", "other"] as const;

const EMPTY_MAPPING: MappingState = {
  kind: "site",
  externalKey: "",
  name: "",
  latitude: "",
  longitude: "",
  address: "",
  description: "",
  siteExternalKey: "",
  vendor: "",
  model: "",
  serialNumber: "",
  ipAddress: "",
  prefixLength: "",
  deviceExternalKey: "",
  interfaceName: "",
};

const FIELD_GUESSES = {
  externalKey: ["id", "site_id", "siteid", "external_id", "externalid"],
  name: ["name", "site_name", "sitename", "title"],
  latitude: ["latitude", "lat", "y"],
  longitude: ["longitude", "lon", "lng", "x"],
  address: ["address", "street_address", "location"],
  description: ["description", "notes", "note"],
} as const;

function guessedField(fields: readonly string[], candidates: readonly string[]): string {
  const byLowerCase = new Map(fields.map((field) => [field.toLowerCase(), field]));
  for (const candidate of candidates) {
    const match = byLowerCase.get(candidate);
    if (match) return match;
  }
  return "";
}

function guessedMapping(fields: readonly string[]): MappingState {
  return {
    ...EMPTY_MAPPING,
    externalKey: guessedField(fields, FIELD_GUESSES.externalKey),
    name: guessedField(fields, FIELD_GUESSES.name),
    latitude: guessedField(fields, FIELD_GUESSES.latitude),
    longitude: guessedField(fields, FIELD_GUESSES.longitude),
    address: guessedField(fields, FIELD_GUESSES.address),
    description: guessedField(fields, FIELD_GUESSES.description),
  };
}

function optionalField(value: string): string | undefined {
  return value || undefined;
}

/** File sizes the way a person reads them. Bytes are the machine's unit, not the planner's. */
function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function followOnReason(current: string, suffix: string): string {
  const base = current.trimEnd();
  const ending = ` — ${suffix}`;
  return base.endsWith(ending) ? base : `${base}${ending}`;
}

function sourceContentNotImportedCount(
  diagnostics: ImportPreview["diagnostics"],
  field: string,
): number {
  const diagnostic = diagnostics.find(
    ({ code, field: diagnosticField }) =>
      code === "SOURCE_CONTENT_NOT_IMPORTED" && diagnosticField === field,
  );
  const count = diagnostic?.message.match(/:\s*(\d+)\s+rows?/u)?.[1];
  return count ? Number.parseInt(count, 10) : 0;
}

function toMapping(state: MappingState): ImportFieldMapping {
  if (state.kind === "site")
    return {
      kind: "site",
      name: state.name,
      ...(optionalField(state.externalKey) ? { externalKey: state.externalKey } : {}),
      ...(optionalField(state.latitude) ? { latitude: state.latitude } : {}),
      ...(optionalField(state.longitude) ? { longitude: state.longitude } : {}),
      ...(optionalField(state.address) ? { address: state.address } : {}),
      ...(optionalField(state.description) ? { description: state.description } : {}),
    };
  if (state.kind === "device")
    return {
      kind: "device",
      name: state.name,
      ...(optionalField(state.externalKey) ? { externalKey: state.externalKey } : {}),
      ...(optionalField(state.siteExternalKey) ? { siteExternalKey: state.siteExternalKey } : {}),
      ...(optionalField(state.vendor) ? { vendor: state.vendor } : {}),
      ...(optionalField(state.model) ? { model: state.model } : {}),
      ...(optionalField(state.serialNumber) ? { serialNumber: state.serialNumber } : {}),
    };
  return {
    kind: "ip",
    address: state.ipAddress,
    ...(optionalField(state.externalKey) ? { externalKey: state.externalKey } : {}),
    ...(optionalField(state.prefixLength) ? { prefixLength: state.prefixLength } : {}),
    ...(optionalField(state.deviceExternalKey)
      ? { deviceExternalKey: state.deviceExternalKey }
      : {}),
    ...(optionalField(state.interfaceName) ? { interfaceName: state.interfaceName } : {}),
  };
}

function detectFormat(file: File, source: ImportSource): ImportFormat | undefined {
  const name = file.name.toLowerCase();
  if (isLppSource(source) || name.endsWith(".lpp")) return "lpp";
  if (name.endsWith(".kml") || file.type === "application/vnd.google-earth.kml+xml") return "kml";
  if (name.endsWith(".kmz") || file.type === "application/vnd.google-earth.kmz") return "kmz";
  if (name.endsWith(".csv") || file.type === "text/csv") return "csv";
  if (
    name.endsWith(".geojson") ||
    file.type === "application/geo+json" ||
    file.type === "application/vnd.geo+json"
  )
    return "geojson";
  return undefined;
}

async function verifyLppEvidence(
  source: ImportSource | undefined,
  migration: LppMigrationPreview | undefined,
  preview: ImportPreview | undefined,
): Promise<boolean> {
  if (!source || !migration || !preview || preview.format !== "lpp") return false;
  const refreshedMigration = await previewLppMigration(source);
  const refreshedPreview = lppSitesImportPreview(refreshedMigration);
  return (
    refreshedMigration.source.sha256 === migration.source.sha256 &&
    refreshedPreview.source.sha256 === preview.source.sha256
  );
}

interface VerifiedKmlEvidence {
  readonly migration: KmlMigrationPreview;
  readonly preview: ImportPreview;
}

function verifyKmlEvidence(
  source: ImportSource | undefined,
  format: ImportFormat | undefined,
  migration: KmlMigrationPreview | undefined,
  preview: ImportPreview | undefined,
): VerifiedKmlEvidence | undefined {
  if (
    !source ||
    (format !== "kml" && format !== "kmz") ||
    (migration !== undefined && migration.format !== format) ||
    (preview !== undefined && preview.format !== format)
  )
    return undefined;
  const refreshedMigration = previewKmlMigration(source, format);
  const refreshedPreview = kmlSitesImportPreview(refreshedMigration);
  if (
    (migration !== undefined && refreshedMigration.source.sha256 !== migration.source.sha256) ||
    (preview !== undefined && refreshedPreview.source.sha256 !== preview.source.sha256)
  )
    return undefined;
  return { migration: refreshedMigration, preview: refreshedPreview };
}

interface FieldSelectProps {
  fields: readonly string[];
  id: string;
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
}

function FieldSelect({ fields, id, label, required = false, value, onChange }: FieldSelectProps) {
  return (
    <label className="import-field" htmlFor={id}>
      <span>
        {label} {required ? <strong aria-hidden="true">*</strong> : null}
      </span>
      <select
        id={id}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{required ? "Choose a column" : "Not mapped"}</option>
        {fields.map((field) => (
          <option key={field} value={field}>
            {field}
          </option>
        ))}
      </select>
    </label>
  );
}

interface MappingFieldsProps {
  fields: readonly string[];
  mapping: MappingState;
  prefix: string;
  onChange: (field: keyof MappingState, value: string) => void;
}

function MappingFields({ fields, mapping, prefix, onChange }: MappingFieldsProps) {
  if (mapping.kind === "ip")
    return (
      <div className="import-mapping-grid">
        <FieldSelect
          fields={fields}
          id={`${prefix}-ip`}
          label="IP address"
          required
          value={mapping.ipAddress}
          onChange={(value) => onChange("ipAddress", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-external-id`}
          label="External ID"
          value={mapping.externalKey}
          onChange={(value) => onChange("externalKey", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-prefix`}
          label="Prefix length"
          value={mapping.prefixLength}
          onChange={(value) => onChange("prefixLength", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-device-id`}
          label="Device external ID"
          value={mapping.deviceExternalKey}
          onChange={(value) => onChange("deviceExternalKey", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-interface`}
          label="Interface name"
          value={mapping.interfaceName}
          onChange={(value) => onChange("interfaceName", value)}
        />
      </div>
    );
  if (mapping.kind === "device")
    return (
      <div className="import-mapping-grid">
        <FieldSelect
          fields={fields}
          id={`${prefix}-name`}
          label="Device name"
          required
          value={mapping.name}
          onChange={(value) => onChange("name", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-external-id`}
          label="External ID"
          value={mapping.externalKey}
          onChange={(value) => onChange("externalKey", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-site-id`}
          label="Site external ID"
          value={mapping.siteExternalKey}
          onChange={(value) => onChange("siteExternalKey", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-vendor`}
          label="Vendor"
          value={mapping.vendor}
          onChange={(value) => onChange("vendor", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-model`}
          label="Model"
          value={mapping.model}
          onChange={(value) => onChange("model", value)}
        />
        <FieldSelect
          fields={fields}
          id={`${prefix}-serial`}
          label="Serial number"
          value={mapping.serialNumber}
          onChange={(value) => onChange("serialNumber", value)}
        />
      </div>
    );
  return (
    <div className="import-mapping-grid">
      <FieldSelect
        fields={fields}
        id={`${prefix}-name`}
        label="Site name"
        required
        value={mapping.name}
        onChange={(value) => onChange("name", value)}
      />
      <FieldSelect
        fields={fields}
        id={`${prefix}-external-id`}
        label="External ID"
        value={mapping.externalKey}
        onChange={(value) => onChange("externalKey", value)}
      />
      <FieldSelect
        fields={fields}
        id={`${prefix}-latitude`}
        label="Latitude"
        value={mapping.latitude}
        onChange={(value) => onChange("latitude", value)}
      />
      <FieldSelect
        fields={fields}
        id={`${prefix}-longitude`}
        label="Longitude"
        value={mapping.longitude}
        onChange={(value) => onChange("longitude", value)}
      />
      <FieldSelect
        fields={fields}
        id={`${prefix}-address`}
        label="Address"
        value={mapping.address}
        onChange={(value) => onChange("address", value)}
      />
      <FieldSelect
        fields={fields}
        id={`${prefix}-description`}
        label="Description"
        value={mapping.description}
        onChange={(value) => onChange("description", value)}
      />
    </div>
  );
}

export function ImportPanel({
  open,
  revision,
  projectState,
  activeScenarioId,
  onClose,
  onApply,
}: ImportPanelProps) {
  const id = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const selectionGenerationRef = useRef(0);
  // Session-scoped resume: a closed wizard's state survives so reopening restores it.
  const [sessionKey] = useState(() => importSessionKey(projectState.project.id, activeScenarioId));
  const [restored] = useState(() => loadImportSession(sessionKey));
  const [restoredKmlEvidence] = useState(() =>
    restored?.format === "kml" || restored?.format === "kmz"
      ? verifyKmlEvidence(restored.source, restored.format, restored.kmlMigration, restored.preview)
      : undefined,
  );
  const restoredKmlEvidenceInvalid =
    (restored?.format === "kml" || restored?.format === "kmz") &&
    snapshotIsResumable(restored) &&
    !restoredKmlEvidence;
  const [fileName, setFileName] = useState(() => restored?.fileName ?? "");
  const [format, setFormat] = useState<ImportFormat | undefined>(() => restored?.format);
  const [source, setSource] = useState<ImportSource | undefined>(() => restored?.source);
  const [inspection, setInspection] = useState<ImportInspection | undefined>(
    () => restored?.inspection,
  );
  const [kmlMigration, setKmlMigration] = useState<KmlMigrationPreview | undefined>(
    () => restoredKmlEvidence?.migration,
  );
  const [lppMigration, setLppMigration] = useState<LppMigrationPreview | undefined>(
    () => restored?.lppMigration,
  );
  const [mapping, setMapping] = useState<MappingState>(
    () => (restored?.mapping as MappingState | undefined) ?? EMPTY_MAPPING,
  );
  const [preview, setPreview] = useState<ImportPreview | undefined>(() =>
    restored?.format === "kml" || restored?.format === "kmz"
      ? restoredKmlEvidence?.preview
      : restored?.preview,
  );
  const [previewRevision, setPreviewRevision] = useState<number | undefined>(
    () => restored?.previewRevision,
  );
  const [previewScenarioId, setPreviewScenarioId] = useState<string | undefined>(
    () => restored?.previewScenarioId,
  );
  const [reason, setReason] = useState(() => restored?.reason ?? "");
  const [message, setMessage] = useState<string | undefined>(() =>
    restoredKmlEvidenceInvalid
      ? "This KML/KMZ file no longer matches what was checked earlier. Choose the file again before applying."
      : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [parentIds, setParentIds] = useState<Record<string, string>>(
    () => restored?.parentIds ?? {},
  );
  const [deviceRole, setDeviceRole] = useState<(typeof DEVICE_ROLES)[number]>(
    () => (restored?.deviceRole as (typeof DEVICE_ROLES)[number] | undefined) ?? "other",
  );
  const [addressRole, setAddressRole] = useState<(typeof ADDRESS_ROLES)[number]>(
    () => (restored?.addressRole as (typeof ADDRESS_ROLES)[number] | undefined) ?? "other",
  );
  const [missingInterfaceKind, setMissingInterfaceKind] = useState<
    "" | (typeof INTERFACE_KINDS)[number]
  >(
    () =>
      (restored?.missingInterfaceKind as (typeof INTERFACE_KINDS)[number] | "" | undefined) ?? "",
  );
  const [resumed, setResumed] = useState(() => snapshotIsResumable(restored));
  const [appliedPasses, setAppliedPasses] = useState<ReadonlySet<MigrationPass>>(() => new Set());
  const [successfulScenarioId, setSuccessfulScenarioId] = useState<string>();
  // Record indexes the user has consciously excluded so the good rows can apply (item 17). Not
  // persisted across a resume: exclusions are re-confirmed against the freshly restored preview
  // rather than silently reapplied.
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(() => new Set());

  // Mirror the live wizard state so the Escape handler (bound once) can persist the
  // latest snapshot without stale closures.
  const snapshotRef = useRef<ImportSessionSnapshot>(undefined);
  snapshotRef.current = {
    fileName,
    format,
    source,
    inspection,
    kmlMigration,
    lppMigration,
    mapping,
    preview,
    previewRevision,
    previewScenarioId,
    reason,
    parentIds,
    deviceRole,
    addressRole,
    missingInterfaceKind,
  };
  const { containerRef: panelRef } = useFocusTrap<HTMLElement>({
    active: open,
    onEscape: () => {
      if (pendingRef.current) return;
      // Escape is an accidental-dismiss affordance, so it preserves the draft for resume rather
      // than destroying a multi-step mapping.
      if (snapshotRef.current) saveImportSession(sessionKey, snapshotRef.current);
      onClose();
    },
  });

  useEffect(() => {
    if (!preview || previewScenarioId === activeScenarioId) return;
    setPreview(undefined);
    setPreviewRevision(undefined);
    setPreviewScenarioId(undefined);
    setMessage("The active scenario changed. Preview the file again before applying it.");
  }, [activeScenarioId, preview, previewScenarioId]);

  if (!open) return null;

  const reset = () => {
    setFileName("");
    setFormat(undefined);
    setSource(undefined);
    setInspection(undefined);
    setKmlMigration(undefined);
    setLppMigration(undefined);
    setMapping(EMPTY_MAPPING);
    setPreview(undefined);
    setPreviewRevision(undefined);
    setPreviewScenarioId(undefined);
    setReason("");
    setMessage(undefined);
    setBusy(false);
    setParentIds({});
    setDeviceRole("other");
    setAddressRole("other");
    setMissingInterfaceKind("");
    setResumed(false);
    setAppliedPasses(new Set());
    setSuccessfulScenarioId(undefined);
    setExcluded(new Set());
  };
  const cancel = () => {
    if (pendingRef.current) return;
    // Explicit Cancel discards the draft; Escape (above) preserves it.
    clearImportSession(sessionKey);
    reset();
    onClose();
  };
  const discardDraft = () => {
    if (pendingRef.current) return;
    clearImportSession(sessionKey);
    reset();
  };
  const changeMapping = (field: keyof MappingState, value: string) => {
    setMapping((current) => ({ ...current, [field]: value }));
    setPreview(undefined);
    setPreviewScenarioId(undefined);
    setMessage(undefined);
    setExcluded(new Set());
  };
  const chooseFile = async (file: File | undefined) => {
    const selectionGeneration = ++selectionGenerationRef.current;
    reset();
    if (!file) return;
    if (file.size > DEFAULT_IMPORT_LIMITS.maxBytes) {
      setMessage(
        `${file.name} is ${megabytes(file.size)}. The limit is ${megabytes(DEFAULT_IMPORT_LIMITS.maxBytes)} — choose a smaller file, or split it up.`,
      );
      return;
    }
    setBusy(true);
    try {
      const selectedSource: ImportSource = {
        bytes: new Uint8Array(await file.arrayBuffer()),
        fileName: file.name,
      };
      if (selectionGeneration !== selectionGenerationRef.current) return;
      const selectedFormat = detectFormat(file, selectedSource);
      if (!selectedFormat) {
        setMessage(
          "That file type is not supported. Choose a .csv, .geojson, .kml, .kmz, or .lpp file.",
        );
        return;
      }
      if (selectedFormat === "lpp") {
        const migration = await previewLppMigration(selectedSource);
        const next = lppSitesImportPreview(migration);
        if (selectionGeneration !== selectionGenerationRef.current) return;
        setFileName(file.name);
        setFormat("lpp");
        setSource(selectedSource);
        setLppMigration(migration);
        setMapping(EMPTY_MAPPING);
        setPreview(next);
        setPreviewRevision(revision);
        setPreviewScenarioId(activeScenarioId);
        setReason(`Migrate ${file.name}`);
        setMessage(
          migration.accepted
            ? `Read ${plural(migration.places.length, "place")} and ${plural(migration.links.length, "link")} from this file. Check the sites below, then apply them${migration.links.length > 0 ? "; you can bring in the links straight after" : ""}.`
            : "This LPP file could not be read. The problems are listed below.",
        );
        return;
      }
      if (selectedFormat === "kml" || selectedFormat === "kmz") {
        const migration = previewKmlMigration(selectedSource, selectedFormat);
        const next = kmlSitesImportPreview(migration);
        setFileName(file.name);
        setFormat(selectedFormat);
        setSource(selectedSource);
        setKmlMigration(migration);
        setMapping(EMPTY_MAPPING);
        setPreview(next);
        setPreviewRevision(revision);
        setPreviewScenarioId(activeScenarioId);
        setReason(`Migrate ${file.name}`);
        setMessage(
          migration.accepted
            ? `Read ${plural(migration.points.length, "point placemark")} and ${plural(migration.links.length, "line placemark")} from this file. Check the sites below, then apply them${migration.links.length > 0 ? "; you can bring in the lines straight after" : ""}.`
            : `This ${selectedFormat === "kmz" ? "KMZ" : "KML"} file could not be read. The problems are listed below.`,
        );
        return;
      }
      const selectedInspection = inspectImport(selectedSource, selectedFormat);
      setFileName(file.name);
      setFormat(selectedFormat);
      setSource(selectedSource);
      setInspection(selectedInspection);
      setMapping(guessedMapping(selectedInspection.detectedFields));
      setReason(`Import ${file.name}`);
      if (!selectedInspection.accepted)
        setMessage("This file could not be read. The problems are listed below.");
    } catch (error) {
      if (selectionGeneration !== selectionGenerationRef.current) return;
      setMessage(
        `${error instanceof Error ? error.message : "Could not read the selected file."} Choose the file again, or pick a different one.`,
      );
    } finally {
      if (selectionGeneration === selectionGenerationRef.current) setBusy(false);
    }
  };
  const createPreview = () => {
    if (!source || !format || !inspection?.accepted) return;
    if (format === "kml" || format === "kmz" || format === "lpp") return;
    try {
      const next = previewImport(source, format, { mapping: toMapping(mapping) });
      const parentKeys = [
        ...new Set(
          next.records.flatMap((record) =>
            record.kind === "device"
              ? record.siteExternalKey
                ? [record.siteExternalKey]
                : []
              : record.kind === "ip" && record.deviceExternalKey
                ? [record.deviceExternalKey]
                : [],
          ),
        ),
      ];
      const availableIds = new Set(
        next.mapping.kind === "device"
          ? projectState.sites
              .filter(({ scenarioId }) => scenarioId === activeScenarioId)
              .map(({ id }) => id)
          : projectState.devices
              .filter(({ scenarioId }) => scenarioId === activeScenarioId)
              .map(({ id }) => id),
      );
      setParentIds(
        Object.fromEntries(parentKeys.map((key) => [key, availableIds.has(key) ? key : ""])),
      );
      setPreview(next);
      setPreviewRevision(revision);
      setPreviewScenarioId(activeScenarioId);
      setExcluded(new Set());
      setMessage(
        next.accepted
          ? `Previewed ${plural(next.statistics.acceptedRecords, "record")}. Nothing has changed yet.`
          : "That mapping does not work yet. The problems are listed below.",
      );
    } catch (error) {
      setPreview(undefined);
      setPreviewScenarioId(undefined);
      setMessage(
        `${error instanceof Error ? error.message : "Could not create the preview."} Check the columns you picked and try again.`,
      );
    }
  };
  const previewFollowOn = (next: ImportPreview, suffix: string, summary: string) => {
    setPreview(next);
    setPreviewRevision(revision);
    setPreviewScenarioId(activeScenarioId);
    setReason((current) => followOnReason(current, suffix));
    setExcluded(new Set());
    setMessage(summary);
  };
  const previewLinks = () => {
    if (format === "lpp" && lppMigration) {
      const next = lppLinksImportPreview(lppMigration);
      previewFollowOn(
        next,
        "links",
        `Previewed ${plural(next.statistics.acceptedRecords, "LINKPlanner link")}. Check the end sites and RF values below before applying.`,
      );
      return;
    }
    if ((format === "kml" || format === "kmz") && kmlMigration) {
      const next = kmlLinksImportPreview(kmlMigration);
      previewFollowOn(
        next,
        "links",
        `Previewed ${plural(next.statistics.acceptedRecords, "KML link")}. Check the end sites and RF values below before applying.`,
      );
    }
  };
  const previewSubscriberPlaces = () => {
    if (!lppMigration) return;
    const next = lppSitesImportPreview(lppMigration, SUBSCRIBER_SITE_MAPPING);
    previewFollowOn(
      next,
      "subscriber places",
      `Previewed ${plural(next.statistics.acceptedRecords, "subscriber location")} as sites.`,
    );
  };
  const errorDiagnostics = preview?.diagnostics ?? inspection?.diagnostics ?? [];
  // The audited partial-accept plan (item 17): failing rows, blocker chips, and the derived preview
  // whose applied set reflects the user's conscious exclusions. Gating uses this derived preview so
  // an excluded colliding/duplicate row is genuinely removed before the create-only path runs.
  const plan = preview ? planPartialAccept(preview, excluded) : undefined;
  const applyPreview = plan?.derivedPreview ?? preview;
  const hasExclusions = (plan?.excludedRows.length ?? 0) > 0;
  const hasCoordinates =
    applyPreview?.records.every(
      (record) =>
        record.kind !== "site" ||
        (record.latitudeDegrees !== undefined && record.longitudeDegrees !== undefined),
    ) ?? false;
  const applicationExclusions =
    hasExclusions && plan
      ? { exclusions: plan.excludedRows.map(({ recordIndex }) => ({ recordIndex })) }
      : {};
  const application: ImportApplication =
    preview?.mapping.kind === "link"
      ? { kind: "link", linkKind: "ptp", ...applicationExclusions }
      : preview?.mapping.kind === "device"
        ? { kind: "device", role: deviceRole, parentIds, ...applicationExclusions }
        : preview?.mapping.kind === "ip"
          ? {
              kind: "ip",
              role: addressRole,
              parentIds,
              ...(missingInterfaceKind ? { createMissingInterfaceAs: missingInterfaceKind } : {}),
              ...applicationExclusions,
            }
          : { kind: "site", ...applicationExclusions };
  const scenarioId = previewScenarioId ?? activeScenarioId;
  // Application issues (create-only collisions, missing parents) are evaluated on the applied set,
  // but only once row blockers are cleared: before that the derived preview still carries the
  // rejected rows' error diagnostics, which would surface as a spurious "error diagnostics" issue
  // rather than a real collision. Row blockers are resolved first; then collisions appear honestly.
  const applicationIssues =
    applyPreview && (plan?.clearedOfRowBlockers ?? true)
      ? projectImportIssues(applyPreview, projectState, scenarioId, application)
      : [];
  const siteCoordinateBlocked = applyPreview?.mapping.kind === "site" && !hasCoordinates;
  // How many discrete problems the user must still resolve before an atomic apply is possible.
  const blockerCount =
    (plan?.outstandingRows.length ?? 0) +
    (plan?.hasUnresolvableError ? 1 : 0) +
    (siteCoordinateBlocked ? 1 : 0) +
    applicationIssues.length;
  const previewKind = preview?.mapping.kind ?? mapping.kind;
  // KML, KMZ and LPP never show the field-mapping step, so the preview is step 2 for them. The
  // numbers a user reads have to run 1, 2, 3 — never jump from 1 straight to 3.
  const previewStepNumber = inspection?.accepted ? 3 : 2;
  const applyLabel = hasExclusions
    ? `Apply ${plan?.appliedRecordCount ?? 0} of ${plan?.candidateRecordCount ?? 0} rows`
    : previewKind === "link"
      ? "Apply links"
      : previewKind === "site"
        ? "Apply sites"
        : previewKind === "device"
          ? "Apply devices"
          : "Apply IP addresses";
  const clean =
    preview?.accepted === true &&
    !!applyPreview &&
    applyPreview.records.length > 0 &&
    (applyPreview.mapping.kind !== "site" || hasCoordinates) &&
    (plan?.clearedOfRowBlockers ?? false) &&
    previewScenarioId === activeScenarioId &&
    ((format !== "kml" && format !== "kmz" && format !== "lpp") ||
      (!!source &&
        !!(format === "lpp" ? lppMigration : kmlMigration) &&
        source.bytes.byteLength ===
          (format === "lpp" ? lppMigration : kmlMigration)?.source.byteLength &&
        (format === "lpp" ? lppMigration : kmlMigration)?.source.sha256 ===
          preview.source.sha256)) &&
    applicationIssues.length === 0;
  const linkResolutions =
    preview?.mapping.kind === "link"
      ? importLinkResolutions(preview, projectState, scenarioId, application)
      : [];
  const subscriberDiagnosticPresent = errorDiagnostics.some(
    ({ code, field }) => code === "SOURCE_CONTENT_NOT_IMPORTED" && field === "subscriber_places",
  );
  const subscriberCount = lppMigration
    ? sourceContentNotImportedCount(lppMigration.diagnostics, "subscriber_places")
    : 0;
  const canPreviewSubscriberPlaces =
    preview?.mapping.kind === "site" &&
    preview.mapping.name !== SUBSCRIBER_SITE_MAPPING.name &&
    subscriberCount > 0 &&
    subscriberDiagnosticPresent;
  const successfulMigrationSitePass =
    successfulScenarioId === activeScenarioId && appliedPasses.has("places");
  const linkCount = kmlMigration?.links.length ?? lppMigration?.links.length ?? 0;
  const canFollowWithLinks =
    successfulMigrationSitePass && !appliedPasses.has("links") && linkCount > 0;
  const canFollowWithSubscriberPlaces =
    successfulMigrationSitePass &&
    !appliedPasses.has("subscriber-places") &&
    subscriberCount > 0 &&
    (lppMigration?.diagnostics.some(
      ({ code, field }) => code === "SOURCE_CONTENT_NOT_IMPORTED" && field === "subscriber_places",
    ) ??
      false);
  const success = appliedPasses.size > 0 && !preview;
  const toggleExcluded = (recordIndex: number) => {
    setExcluded((current) => {
      const next = new Set(current);
      if (next.has(recordIndex)) next.delete(recordIndex);
      else next.add(recordIndex);
      return next;
    });
    setMessage(undefined);
  };
  const excludeAllFailing = () => {
    if (!plan) return;
    setExcluded(new Set(plan.failingRows.map((row) => row.recordIndex)));
    setMessage(undefined);
  };
  const rowFieldId = (recordIndex: number) => `${id}-exclude-${recordIndex}`;
  const jumpToRow = (recordIndex: number | undefined) => {
    if (recordIndex === undefined) return;
    const element = document.getElementById(rowFieldId(recordIndex));
    element?.scrollIntoView({ block: "center" });
    element?.focus();
  };
  const apply = async () => {
    if (!preview || previewRevision === undefined || !clean || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      if (
        (format === "kml" || format === "kmz") &&
        !verifyKmlEvidence(source, format, kmlMigration, preview)
      ) {
        setKmlMigration(undefined);
        setPreview(undefined);
        setPreviewRevision(undefined);
        setPreviewScenarioId(undefined);
        setMessage(
          "This KML/KMZ file no longer matches what was checked earlier. Choose the file again before applying.",
        );
        return;
      }
      if (format === "lpp" && !(await verifyLppEvidence(source, lppMigration, preview))) {
        setLppMigration(undefined);
        setPreview(undefined);
        setPreviewRevision(undefined);
        setPreviewScenarioId(undefined);
        setMessage(
          "This LPP file no longer matches what was checked earlier. Choose the file again before applying.",
        );
        return;
      }
      const result = await onApply(preview, reason, previewRevision, application, scenarioId);
      setMessage(result.message);
      if (result.ok) {
        // The import committed; there is no draft to resume.
        clearImportSession(sessionKey);
        setResumed(false);
        const completedPass: MigrationPass =
          preview.mapping.kind === "link"
            ? "links"
            : preview.mapping.kind === "site" &&
                preview.mapping.name === SUBSCRIBER_SITE_MAPPING.name
              ? "subscriber-places"
              : "places";
        setAppliedPasses((current) => new Set([...current, completedPass]));
        setSuccessfulScenarioId(scenarioId);
        setPreview(undefined);
        setPreviewScenarioId(undefined);
        setExcluded(new Set());
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The import could not be saved.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div className="import-backdrop">
      <section
        ref={panelRef}
        className="import-panel"
        role="dialog"
        aria-busy={pending}
        aria-modal="true"
        aria-labelledby={`${id}-title`}
      >
        <fieldset disabled={pending} style={{ display: "contents" }} aria-label="Import settings">
          <header className="import-panel__header">
            <div>
              <span className="eyebrow">Local file import</span>
              <h2 id={`${id}-title`}>Import network data</h2>
              <p>
                Read a CSV, GeoJSON, KML, KMZ, or LINKPlanner LPP file, match its columns, and check
                the preview. Nothing changes in this project until you apply.
              </p>
            </div>
            <button
              disabled={pending}
              ref={closeButton}
              data-autofocus
              type="button"
              className="icon-button"
              onClick={cancel}
              aria-label="Cancel import and discard this draft"
            >
              <X size={18} />
            </button>
          </header>

          <div className="import-panel__body">
            {resumed ? (
              <div className="import-resume" role="status">
                <span>
                  Resumed import of <strong>{fileName}</strong>.{" "}
                  {kmlMigration
                    ? "The file still matches what was read before, so your progress is back."
                    : "Your earlier column choices are back."}
                </span>
                <button disabled={pending} type="button" onClick={discardDraft}>
                  Discard draft
                </button>
              </div>
            ) : null}
            <section className="import-section" aria-labelledby={`${id}-source-title`}>
              <div className="import-section__heading">
                <span className="import-step">1</span>
                <div>
                  <h3 id={`${id}-source-title`}>Source file</h3>
                  <p>The file is read on this computer. Nothing is uploaded.</p>
                </div>
              </div>
              <label className="import-file-picker" htmlFor={`${id}-file`}>
                <Upload size={20} />
                <span>
                  <strong>{fileName || "Choose a CSV, GeoJSON, KML, KMZ, or LPP file"}</strong>
                  <small>Up to {megabytes(DEFAULT_IMPORT_LIMITS.maxBytes)}</small>
                </span>
                <input
                  disabled={pending}
                  id={`${id}-file`}
                  type="file"
                  accept=".csv,.geojson,.kml,.kmz,.lpp,text/csv,application/geo+json,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz,application/octet-stream"
                  onChange={(event) => void chooseFile(event.target.files?.[0])}
                />
              </label>
              {inspection ? (
                <dl className="import-source-facts">
                  <div>
                    <dt>SHA-256</dt>
                    <dd title={inspection.source.sha256}>{inspection.source.sha256}</dd>
                  </div>
                  <div>
                    <dt>Parser</dt>
                    <dd>{inspection.parserVersion}</dd>
                  </div>
                  <div>
                    <dt>Records</dt>
                    <dd>{inspection.recordCount.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>{inspection.format === "csv" ? "Columns" : "Geometry"}</dt>
                    <dd>
                      {inspection.format === "csv"
                        ? inspection.detectedFields.join(", ")
                        : inspection.geometryTypes.join(", ")}
                    </dd>
                  </div>
                </dl>
              ) : null}
              {kmlMigration ? (
                <div className="import-kml-evidence">
                  <p>{kmlMigration.preservationNotice}</p>
                  <dl className="import-source-facts">
                    <div>
                      <dt>SHA-256</dt>
                      <dd title={kmlMigration.source.sha256}>{kmlMigration.source.sha256}</dd>
                    </div>
                    <div>
                      <dt>Parser</dt>
                      <dd>{kmlMigration.parserVersion}</dd>
                    </div>
                    <div>
                      <dt>Sites</dt>
                      <dd>{kmlMigration.points.length}</dd>
                    </div>
                    <div>
                      <dt>Lines</dt>
                      <dd>{kmlMigration.links.length}</dd>
                    </div>
                  </dl>
                  {kmlMigration.links.length > 0 ? (
                    <details>
                      <summary>See what the lines contain</summary>
                      <ul>
                        {kmlMigration.links.slice(0, 50).map((link) => (
                          <li key={link.externalKey}>
                            {link.name}:{" "}
                            {link.endpointExternalKeys
                              ? "both ends match sites in this file"
                              : "you will have to pick both end sites yourself"}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              ) : null}
              {lppMigration ? (
                <div className="import-kml-evidence">
                  <p>{lppMigration.preservationNotice}</p>
                  <dl className="import-source-facts">
                    <div>
                      <dt>SHA-256</dt>
                      <dd title={lppMigration.source.sha256}>{lppMigration.source.sha256}</dd>
                    </div>
                    <div>
                      <dt>Parser</dt>
                      <dd>{lppMigration.parserVersion}</dd>
                    </div>
                    <div>
                      <dt>Sites</dt>
                      <dd>{lppMigration.places.length}</dd>
                    </div>
                    <div>
                      <dt>Links</dt>
                      <dd>{lppMigration.links.length}</dd>
                    </div>
                  </dl>
                  {lppMigration.links.length > 0 ? (
                    <details>
                      <summary>See what the LINKPlanner links contain</summary>
                      <ul>
                        {lppMigration.links.slice(0, 50).map((link) => (
                          <li key={link.externalKey}>
                            {link.name}: endpoints {link.endpointExternalKeys.join(" → ")}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              ) : null}
            </section>

            {inspection?.accepted ? (
              <section className="import-section" aria-labelledby={`${id}-mapping-title`}>
                <div className="import-section__heading">
                  <span className="import-step">2</span>
                  <div>
                    <h3 id={`${id}-mapping-title`}>Map fields</h3>
                    <p>
                      Site name is required. Sites also need latitude and longitude columns, or
                      Point geometry.
                    </p>
                  </div>
                </div>
                <label className="import-kind" htmlFor={`${id}-kind`}>
                  <span>Record type</span>
                  <select
                    disabled={pending}
                    id={`${id}-kind`}
                    value={mapping.kind}
                    onChange={(event) => changeMapping("kind", event.target.value as RecordKind)}
                  >
                    <option value="site">Sites</option>
                    <option value="device">Devices</option>
                    <option value="ip">IP addresses</option>
                  </select>
                </label>
                <MappingFields
                  fields={inspection.detectedFields}
                  mapping={mapping}
                  prefix={id}
                  onChange={changeMapping}
                />
                <button
                  type="button"
                  className="import-secondary-button"
                  onClick={createPreview}
                  disabled={pending || busy}
                >
                  <FileSearch size={15} /> Preview mapped records
                </button>
              </section>
            ) : null}

            {preview ? (
              <section className="import-section" aria-labelledby={`${id}-preview-title`}>
                <div className="import-section__heading">
                  <span className="import-step">{previewStepNumber}</span>
                  <div>
                    <h3 id={`${id}-preview-title`}>Check the preview</h3>
                    <p>Nothing in your project has changed yet.</p>
                  </div>
                </div>
                <div className="import-stat-grid">
                  <div>
                    <strong>{preview.statistics.candidateRecords}</strong>
                    <span>Rows found</span>
                  </div>
                  <div>
                    <strong>{preview.statistics.acceptedRecords}</strong>
                    <span>Ready to import</span>
                  </div>
                  <div>
                    <strong>{preview.statistics.rejectedRecords}</strong>
                    <span>Rejected</span>
                  </div>
                  <div>
                    <strong>{preview.statistics.duplicateRecords}</strong>
                    <span>Duplicates</span>
                  </div>
                </div>
                {linkResolutions.length > 0 ? (
                  <section
                    className="import-link-resolution"
                    aria-labelledby={`${id}-link-resolution-title`}
                  >
                    <h4 id={`${id}-link-resolution-title`}>Link resolution</h4>
                    <p>RF values the file does not give are left blank. Nothing is guessed.</p>
                    <ul>
                      {linkResolutions.map((resolution) => (
                        <li key={resolution.externalKey}>
                          <strong>{resolution.name}</strong>
                          {resolution.endpointSiteIds ? (
                            <span>
                              Sites: {resolution.endpointSiteIds[0]} →{" "}
                              {resolution.endpointSiteIds[1]}
                            </span>
                          ) : null}
                          <span>
                            Resolved RF inputs: {resolution.resolvedInputs.join(", ") || "none"}
                          </span>
                          <span>
                            Unresolved RF inputs:{" "}
                            {resolution.unresolvedInputs.map(({ path }) => path).join(", ") ||
                              "none"}
                          </span>
                          {resolution.issues.map((issue) => (
                            <span className="is-error" key={issue}>
                              {issue}
                            </span>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                {preview.mapping.kind === "device" ? (
                  <div className="import-relationship-review">
                    <label className="import-kind">
                      <span>Imported device role</span>
                      <select
                        disabled={pending}
                        value={deviceRole}
                        onChange={(event) =>
                          setDeviceRole(event.target.value as (typeof DEVICE_ROLES)[number])
                        }
                      >
                        {DEVICE_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                    </label>
                    {[
                      ...new Map(
                        preview.records.flatMap((record) =>
                          record.kind === "device" && record.siteExternalKey
                            ? [
                                [
                                  record.siteExternalKey,
                                  record.sourceSiteExternalKey ?? record.siteExternalKey,
                                ] as const,
                              ]
                            : [],
                        ),
                      ).entries(),
                    ].map(([externalKey, sourceValue]) => (
                      <label className="import-field" key={externalKey}>
                        <span>Site for source value {sourceValue}</span>
                        <select
                          disabled={pending}
                          aria-label={`Site for source value ${sourceValue}`}
                          value={parentIds[externalKey] ?? ""}
                          onChange={(event) =>
                            setParentIds((current) => ({
                              ...current,
                              [externalKey]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Choose an existing site</option>
                          {projectState.sites
                            .filter(({ scenarioId }) => scenarioId === activeScenarioId)
                            .map((site) => (
                              <option key={site.id} value={site.id}>
                                {site.name} · {site.id}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                  </div>
                ) : null}
                {preview.mapping.kind === "ip" ? (
                  <div className="import-relationship-review">
                    <label className="import-kind">
                      <span>Imported address role</span>
                      <select
                        disabled={pending}
                        value={addressRole}
                        onChange={(event) =>
                          setAddressRole(event.target.value as (typeof ADDRESS_ROLES)[number])
                        }
                      >
                        {ADDRESS_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="import-kind">
                      <span>If a named interface is missing</span>
                      <select
                        disabled={pending}
                        value={missingInterfaceKind}
                        onChange={(event) =>
                          setMissingInterfaceKind(
                            event.target.value as "" | (typeof INTERFACE_KINDS)[number],
                          )
                        }
                      >
                        <option value="">Block the import</option>
                        {INTERFACE_KINDS.map((kind) => (
                          <option key={kind} value={kind}>
                            Create as {kind}
                          </option>
                        ))}
                      </select>
                    </label>
                    {[
                      ...new Map(
                        preview.records.flatMap((record) =>
                          record.kind === "ip" && record.deviceExternalKey
                            ? [
                                [
                                  record.deviceExternalKey,
                                  record.sourceDeviceExternalKey ?? record.deviceExternalKey,
                                ] as const,
                              ]
                            : [],
                        ),
                      ).entries(),
                    ].map(([externalKey, sourceValue]) => (
                      <label className="import-field" key={externalKey}>
                        <span>Device for source value {sourceValue}</span>
                        <select
                          disabled={pending}
                          aria-label={`Device for source value ${sourceValue}`}
                          value={parentIds[externalKey] ?? ""}
                          onChange={(event) =>
                            setParentIds((current) => ({
                              ...current,
                              [externalKey]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Choose an existing device</option>
                          {projectState.devices
                            .filter(({ scenarioId }) => scenarioId === activeScenarioId)
                            .map((device) => (
                              <option key={device.id} value={device.id}>
                                {device.name} · {device.id}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                  </div>
                ) : null}
                {plan && plan.blockers.length > 0 ? (
                  <fieldset className="import-blockers">
                    <legend className="sr-only">Problems to fix before importing</legend>
                    {plan.blockers.map((blocker) => (
                      <button
                        type="button"
                        key={blocker.category}
                        className={`import-blocker-chip import-blocker-chip--${blocker.category}`}
                        onClick={() => jumpToRow(blocker.firstRecordIndex)}
                        disabled={pending || blocker.firstRecordIndex === undefined}
                        title={blocker.reason}
                      >
                        <AlertTriangle size={13} aria-hidden="true" />
                        {blocker.label}
                      </button>
                    ))}
                  </fieldset>
                ) : null}
                {applicationIssues.map((issue) => (
                  <div className="import-capability" key={issue}>
                    <AlertTriangle size={16} />
                    <span>{issue}</span>
                  </div>
                ))}
                {siteCoordinateBlocked ? (
                  <div className="import-capability">
                    <AlertTriangle size={16} />
                    <span>
                      At least one site has no coordinates. Map the latitude and longitude columns,
                      or use a file with GeoJSON Point geometry.
                    </span>
                  </div>
                ) : null}
                {plan && plan.failingRows.length > 0 ? (
                  <section className="import-failing-rows" aria-labelledby={`${id}-failing-title`}>
                    <div className="import-failing-rows__head">
                      <h4 id={`${id}-failing-title`}>Rows with problems</h4>
                      <button
                        disabled={pending}
                        type="button"
                        className="import-secondary-button"
                        onClick={excludeAllFailing}
                      >
                        Exclude all failing rows
                      </button>
                    </div>
                    <p className="import-failing-rows__hint">
                      Skip a row and the rest still import together, or not at all. Each skipped
                      line and its reason is added to the note below, so History shows exactly what
                      you left out.
                    </p>
                    <ul>
                      {plan.failingRows.map((row) => (
                        <li
                          key={row.recordIndex}
                          className={row.category === "rejected" ? "is-error" : "is-warning"}
                        >
                          <label htmlFor={rowFieldId(row.recordIndex)}>
                            <input
                              disabled={pending}
                              id={rowFieldId(row.recordIndex)}
                              type="checkbox"
                              checked={excluded.has(row.recordIndex)}
                              onChange={() => toggleExcluded(row.recordIndex)}
                            />
                            <span className="import-failing-rows__line">
                              {row.sourceLine === undefined
                                ? `Record ${row.recordIndex + 1}`
                                : `Line ${row.sourceLine}`}
                            </span>
                            <span className="import-failing-rows__reason">
                              {row.message} <span className="import-code">{row.code}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                {preview.records.length > 0 ? (
                  <div className="import-preview-table-wrap">
                    <table className="import-preview-table">
                      <caption>First {Math.min(5, preview.records.length)} records</caption>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Name or address</th>
                          <th>External key</th>
                          <th>Row in file</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.records.slice(0, 5).map((record) => (
                          <tr key={record.externalKey}>
                            <td>{record.kind}</td>
                            <td>{record.kind === "ip" ? record.address : record.name}</td>
                            <td title={record.externalKey}>{record.externalKey}</td>
                            <td>{record.sourceRecordIndex + 1}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {canPreviewSubscriberPlaces ? (
                  <button
                    disabled={pending}
                    type="button"
                    className="import-secondary-button"
                    onClick={previewSubscriberPlaces}
                  >
                    Also import the {subscriberCount} subscriber{" "}
                    {subscriberCount === 1 ? "location" : "locations"} as sites
                  </button>
                ) : null}
              </section>
            ) : null}

            {errorDiagnostics.length > 0 ? (
              <section className="import-diagnostics" aria-labelledby={`${id}-diagnostics`}>
                <h3 id={`${id}-diagnostics`}>Problems found</h3>
                <ul>
                  {errorDiagnostics.slice(0, 50).map((diagnostic) => (
                    <li
                      key={`${diagnostic.code}-${diagnostic.recordIndex ?? "file"}-${diagnostic.sourceLine ?? "none"}-${diagnostic.field ?? "none"}-${diagnostic.message}`}
                      className={diagnostic.severity === "error" ? "is-error" : "is-warning"}
                    >
                      <AlertTriangle size={13} />
                      {/* Message first, in the DOM and on screen: the sentence is what a planner
                       * acts on. The code trails it as a quiet handle for support and search. */}
                      <span className="import-diagnostic">
                        <span>
                          {diagnostic.message}
                          {diagnostic.sourceLine ? ` Line ${diagnostic.sourceLine}.` : ""}
                        </span>
                        <span className="import-code">{diagnostic.code}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          <footer className="import-panel__footer">
            <div className="import-message" role="status" aria-live="polite">
              {busy ? "Reading file…" : message}
              {clean ? (
                <span>
                  <CheckCircle2 size={14} /> Ready — everything imports together, or nothing does
                </span>
              ) : null}
              {!clean && blockerCount > 0 ? (
                <span className="import-blocker-subtitle">
                  Fix {blockerCount} {blockerCount === 1 ? "problem" : "problems"} to apply
                </span>
              ) : null}
            </div>
            <label className="import-reason" htmlFor={`${id}-reason`}>
              <span>Reason (saved to History)</span>
              <input
                id={`${id}-reason`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={2000}
                disabled={pending || !preview}
              />
            </label>
            <div className="import-footer-actions">
              {success ? (
                <>
                  <button
                    disabled={pending}
                    type="button"
                    className="import-cancel-button"
                    onClick={cancel}
                  >
                    Done
                  </button>
                  {canFollowWithSubscriberPlaces ? (
                    <button
                      disabled={pending}
                      type="button"
                      className="import-apply-button"
                      onClick={previewSubscriberPlaces}
                    >
                      Also import the {subscriberCount} subscriber{" "}
                      {subscriberCount === 1 ? "location" : "locations"} as sites
                    </button>
                  ) : null}
                  {canFollowWithLinks ? (
                    <button
                      disabled={pending}
                      type="button"
                      className="import-apply-button"
                      onClick={previewLinks}
                    >
                      Also import the {linkCount} {linkCount === 1 ? "link" : "links"}
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <button
                    disabled={pending}
                    type="button"
                    className="import-cancel-button"
                    onClick={cancel}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="import-apply-button"
                    onClick={apply}
                    disabled={pending || !clean || !reason.trim()}
                  >
                    {applyLabel}
                  </button>
                </>
              )}
            </div>
            {/* The two ways out of this panel do different things to the draft, so say which is
             * which right where the buttons are. Outside the live region above: it is standing
             * guidance, not a status change to announce. */}
            {!success && fileName ? (
              <p className="import-draft-hint">Esc keeps this draft · Cancel discards it</p>
            ) : null}
          </footer>
        </fieldset>
      </section>
    </div>
  );
}
