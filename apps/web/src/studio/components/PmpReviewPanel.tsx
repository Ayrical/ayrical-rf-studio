import type { ProjectLedger } from "@ayrical-rf/project-core";
import { useMemo } from "react";
import { buildPmpReview } from "../domain/pmpReview";
import { ModalDialog } from "./ModalDialog";
import { StatusBanner } from "./StatusBanner";
import "./PmpReviewPanel.css";

interface PmpReviewPanelProps {
  open: boolean;
  ledger: ProjectLedger;
  scenarioId: string;
  onClose: () => void;
}
const number = (value: number) => value.toLocaleString(undefined, { maximumSignificantDigits: 4 });

export function PmpReviewPanel({ open, ledger, scenarioId, onClose }: PmpReviewPanelProps) {
  const view = useMemo(() => buildPmpReview(ledger, scenarioId), [ledger, scenarioId]);
  if (!open) return null;
  return (
    <ModalDialog
      open
      title="PMP results"
      description={`${view.scenarioName} · Latest saved evaluation for each point-to-multipoint sector.`}
      className="pmp-review"
      onDismiss={onClose}
      footer={(dismiss) => (
        <button type="button" className="btn btn--secondary" onClick={dismiss}>
          Close
        </button>
      )}
    >
      <StatusBanner
        status="info"
        label="Downlink planning estimates"
        detail="These results use supplied path loss, interference and equipment modes with a weighted airtime model. They do not establish service availability, uplink performance or vendor scheduler behavior."
      />
      {view.sectors.length === 0 ? (
        <section className="pmp-review__section">
          <h3>No saved PMP evaluations</h3>
          <p>
            Ask your agent to evaluate a sector in {view.scenarioName}, with sourced propagation,
            antenna, interference and capacity inputs. Its saved results will appear here for
            review.
          </p>
          <p>
            Agent tools: <code>rf pmp evaluate</code> in the CLI or <code>evaluate_pmp_sector</code>{" "}
            through MCP.
          </p>
        </section>
      ) : (
        view.sectors.map(({ record, name, current, subscribers }, index) => (
          <section
            key={record.id}
            className="pmp-review__section"
            aria-labelledby={`pmp-sector-${index}`}
          >
            <h3 id={`pmp-sector-${index}`}>
              {name} · {number(record.inputs.sector.frequencyMHz)} MHz ·{" "}
              {number(record.inputs.sector.ap.azimuthDeg)}° azimuth
            </h3>
            {!current ? (
              <StatusBanner
                status="stale"
                label="Results need a new evaluation"
                detail="The saved evidence no longer matches this scenario or was marked stale. Numerical results are withheld. Ask your agent to evaluate this sector again using its current sites and equipment."
              />
            ) : (
              <>
                <p>
                  {number(record.outputs.aggregate.throughputMbps)} Mbps estimated application
                  goodput against {number(record.outputs.aggregate.demandMbps)} Mbps associated
                  demand.
                </p>
                <section
                  className="pmp-review__scroll"
                  aria-label={`${name} ${number(record.inputs.sector.frequencyMHz)} MHz ${number(record.inputs.sector.ap.azimuthDeg)} degrees subscriber results`}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the full subscriber table.
                  tabIndex={0}
                >
                  <table>
                    <caption>
                      Subscriber downlink results · airtime is a share of the full frame
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Subscriber</th>
                        <th scope="col">Association</th>
                        <th scope="col">SINR (dB)</th>
                        <th scope="col">Goodput / demand (Mbps)</th>
                        <th scope="col">Airtime</th>
                        <th scope="col">Requested minimum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subscribers.map(({ name: subscriberName, input, result }) => (
                        <tr key={result.subscriberId}>
                          <th scope="row">{subscriberName}</th>
                          <td>
                            {result.state === "associated"
                              ? "Associated"
                              : result.state === "candidate"
                                ? "Candidate"
                                : "Rejected"}
                          </td>
                          <td>{number(result.sinrDb)}</td>
                          <td>
                            {number(result.capacityContributionMbps)} / {number(input.demandMbps)}
                          </td>
                          <td>{number(result.airtimeFraction * 100)}%</td>
                          <td>
                            {number(input.slaMinimumMbps)} Mbps ·{" "}
                            {result.slaMet ? "Met in model" : "Not met"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
                <p>
                  SINR compares the desired signal with noise and interference. Candidate and
                  rejected subscribers receive no scheduled goodput.
                </p>
                <h4>Assumptions and gaps</h4>
                <p>
                  Mean estimates over {number(record.inputs.capacity.windowSeconds)} seconds, with{" "}
                  {number(record.inputs.sector.downlinkDutyFraction * 100)}% downlink airtime and a{" "}
                  {number(record.inputs.capacity.upstreamLimitMbps)} Mbps shared upstream limit.
                  Payload efficiency is {number(record.inputs.capacity.payloadEfficiency * 100)}%
                  and retransmission efficiency is{" "}
                  {number(record.inputs.capacity.retransmissionEfficiency * 100)}%. Antenna cuts,
                  propagation and equipment modes are supplied inputs.
                </p>
                <ul>
                  {[
                    ...new Set([
                      ...record.outputs.warnings,
                      ...subscribers.flatMap(({ result }) => result.warnings),
                    ]),
                  ].map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </>
            )}
            <details>
              <summary>Saved evidence and sources</summary>
              <dl>
                <dt>Evaluation</dt>
                <dd>{record.id}</dd>
                <dt>Sector</dt>
                <dd>{record.inputs.sector.id}</dd>
                <dt>Evidence origin</dt>
                <dd>{record.provenance.source ?? "Not recorded"}</dd>
                <dt>Recorded</dt>
                <dd>{record.provenance.recordedAt}</dd>
                <dt>Input checksum</dt>
                <dd>{record.inputChecksum}</dd>
                <dt>Output checksum</dt>
                <dd>{record.outputChecksum}</dd>
                <dt>Capacity basis</dt>
                <dd>
                  {record.inputs.capacity.assumptions.source} ·{" "}
                  {record.inputs.capacity.assumptions.revision}
                </dd>
                <dt>Interference timing and load</dt>
                <dd>{record.inputs.interference.timingAndLoad}</dd>
              </dl>
              <h4>Supplied hardware and mode sources</h4>
              <ul>
                {[
                  {
                    id: "access-point",
                    label: `Access point: ${name}`,
                    terminal: record.inputs.sector.ap,
                  },
                  ...subscribers.map((subscriber) => ({
                    id: `subscriber-${subscriber.result.subscriberId}`,
                    label: subscriber.name,
                    terminal: subscriber.input.terminal,
                  })),
                ].map(({ id, label, terminal }) => (
                  <li key={id}>
                    {label}
                    <ul>
                      <li>
                        Radio: {terminal.radio.id} · {terminal.radio.revision} ·{" "}
                        {terminal.radio.source}
                      </li>
                      <li>
                        Antenna: {terminal.antenna.id} · {terminal.antenna.revision} ·{" "}
                        {terminal.antenna.source}
                      </li>
                    </ul>
                  </li>
                ))}
                {current
                  ? subscribers.map(({ name: subscriberName, result }) => {
                      const mode = record.inputs.capacity.modes.find(
                        ({ id }) => id === result.modeId,
                      );
                      return mode ? (
                        <li key={`mode-${result.subscriberId}`}>
                          {subscriberName} selected mode: {mode.id} · {mode.source.id} ·{" "}
                          {mode.source.revision} · {mode.source.source}
                        </li>
                      ) : null;
                    })
                  : null}
              </ul>
              <ul>
                {record.inputs.associations.map((association) => (
                  <li key={association.subscriberId}>
                    {
                      subscribers.find(
                        ({ result }) => result.subscriberId === association.subscriberId,
                      )?.name
                    }
                    : {association.path.model} · {association.path.source} ·{" "}
                    {association.path.revision}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        ))
      )}
    </ModalDialog>
  );
}
