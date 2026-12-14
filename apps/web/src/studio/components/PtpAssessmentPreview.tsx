import type { AssessmentArtifact } from "../domain/exportWorkflow";
import "./PtpAssessmentPreview.css";

const PRIORITIES = {
  "resolve-evidence": "Resolve evidence",
  "complete-design": "Complete design",
  "external-review": "Engineering and field review",
};

export function PtpAssessmentPreview({ artifact }: { artifact: AssessmentArtifact }) {
  const { report } = artifact;
  return (
    <section className="ptp-review" aria-label="PTP design review">
      <p>
        <strong>{report.scenarios.map(({ name }) => name).join(", ") || "No scenario"}</strong>
        {" · "}Revision {report.sourceRevision}
      </p>
      <p>
        Recorded engineering evidence. Availability and capacity are not established by this review.
      </p>
      {report.bom.procurementLines.length > 0 ? (
        <p>
          Catalog part numbers in this report are synthetic. Do not use them to order equipment.
        </p>
      ) : null}
      <h4>Review priorities</h4>
      <ol className="ptp-review__actions">
        {report.actions.slice(0, 5).map((action) => (
          <li key={`${action.code}:${action.linkId ?? "project"}:${action.message}`}>
            <strong>{PRIORITIES[action.priority]}</strong>
            <span>{action.message}</span>
          </li>
        ))}
      </ol>
      {report.actions.length > 5 ? (
        <details>
          <summary>{report.actions.length - 5} more review items</summary>
          <ol start={6} className="ptp-review__actions">
            {report.actions.slice(5).map((action) => (
              <li key={`${action.code}:${action.linkId ?? "project"}:${action.message}`}>
                <strong>{PRIORITIES[action.priority]}</strong>
                <span>{action.message}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      <h4>Recorded link results</h4>
      {report.links.length === 0 ? <p>No point-to-point links in this scenario.</p> : null}
      {report.links.map((link) => (
        <details key={link.linkId} className="ptp-review__link">
          <summary>
            {link.name}
            <small>
              {link.evidence.some(({ metrics }) => metrics.length > 0)
                ? "Recorded results available"
                : "No current numeric results"}
            </small>
          </summary>
          <p>{link.endpoints.join(" → ")}</p>
          {link.evidence.map((evidence) => (
            <div key={evidence.calculationId} className="ptp-review__evidence">
              <strong>{evidence.model.id.replaceAll("-", " ")}</strong>
              <span>{evidence.status}</span>
              <dl>
                {evidence.metrics.map((metric) => (
                  <div key={metric.label}>
                    <dt>{metric.label}</dt>
                    <dd>
                      {metric.value.toLocaleString(undefined, { maximumSignificantDigits: 6 })}{" "}
                      {metric.unit}
                    </dd>
                  </div>
                ))}
              </dl>
              {evidence.warningCount > 0 ? (
                <p>{evidence.warningCount} model warning(s) require review.</p>
              ) : null}
              {evidence.limitations.map((limitation) => (
                <p key={limitation}>{limitation}</p>
              ))}
            </div>
          ))}
        </details>
      ))}
      {report.excludedNonPtpLinkCount > 0 ? (
        <p>{report.excludedNonPtpLinkCount} non-PTP link(s) are outside this assessment.</p>
      ) : null}
      <details className="ptp-review__document">
        <summary tabIndex={0}>Full handoff text, sources, and equipment</summary>
        <textarea
          aria-label="Full design review text"
          readOnly
          rows={12}
          value={artifact.content}
        />
      </details>
    </section>
  );
}
