import { type FormEvent, useEffect, useRef, useState } from "react";
import type { RunSplat, SplatResult } from "../domain/projectWorkspace";
import type { PlannedLink, Site } from "../types";
import { ModalDialog } from "./ModalDialog";
import "./SplatDialog.css";

interface SplatDialogProps {
  run: RunSplat | null;
  sites: readonly Site[];
  link: PlannedLink | null;
  scenario: { id: string; name: string };
  onClose: () => void;
}

export function SplatDialog({ run, sites, link, scenario, onClose }: SplatDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<SplatResult>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!run || busy) return;
    const data = new FormData(event.currentTarget);
    const fromSiteId = String(data.get("from"));
    const toSiteId = String(data.get("to"));
    if (fromSiteId === toSiteId) {
      setError("Choose two different sites for this path.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setResult(undefined);
    setBusy(true);
    try {
      setResult(
        await run(
          {
            fromSiteId,
            toSiteId,
            scenarioId: scenario.id,
            txHeightM: Number(data.get("txHeightM")),
            rxHeightM: Number(data.get("rxHeightM")),
            frequencyMhz: Number(data.get("frequencyMhz")),
            model: data.get("model") === "itm" ? "itm" : "itwom",
          },
          controller.signal,
        ),
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : "SPLAT! could not finish the study.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalDialog
      open
      title="SPLAT! path study"
      description={`${scenario.name} · Point-to-point terrain analysis`}
      onDismiss={onClose}
      className="splat"
    >
      {!run ? (
        <p>
          Restart the local workspace with <code>--splat-terrain /path/to/sdf</code> and install
          SPLAT! to run a path study.
        </p>
      ) : sites.length < 2 ? (
        <p>Add two sites to this scenario before analyzing a radio path.</p>
      ) : (
        <form
          onSubmit={analyze}
          onChange={() => {
            setResult(undefined);
            setError(undefined);
          }}
        >
          <fieldset disabled={busy}>
            {(["Transmitter", "Receiver"] as const).map((role, i) => (
              <div key={role}>
                <label className="field">
                  {role}
                  <select
                    name={i === 0 ? "from" : "to"}
                    className="field__control"
                    defaultValue={link?.endpointIds[i] ?? sites[i]?.id}
                    required
                  >
                    {sites.map((site) => (
                      <option key={site.id} value={site.id}>
                        {site.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {role} height (m AGL)
                  <input
                    className="field__control"
                    name={i === 0 ? "txHeightM" : "rxHeightM"}
                    type="number"
                    min="0.5"
                    max="3000"
                    step="any"
                    defaultValue={link?.antennaHeightsMetersAgl?.[i]}
                    required
                  />
                </label>
              </div>
            ))}
            <div>
              <label className="field">
                Frequency (MHz)
                <input
                  className="field__control"
                  name="frequencyMhz"
                  type="number"
                  min="20"
                  max="20000"
                  step="any"
                  defaultValue={link ? link.frequencyGhz * 1000 : undefined}
                  required
                />
              </label>
              <label className="field">
                Propagation model
                <select className="field__control" name="model" required>
                  <option value="itm">ITM (Longley–Rice)</option>
                  <option value="itwom">ITWOM</option>
                </select>
              </label>
            </div>
            <button type="submit" className="btn btn--primary">
              {busy ? "Running SPLAT!…" : "Run analysis"}
            </button>
          </fieldset>
          <p>Runs on this computer. Results are estimates and are not saved to the plan.</p>
          {error ? (
            <p role="alert" className="field__error">
              {error}
            </p>
          ) : null}
          {result ? (
            <section className="splat__result">
              <p role="status">
                {result.model.toUpperCase()} path loss{" "}
                <strong>{result.pathLossDb.toFixed(2)} dB</strong>
              </p>
              {result.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
              <details>
                <summary>Full SPLAT! report</summary>
                <pre>{result.report}</pre>
              </details>
              <details>
                <summary>Model inputs and terrain sources</summary>
                <pre>{JSON.stringify(result.provenance, null, 2)}</pre>
              </details>
            </section>
          ) : null}
        </form>
      )}
    </ModalDialog>
  );
}
