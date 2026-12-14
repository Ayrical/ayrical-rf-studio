import type { ExportSecurityProfile } from "@ayrical-rf/export-core";
import type { ProjectState } from "@ayrical-rf/project-core";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson2,
  FileText,
  Globe2,
  RadioTower,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { saveExportFile } from "../domain/exportFiles";
import {
  buildHandoffExport,
  type HandoffArtifact,
  type HandoffFormat,
} from "../domain/exportWorkflow";
import { PtpAssessmentPreview } from "./PtpAssessmentPreview";
import { useFocusTrap } from "./useFocusTrap";

interface ExportPanelProps {
  open: boolean;
  projectName: string;
  projectState: ProjectState;
  sourceRevision?: number;
  calculationCommitOrder?: ReadonlyMap<string, number>;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 ** 2).toFixed(1)} MiB`;
}

export function ExportPanel({
  open,
  projectName,
  projectState,
  sourceRevision,
  calculationCommitOrder,
  onClose,
  onSaved,
}: ExportPanelProps) {
  const { containerRef: panelRef } = useFocusTrap<HTMLElement>({ active: open, onEscape: onClose });
  const [format, setFormat] = useState<HandoffFormat>("kml");
  const [securityProfile, setSecurityProfile] = useState<ExportSecurityProfile>("customer");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [preview, setPreview] = useState<{ artifact?: HandoffArtifact; error?: string }>({});
  useEffect(() => {
    let active = true;
    setPreview({});
    void buildHandoffExport(projectState, {
      format,
      securityProfile,
      ...(sourceRevision === undefined ? {} : { sourceRevision }),
      ...(calculationCommitOrder === undefined ? {} : { calculationCommitOrder }),
    })
      .then((artifact) => {
        if (active) setPreview({ artifact });
      })
      .catch((error: unknown) => {
        if (active)
          setPreview({
            error: `${error instanceof Error ? error.message : "Could not prepare the export."} Change the format or security profile to try again.`,
          });
      });
    return () => {
      active = false;
    };
  }, [format, projectState, securityProfile, sourceRevision, calculationCommitOrder]);

  if (!open) return null;
  const artifact = preview.artifact;
  const suggestedName = `${projectName} ${securityProfile === "customer" ? "customer handoff" : "internal handoff"}`;

  const handleSave = async () => {
    if (!artifact || saving) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = await saveExportFile(artifact, suggestedName, format);
      if (saved) {
        onSaved(`Exported ${saved.displayName} (${artifact.securityProfile} profile)`);
        onClose();
      }
    } catch (error) {
      setSaveError(
        `${error instanceof Error ? error.message : "Could not save the handoff."} Use Save handoff to try again.`,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="export-backdrop">
      <section
        ref={panelRef}
        className={`export-panel${format === "assessment" ? " export-panel--assessment" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        aria-describedby="export-intro"
      >
        <header className="export-panel__header">
          <div>
            <span className="eyebrow">External handoff</span>
            <h2 id="export-title">Review and export</h2>
            <p id="export-intro">
              Preview what will leave this project before choosing a destination.
            </p>
          </div>
          <button
            data-autofocus
            type="button"
            className="icon-button"
            aria-label="Close export"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>

        <div className="export-panel__body">
          <div className="export-controls">
            <fieldset className="export-options">
              <legend>Handoff</legend>
              <label className={format === "assessment" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="export-format"
                  value="assessment"
                  checked={format === "assessment"}
                  onChange={() => setFormat("assessment")}
                />
                <FileText size={18} />
                <span className="export-option__copy">
                  <strong>PTP design review</strong>
                  <small>Recorded results, evidence gaps, sources, and equipment · Markdown</small>
                </span>
              </label>
              <label className={format === "kml" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="export-format"
                  value="kml"
                  checked={format === "kml"}
                  onChange={() => setFormat("kml")}
                />
                <Globe2 size={18} />
                <span className="export-option__copy">
                  <strong>KML</strong>
                  <small>Google Earth and compatible map tools</small>
                </span>
              </label>
              <label className={format === "geojson" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="export-format"
                  value="geojson"
                  checked={format === "geojson"}
                  onChange={() => setFormat("geojson")}
                />
                <FileJson2 size={18} />
                <span className="export-option__copy">
                  <strong>GeoJSON</strong>
                  <small>GIS applications and standards-based exchange</small>
                </span>
              </label>
              <label className={format === "lpp" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="export-format"
                  value="lpp"
                  checked={format === "lpp"}
                  onChange={() => setFormat("lpp")}
                />
                <RadioTower size={18} />
                <span className="export-option__copy">
                  <strong>LINKPlanner LPP</strong>
                  <small>Native bzip2-compressed LINKPlanner project</small>
                </span>
              </label>
            </fieldset>

            <fieldset className="export-options export-security">
              <legend>Information profile</legend>
              <label className={securityProfile === "customer" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="security-profile"
                  value="customer"
                  checked={securityProfile === "customer"}
                  onChange={() => setSecurityProfile("customer")}
                />
                <ShieldCheck size={18} />
                <span className="export-option__copy">
                  <strong>Customer-safe</strong>
                  <small>
                    {format === "assessment"
                      ? "Default · includes engineering evidence and parts; omits private IDs, IPs, and notes"
                      : "Default · omits internal IDs, IPs, devices, notes, and provenance"}
                  </small>
                </span>
              </label>
              <label className={securityProfile === "internal" ? "is-selected is-sensitive" : ""}>
                <input
                  type="radio"
                  name="security-profile"
                  value="internal"
                  checked={securityProfile === "internal"}
                  onChange={() => setSecurityProfile("internal")}
                />
                <AlertTriangle size={18} />
                <span className="export-option__copy">
                  <strong>Internal planning</strong>
                  <small>
                    {format === "assessment"
                      ? "Explicit opt-in · includes exact evidence IDs, model warnings, and source identities"
                      : "Explicit opt-in · may include internal IDs, addresses, notes, and provenance"}
                  </small>
                </span>
              </label>
            </fieldset>
          </div>
          <section className="export-preview" aria-labelledby="export-preview-title">
            <div className="export-preview__heading">
              <div>
                <span className="eyebrow">Generated locally</span>
                <h3 id="export-preview-title">Preview summary</h3>
              </div>
              {artifact ? (
                <span className="export-ready">
                  <CheckCircle2 size={13} /> {format === "assessment" ? "Report prepared" : "Ready"}
                </span>
              ) : null}
            </div>
            {artifact ? (
              <>
                <dl>
                  <div className="export-preview__stat">
                    <dt>Profile</dt>
                    <dd>{artifact.securityProfile}</dd>
                  </div>
                  <div className="export-preview__stat">
                    <dt>Sites</dt>
                    <dd>{artifact.includedSites}</dd>
                  </div>
                  <div className="export-preview__stat">
                    <dt>RF links</dt>
                    <dd>{artifact.includedLinks}</dd>
                  </div>
                  <div className="export-preview__stat">
                    <dt>Size</dt>
                    <dd>
                      {formatBytes(
                        typeof artifact.content === "string"
                          ? new TextEncoder().encode(artifact.content).byteLength
                          : artifact.content.byteLength,
                      )}
                    </dd>
                  </div>
                </dl>
                <p
                  className={
                    securityProfile === "internal"
                      ? "export-disclosure is-sensitive"
                      : "export-disclosure"
                  }
                >
                  {format === "assessment"
                    ? securityProfile === "customer"
                      ? "Includes named sites and links, recorded engineering values, source checksums, and equipment parts. Private entity IDs, IP addresses, notes, and source locations are omitted."
                      : "Internal engineering handoff includes exact evidence IDs, model warnings, source identities, and checksums. Review before sharing."
                    : securityProfile === "customer"
                      ? "No IP addresses, device inventory, equipment identifiers, private notes, or source provenance are included."
                      : "Sensitive handoff: internal entity and endpoint references, addresses, notes, transmit power, and provenance may be included. IP addresses and serial inventory still remain excluded."}
                </p>
                {"report" in artifact ? (
                  <PtpAssessmentPreview artifact={artifact} />
                ) : (
                  <div className="export-warning-summary" aria-live="polite">
                    {artifact.warnings.length === 0 ? (
                      <span className="export-warning-summary__empty">
                        <CheckCircle2 size={13} /> No export warnings
                      </span>
                    ) : (
                      <>
                        <strong>
                          <AlertTriangle size={13} /> {artifact.warnings.length} warning
                          {artifact.warnings.length === 1 ? "" : "s"}
                        </strong>
                        <ul>
                          {artifact.warnings.slice(0, 5).map((warning, index) => (
                            <li key={`${warning.code}-${warning.entityId ?? index}`}>
                              {warning.message}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="export-error" role="alert">
                {preview.error}
              </p>
            )}
          </section>
        </div>

        <footer className="export-panel__footer">
          <p>
            {saveError ? (
              <span className="export-save-error" role="alert">
                {saveError}
              </span>
            ) : (
              "A save dialog opens only after you confirm this preview."
            )}
          </p>
          <button type="button" className="export-cancel-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="export-save-button"
            disabled={!artifact || saving}
            onClick={handleSave}
          >
            <Download size={14} />{" "}
            {saving
              ? "Saving…"
              : `Save ${format === "kml" ? "KML" : format === "geojson" ? "GeoJSON" : format === "assessment" ? "design review" : "LPP"}`}
          </button>
        </footer>
      </section>
    </div>
  );
}
