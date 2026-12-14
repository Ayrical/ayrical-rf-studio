import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import {
  Check,
  CircleDashed,
  ExternalLink,
  Gauge,
  MapPin,
  Radio,
  Ruler,
  Waypoints,
  X,
} from "lucide-react";
import { redactDiagnosticText } from "../domain/diagnostics";
import { nodeStatusLabel, polarizationLabel } from "../domain/enumLabels";
import { deriveLinkConfidence, type EvidenceRow } from "../domain/linkConfidence";
import { formatDistance, formatLength, type UnitSystem } from "../domain/units";
import type { PlannedLink, Selection, Site } from "../types";
import { CopyButton } from "./CopyButton";
import { EmptyState } from "./EmptyState";
import { StatusBanner, StatusPill } from "./StatusBanner";

interface InspectorProps {
  selection: Selection;
  sites: Site[];
  link: PlannedLink | null;
  rfCalculations?: readonly RfCalculationRecord[];
  rfCalculationCommitOrder?: ReadonlyMap<string, number>;
  unitSystem?: UnitSystem;
  onEdit?: () => void;
  onAddDevice?: (siteId: string) => void;
  onAddInterface?: (deviceId: string) => void;
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "good" | "warn" }) {
  return (
    <div className="metric-card">
      <span>{label}</span>
      <strong className={tone ? `metric-card--${tone}` : undefined}>{value}</strong>
    </div>
  );
}

const EVIDENCE_GLYPH: Record<
  EvidenceRow["state"],
  { readonly icon: typeof Check; readonly word: string }
> = {
  satisfied: { icon: Check, word: "Satisfied" },
  "not-evaluated": { icon: CircleDashed, word: "Not yet evaluated" },
  contradicted: { icon: X, word: "Contradicted" },
};

function EvidenceItem({ row }: { row: EvidenceRow }) {
  const glyph = EVIDENCE_GLYPH[row.state];
  const Icon = glyph.icon;
  return (
    <li className={`evidence-row evidence-row--${row.state}`}>
      <Icon size={13} aria-hidden="true" />
      <div className="evidence-row__text">
        <strong>{row.label}</strong>
        {row.state === "satisfied" ? (
          <details>
            <summary>View evidence</summary>
            <small>{row.detail}</small>
          </details>
        ) : (
          <small>{row.detail}</small>
        )}
      </div>
      <span className="visually-hidden">{glyph.word}</span>
    </li>
  );
}

function LinkInspector({
  link,
  sites,
  onEdit,
  calculations,
  calculationCommitOrder,
  unitSystem,
}: {
  link: PlannedLink;
  sites: Site[];
  onEdit?: (() => void) | undefined;
  calculations: readonly RfCalculationRecord[];
  calculationCommitOrder: ReadonlyMap<string, number>;
  unitSystem: UnitSystem;
}) {
  const endpointA = sites.find((site) => site.id === link.endpointIds[0]);
  const endpointB = sites.find((site) => site.id === link.endpointIds[1]);
  // Every severity state below is DERIVED from the durable ledger, never hardcoded.
  const confidence = deriveLinkConfidence(link, calculations, calculationCommitOrder);
  return (
    <>
      <div className="inspector-title">
        <div className="inspector-title__icon">
          <Waypoints size={19} />
        </div>
        <div>
          <span className="eyebrow">Microwave link</span>
          <h2>{link.name}</h2>
        </div>
      </div>
      <StatusBanner
        status={confidence.severity}
        label={confidence.headline}
        detail={confidence.detail}
      />
      {confidence.failureCode && confidence.failureMessage ? (
        <details className="inspector-technical-details">
          <summary>Technical details</summary>
          <p>
            <code>{confidence.failureCode}</code>: {redactDiagnosticText(confidence.failureMessage)}
          </p>
        </details>
      ) : null}
      <div className="metrics-grid">
        <Metric
          label="Availability"
          value={link.availability === null ? "Not modeled" : `${link.availability}%`}
        />
        <Metric
          label="Fade margin"
          value={
            link.fadeMarginDb === null ? "Inputs required" : `${link.fadeMarginDb.toFixed(1)} dB`
          }
          {...(link.fadeMarginDb !== null && link.fadeMarginDb < 0
            ? { tone: "warn" as const }
            : {})}
        />
        <Metric
          label="Received power"
          value={
            link.receiveLevelDbm === null
              ? "Inputs required"
              : `${link.receiveLevelDbm.toFixed(1)} dBm`
          }
        />
        <Metric
          label="Capacity"
          value={link.capacityMbps === null ? "Not modeled" : `${link.capacityMbps} Mbps`}
        />
      </div>
      {link.scalarBudgetEvidence ? (
        <details className="inspector-technical-details">
          <summary>Recorded link budget · A → B</summary>
          <p>
            {endpointA?.name ?? "Endpoint A"} → {endpointB?.name ?? "Endpoint B"}
          </p>
          <p>
            Scalar estimate from explicit inputs. Path loss may be caller supplied; this does not
            establish terrain clearance, availability, interference, or capacity.
          </p>
          <dl className="property-list">
            {[
              ["Transmit power", "transmitPowerDbm", "dBm"],
              ["Antenna gain A", "transmitterAntennaGainDbi", "dBi"],
              ["Antenna gain B", "receiverAntennaGainDbi", "dBi"],
              ["Path loss", "pathLossDb", "dB"],
              ["Cable loss A", "transmitterCableLossDb", "dB"],
              ["Other loss A", "transmitterMiscellaneousLossDb", "dB"],
              ["Cable loss B", "receiverCableLossDb", "dB"],
              ["Other loss B", "receiverMiscellaneousLossDb", "dB"],
              ["Receiver sensitivity", "receiverSensitivityDbm", "dBm"],
            ].map(([label, key, unit]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>
                  {typeof link.scalarBudgetEvidence?.inputs[key as string] === "number"
                    ? `${link.scalarBudgetEvidence.inputs[key as string]} ${unit}`
                    : "Not supplied"}
                </dd>
              </div>
            ))}
          </dl>
          {link.scalarBudgetEvidence.warnings.map((warning) => (
            <p key={warning}>{redactDiagnosticText(warning)}</p>
          ))}
          <small>
            Calculation {link.scalarBudgetEvidence.id} · {link.scalarBudgetEvidence.model.version} ·{" "}
            {link.scalarBudgetEvidence.inputChecksum}
          </small>
        </details>
      ) : null}
      <section className="inspector-section">
        <div className="section-title">
          <h3>Path</h3>
          <button type="button" onClick={onEdit}>
            Edit path
          </button>
        </div>
        <dl className="property-list">
          <div>
            <dt>
              <MapPin size={14} /> Endpoint A
            </dt>
            <dd>{endpointA?.name ?? "Missing endpoint"}</dd>
          </div>
          <div>
            <dt>
              <MapPin size={14} /> Endpoint B
            </dt>
            <dd>{endpointB?.name ?? "Missing endpoint"}</dd>
          </div>
          <div>
            <dt>
              <Ruler size={14} /> Distance
            </dt>
            <dd>{formatDistance(link.distanceMeters, unitSystem)}</dd>
          </div>
          <div>
            <dt>
              <Gauge size={14} /> Bearing
            </dt>
            <dd>
              {link.initialBearingDegrees === null
                ? "Undefined"
                : `${link.initialBearingDegrees.toFixed(1)}° true`}
            </dd>
          </div>
        </dl>
        <details className="inspector-technical-details inspector-technical-details--nested">
          <summary>Distance and bearing evidence</summary>
          <p>
            {link.geodesicEvidence.calculationId} {link.geodesicEvidence.calculationVersion} ·{" "}
            {link.geodesicEvidence.implementation}
          </p>
          <strong>Assumptions</strong>
          <ul>
            {link.geodesicEvidence.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
          <strong>Warnings</strong>
          {link.geodesicEvidence.warnings.length > 0 ? (
            <ul>
              {link.geodesicEvidence.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : (
            <EmptyState size="inline" body="No model warnings" />
          )}
          <strong>Input provenance</strong>
          <ul>
            {link.geodesicEvidence.provenance.map((source) => (
              <li key={`${source.sourceType}:${source.sourceId}`}>
                {source.name} · {source.sourceType} · <code>{source.sourceId}</code>
              </li>
            ))}
          </ul>
        </details>
      </section>
      <section className="inspector-section">
        <div className="section-title">
          <h3>Radio configuration</h3>
          <button type="button" onClick={onEdit}>
            Edit RF inputs
          </button>
        </div>
        <dl className="property-list">
          <div>
            <dt>Band</dt>
            <dd>Not separately recorded</dd>
          </div>
          <div>
            <dt>Center frequency</dt>
            <dd>{link.frequencyGhz} GHz</dd>
          </div>
          <div>
            <dt>Channel width</dt>
            <dd>{link.channelMhz} MHz</dd>
          </div>
          <div>
            <dt>Transmit power</dt>
            <dd>{link.txPowerDbm == null ? "Not set" : `${link.txPowerDbm} dBm`}</dd>
          </div>
          <div>
            <dt>Availability target</dt>
            <dd>
              {link.targetAvailabilityPercent == null
                ? "Not set"
                : `${link.targetAvailabilityPercent}%`}
            </dd>
          </div>
          <div>
            <dt>Polarization</dt>
            <dd>{link.polarization ? polarizationLabel(link.polarization) : "Not set"}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd>{link.radioModel ?? "Not assigned"}</dd>
          </div>
        </dl>
      </section>
      <section className="inspector-section inspector-section--compact">
        <div className="section-title">
          <h3>Confidence</h3>
          <StatusPill status={confidence.severity} label={confidence.summary} />
        </div>
        <ul className="evidence-list">
          {confidence.checklist.map((row) => (
            <EvidenceItem key={row.key} row={row} />
          ))}
        </ul>
      </section>
    </>
  );
}

function SiteInspector({
  site,
  onEdit,
  onAddDevice,
  unitSystem,
}: {
  site: Site;
  onEdit?: (() => void) | undefined;
  onAddDevice?: ((siteId: string) => void) | undefined;
  unitSystem: UnitSystem;
}) {
  return (
    <>
      <div className="inspector-title">
        <div className="inspector-title__icon">
          <MapPin size={19} />
        </div>
        <div>
          <span className="eyebrow">{site.code ? `Site · ${site.code}` : "Site"}</span>
          <h2>{site.name}</h2>
        </div>
      </div>
      <div className="metrics-grid">
        <Metric
          label="Ground elevation"
          value={
            site.elevationMeters === null ? "—" : formatLength(site.elevationMeters, unitSystem)
          }
        />
        <Metric label="Structure" value={formatLength(site.structureHeightMeters, unitSystem)} />
        <Metric label="Devices" value={String(site.devices.length)} />
        {/* No tone at all (#124). item 04 kept mint for the "online" case on the premise
            that it meant a genuinely healthy site; it does not — projectView.ts derives
            it from the site's tags, nothing is contacted. Mint is reserved for computed
            engineering-good, so an existing site earns no tint either way. */}
        <Metric label="Status" value={nodeStatusLabel(site.status)} />
      </div>
      <section className="inspector-section">
        <div className="section-title">
          <h3>Location</h3>
          <button type="button" onClick={onEdit}>
            Edit site
          </button>
        </div>
        <dl className="property-list">
          <div>
            <dt>Latitude</dt>
            <dd>{site.coordinates[1].toFixed(5)}°</dd>
          </div>
          <div>
            <dt>Longitude</dt>
            <dd>{site.coordinates[0].toFixed(5)}°</dd>
          </div>
          <div>
            <dt>Coordinate source</dt>
            <dd>{site.coordinateSource ?? "Not recorded"}</dd>
          </div>
        </dl>
      </section>
      <section className="inspector-section">
        <div className="section-title">
          <h3>Devices</h3>
          <button type="button" onClick={() => onAddDevice?.(site.id)}>
            Add device
          </button>
        </div>
        {site.devices.map((device) => (
          <div className="device-card" key={device.id}>
            <Radio size={16} />
            <div className="device-card__details">
              <strong>{device.name}</strong>
              <span>{device.model}</span>
              {device.notes ? <small>{device.notes}</small> : null}
            </div>
            {/* #124: this was a hardcoded-mint `Activity` heartbeat that was never wired
                to device.status, so every device — planned or not — read as live. The
                state is text now: it is the device's real status, it survives greyscale,
                and it makes no claim about reachability. */}
            <span className="device-card__status">{nodeStatusLabel(device.status)}</span>
          </div>
        ))}
      </section>
    </>
  );
}

function DeviceInspector({
  sites,
  deviceId,
  onEdit,
  onAddInterface,
}: {
  sites: Site[];
  deviceId: string;
  onEdit?: (() => void) | undefined;
  onAddInterface?: ((deviceId: string) => void) | undefined;
}) {
  const device = sites.flatMap((site) => site.devices).find((item) => item.id === deviceId);
  if (!device) return null;
  return (
    <>
      <div className="inspector-title">
        <div className="inspector-title__icon">
          <Radio size={19} />
        </div>
        <div>
          <span className="eyebrow">Network device</span>
          <h2>{device.name}</h2>
        </div>
      </div>
      {/* #124: `ok` (mint, "OK") is earned by computed engineering evidence elsewhere in
          this file; this value is a tag string. `info` states it without claiming health,
          and the detail says where it comes from so "Existing" is not read as monitored. */}
      <StatusBanner
        status={device.status === "online" ? "info" : "neutral"}
        label={`Site state: ${nodeStatusLabel(device.status)}`}
        detail="Planning state recorded on the site in this scenario; the device is not monitored."
      />
      <section className="inspector-section">
        <div className="section-title">
          <h3>Identity</h3>
          <button type="button" onClick={onEdit}>
            Edit device
          </button>
        </div>
        <dl className="property-list">
          <div>
            <dt>Model</dt>
            <dd>{device.model}</dd>
          </div>
          <div>
            <dt>Management IP</dt>
            <dd className="copy-value">
              {device.managementIp}
              <CopyButton value={device.managementIp} label="management IP" />
            </dd>
          </div>
          <div>
            <dt>Configuration</dt>
            <dd>Planning draft</dd>
          </div>
          {device.notes ? (
            <div className="property-list__planning-notes">
              <dt>Planning notes</dt>
              <dd>{device.notes}</dd>
            </div>
          ) : null}
        </dl>
      </section>
      <button type="button" className="full-button" onClick={() => onAddInterface?.(device.id)}>
        <ExternalLink size={14} /> Add interface or VLAN
      </button>
    </>
  );
}

export function Inspector({
  selection,
  sites,
  link,
  onEdit,
  onAddDevice,
  onAddInterface,
  rfCalculations = [],
  rfCalculationCommitOrder = new Map(),
  unitSystem = "metric",
}: InspectorProps) {
  const selectedSite =
    selection.kind === "site" ? sites.find((site) => site.id === selection.id) : null;
  return (
    <aside className="inspector" aria-label="Selected object inspector">
      {selectedSite ? (
        <SiteInspector
          site={selectedSite}
          onEdit={onEdit}
          onAddDevice={onAddDevice}
          unitSystem={unitSystem}
        />
      ) : null}
      {selection.kind === "device" ? (
        <DeviceInspector
          sites={sites}
          deviceId={selection.id}
          onEdit={onEdit}
          onAddInterface={onAddInterface}
        />
      ) : null}
      {selection.kind === "link" && link ? (
        <LinkInspector
          link={link}
          sites={sites}
          onEdit={onEdit}
          calculations={rfCalculations}
          calculationCommitOrder={rfCalculationCommitOrder}
          unitSystem={unitSystem}
        />
      ) : null}
      {selection.kind === "project" || (selection.kind === "link" && !link) ? (
        <EmptyState
          className="empty-inspector"
          icon={<Waypoints size={24} />}
          title="No link selected"
          body="Add or import sites, then use Plan link to create an RF path."
        />
      ) : null}
    </aside>
  );
}
