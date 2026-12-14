import { calculationCommitOrder, currentSnapshot } from "@ayrical-rf/project-core";
import { generatePtpAssessment } from "@ayrical-rf/report-core";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { PtpAssessmentPreview } from "./PtpAssessmentPreview";

it("keeps a rare nonzero outage visibly distinct from zero in the human review", () => {
  const ledger = createDemoLedger();
  const snapshot = currentSnapshot(ledger);
  const report = generatePtpAssessment(snapshot.state, "2026-09-04T00:00:00Z", {
    sourceRevision: snapshot.revision,
    calculationCommitOrder: calculationCommitOrder(ledger),
  });
  const link = report.links[0];
  if (!link) throw new Error("Expected the demo's PTP link");
  link.evidence = [
    {
      calculationId: "rare-outage",
      designId: "design",
      designRevision: 1,
      model: { id: "propagation", version: "test", implementation: "test" },
      status: "complete",
      inputChecksum: "test",
      dependencyFingerprint: "test",
      metrics: [{ label: "Annual BER propagation outage estimate", value: 0.00001, unit: "%" }],
      assumptions: {},
      missingInputs: [],
      limitations: [],
      references: [],
      warningCount: 0,
    },
  ];
  render(
    <PtpAssessmentPreview
      artifact={{
        report,
        content: "Recorded probability: 0.00001%",
        fileExtension: ".md",
        mediaType: "text/markdown",
        securityProfile: "customer",
        includedSites: 2,
        includedLinks: 1,
        warnings: [],
      }}
    />,
  );
  expect(screen.getByText("0.00001 %")).toBeInTheDocument();
  expect(screen.queryByText("0 %")).not.toBeInTheDocument();
});
