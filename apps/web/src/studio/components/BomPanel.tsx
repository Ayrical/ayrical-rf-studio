import type { BomLookup } from "@ayrical-rf/catalog-core";
import type { ProjectState } from "@ayrical-rf/project-core";
import { FileWarning, PackageSearch } from "lucide-react";
import { useMemo } from "react";
import {
  buildBomView,
  CATALOG_BUNDLE_LABEL,
  configurationFieldLabel,
  formatFrequency,
  type ProcurementRow,
  presentUnresolved,
  type UnresolvedTone,
} from "../domain/bomView";
import {
  antennaSelectionLabel,
  bomNecessityLabel,
  linkTopologyLabel,
  orderableCategoryLabel,
} from "../domain/enumLabels";
import { EmptyState } from "./EmptyState";
import { ModalDialog } from "./ModalDialog";
import { StatusBanner, StatusPill } from "./StatusBanner";
import "./BomPanel.css";

interface BomPanelProps {
  open: boolean;
  projectName: string;
  projectState: ProjectState;
  /** Fixed by the caller in tests so a report timestamp cannot make an assertion flaky. */
  generatedAt?: string;
  /** Overrides the synthetic catalog; see `buildBomView`. */
  catalogLookup?: BomLookup;
  onClose: () => void;
}

/** Unresolved entries are grouped by meaning, not by severity token. */
const TONE_SEVERITY: Record<UnresolvedTone, "info" | "warn"> = {
  gap: "info",
  unreviewed: "warn",
  incomplete: "warn",
};

function traceability(row: ProcurementRow): string[] {
  return [
    row.siteIds.length ? `Sites: ${row.siteIds.join(", ")}` : undefined,
    row.linkIds.length ? `Links: ${row.linkIds.join(", ")}` : undefined,
    row.deviceIds.length ? `Devices: ${row.deviceIds.join(", ")}` : undefined,
  ].filter((entry): entry is string => entry !== undefined);
}

export function BomPanel({
  open,
  projectName,
  projectState,
  generatedAt,
  catalogLookup,
  onClose,
}: BomPanelProps) {
  const view = useMemo(
    () => buildBomView(projectState, generatedAt ?? new Date().toISOString(), catalogLookup),
    [catalogLookup, generatedAt, projectState],
  );
  if (!open) return null;
  const { rows, unresolved, warnings, unconfiguredEquipment } = view;

  return (
    <ModalDialog
      open
      className="bom-panel"
      title="Bill of materials"
      description={`${CATALOG_BUNDLE_LABEL} parts list for ${projectName}.`}
      onDismiss={onClose}
      footer={(dismiss) => (
        <>
          <p className="modal__footer-note">{view.report.context.notice}</p>
          <button type="button" className="btn btn--secondary" onClick={dismiss}>
            Close
          </button>
        </>
      )}
    >
      {view.draftRowCount > 0 ? (
        <StatusBanner
          status="warn"
          role="alert"
          label="Synthetic equipment catalog"
          detail="These part numbers are fictional. Use them for examples only. Do not use this list to order equipment."
        />
      ) : null}

      <section className="bom-panel__section" aria-labelledby="bom-lines-title">
        <h3 id="bom-lines-title">Example parts</h3>
        {rows.length === 0 ? (
          <EmptyState
            size="panel"
            icon={<PackageSearch size={24} />}
            title="No parts resolved yet"
            body={
              unconfiguredEquipment.length > 0 ? (
                <>
                  {unconfiguredEquipment.length} equipment record
                  {unconfiguredEquipment.length === 1 ? "" : "s"} pin a catalog product but record
                  no bill-of-materials configuration. Open the topology editor, choose{" "}
                  {unconfiguredEquipment.map((record) => record.displayName).join(", ")} under
                  Equipment catalog, and set Topology and Antenna.
                </>
              ) : (
                <>
                  This scenario has no configured equipment. Add an equipment binding for a catalog
                  product, then set its Topology and Antenna to see example parts.
                </>
              )
            }
          />
        ) : (
          <table className="bom-table">
            <caption className="visually-hidden">
              Example parts with quantity, necessity, and the rule that included each item
            </caption>
            <thead>
              <tr>
                <th scope="col">Part number</th>
                <th scope="col">Description</th>
                <th scope="col">Qty</th>
                <th scope="col">Necessity</th>
                <th scope="col">Why it is here</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.partNumber}:${row.necessity}`}>
                  <th scope="row">
                    <span className="bom-table__part">{row.partNumber}</span>
                    {row.draft ? <StatusPill status="warn" label="Synthetic draft" /> : null}
                  </th>
                  <td>
                    {row.description}
                    <small>{orderableCategoryLabel(row.category)}</small>
                  </td>
                  <td className="bom-table__quantity">{row.quantity}</td>
                  <td>
                    <span className="pill">{bomNecessityLabel(row.necessity)}</span>
                  </td>
                  <td>
                    {/* An array: one aggregated line can be required by several rules,
                        and dropping any of them would hide a reason it is ordered. */}
                    <ul className="bom-table__reasons">
                      {row.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                    <details className="bom-table__trace">
                      <summary>Traceability</summary>
                      <ul>
                        {traceability(row).map((entry) => (
                          <li key={entry}>{entry}</li>
                        ))}
                        {row.rulePins.map((pin) => (
                          <li key={`rule:${pin.recordId}:${pin.revision}`}>
                            Rule {pin.recordId} revision {pin.revision}
                          </li>
                        ))}
                        {row.orderableItemPins.map((pin) => (
                          <li key={`item:${pin.recordId}:${pin.revision}`}>
                            Item {pin.recordId} revision {pin.revision}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {unresolved.length > 0 ? (
        <section className="bom-panel__section" aria-labelledby="bom-unresolved-title">
          <h3 id="bom-unresolved-title">Unresolved ({unresolved.length})</h3>
          <p className="bom-panel__lede">
            The catalog could not resolve these requirements. The parts list excludes them.
          </p>
          <ul className="bom-unresolved">
            {unresolved.map((entry) => {
              const presentation = presentUnresolved(entry);
              return (
                <li
                  key={`${entry.code}:${entry.ruleId}:${entry.orderableItemId ?? entry.field ?? ""}`}
                  data-tone={presentation.tone}
                >
                  <div className="bom-unresolved__heading">
                    <StatusPill
                      status={TONE_SEVERITY[presentation.tone]}
                      label={presentation.title}
                    />
                    <code>{entry.code}</code>
                  </div>
                  <p className="bom-unresolved__guidance">{presentation.guidance}</p>
                  <p className="bom-unresolved__detail">{entry.message}</p>
                  <small>
                    Rule {entry.ruleId} revision {entry.rulePin.revision}
                    {entry.orderableItemId ? ` · item ${entry.orderableItemId}` : ""}
                    {entry.field ? ` · field ${configurationFieldLabel(entry.field)}` : ""}
                  </small>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="bom-panel__section" aria-labelledby="bom-inputs-title">
        <h3 id="bom-inputs-title">Resolved from</h3>
        {view.configuredEquipment.length === 0 ? (
          <p className="bom-panel__lede">No equipment in this scenario carries a configuration.</p>
        ) : (
          <ul className="bom-inputs">
            {view.configuredEquipment.map(({ id, displayName, configuration }) => (
              <li key={id}>
                <strong>{displayName}</strong>
                <span>
                  {[
                    configuration.topology
                      ? linkTopologyLabel(configuration.topology)
                      : "Topology not set",
                    configuration.antennaSelection
                      ? `${antennaSelectionLabel(configuration.antennaSelection)} antenna`
                      : "Antenna not set",
                    // Canonical hertz never reaches the reader: the same converter the
                    // entry field uses formats it back into the unit it was typed in.
                    configuration.centerFrequencyHz === undefined
                      ? undefined
                      : formatFrequency(configuration.centerFrequencyHz),
                    configuration.channelWidthHz === undefined
                      ? undefined
                      : `${formatFrequency(configuration.channelWidthHz)} channel`,
                  ]
                    .filter((entry) => entry !== undefined)
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {warnings.length > 0 ? (
        <section className="bom-panel__section" aria-labelledby="bom-warnings-title">
          <h3 id="bom-warnings-title">Warnings ({warnings.length})</h3>
          <ul className="bom-warnings">
            {warnings.map((warning) => (
              <li key={`${warning.code}:${warning.entityId ?? ""}`}>
                <FileWarning size={14} aria-hidden="true" />
                <span>{warning.message}</span>
                <code>{warning.code}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </ModalDialog>
  );
}
