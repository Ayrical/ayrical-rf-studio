import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  buildLinkEngineeringResults,
  type EngineeringResultPresentation,
} from "../domain/engineeringResults";
import { EngineeringReadiness } from "./EngineeringReadiness";

const missingResults = buildLinkEngineeringResults({
  frequencyGigahertz: 11,
  pathLengthKilometers: 30,
});

function calculated(id: EngineeringResultPresentation["id"]): EngineeringResultPresentation {
  const base = missingResults.find((result) => result.id === id);
  if (!base) throw new Error("Missing fixture model");
  return {
    ...base,
    status: "calculated",
    primaryValue: id === "multipath" ? "0.01234% worst month" : "12.34 dB",
    requiredInputs: [],
  };
}

describe("EngineeringReadiness", () => {
  it("deduplicates shared evidence and groups next actions by the source users need to obtain", () => {
    render(<EngineeringReadiness results={missingResults} savedStatuses={{}} />);
    expect(screen.getAllByText("Not calculated")).toHaveLength(3);
    const evidence = screen.getByRole("region", { name: "Missing evidence" });
    for (const name of [
      "Terrain data",
      "Site survey",
      "Radio and antenna data",
      "Climate and planning choices",
    ]) {
      expect(within(evidence).getByRole("heading", { name })).toBeVisible();
    }
    expect(within(evidence).getAllByText(/Load a complete terrain profile/)).toHaveLength(1);
    expect(
      within(evidence).getByText(/Supply the fade margin from an approved link budget/),
    ).toBeVisible();
    expect(within(evidence).getByText(/Supply sourced atmospheric bending data/)).toBeVisible();
    expect(evidence.textContent).not.toMatch(
      /terrainEvidence|inputs\.|geoclimaticFactorWorstMonthPercent/,
    );
    expect(screen.queryByText("Preview available")).not.toBeInTheDocument();
  });

  it("distinguishes unsupported conditions from missing data or a failed execution", () => {
    const unsupported = buildLinkEngineeringResults(
      { frequencyGigahertz: 11, pathLengthKilometers: 30 },
      {
        clutter: {
          percentageLocations: 50,
          clutteredTerminalCount: 2,
          environment: "urban-or-suburban",
          terminalHeightCondition: "well-below-clutter",
          underlyingModelClutterAccounting: "already-accounted",
        },
      },
    );
    render(<EngineeringReadiness results={unsupported} savedStatuses={{}} />);
    const clutter = screen.getByRole("article", { name: "Trees and buildings near antennas" });
    expect(within(clutter).getByText("Not supported")).toBeVisible();
    expect(
      within(clutter).getByText(/Adding more inputs alone may not resolve this/),
    ).toBeVisible();
    expect(within(clutter).queryByText("Not calculated")).not.toBeInTheDocument();
    expect(within(clutter).queryByText("Failed")).not.toBeInTheDocument();
  });

  it("does not present a preview number as usable when the saved evidence failed or needs updating", () => {
    render(
      <EngineeringReadiness
        results={[calculated("multipath"), calculated("diffraction")]}
        savedStatuses={{ multipath: "failed", diffraction: "stale" }}
      />,
    );
    expect(screen.getByText("Failed")).toBeVisible();
    expect(screen.getByText(/Try the calculation again/)).toBeVisible();
    expect(screen.getByText("Needs updating")).toBeVisible();
    expect(screen.getByText(/Recalculate and record it for the current link/)).toBeVisible();
    expect(screen.queryByText("0.01234% worst month")).not.toBeInTheDocument();
    expect(screen.queryByText("12.34 dB")).not.toBeInTheDocument();
  });

  it.each([
    "blocked",
    "partial",
  ] as const)("withholds a transient number while the saved result is %s", (status) => {
    render(
      <EngineeringReadiness
        results={[calculated("multipath")]}
        savedStatuses={{ multipath: status }}
      />,
    );
    expect(screen.getByText("Saved result incomplete")).toBeVisible();
    expect(screen.getByText(/Review its missing evidence in Engineering details/)).toBeVisible();
    expect(screen.queryByText("0.01234% worst month")).not.toBeInTheDocument();
    expect(screen.queryByText("Preview available")).not.toBeInTheDocument();
  });

  it("keeps calculated values with their limits rather than turning estimates into an overall pass", () => {
    render(
      <EngineeringReadiness
        results={[calculated("multipath"), calculated("diffraction"), calculated("clutter")]}
        savedStatuses={{}}
      />,
    );
    expect(screen.getByText("0.01234% worst month")).toBeVisible();
    expect(screen.getByText(/does not predict annual service availability/)).toBeVisible();
    expect(screen.getByText(/not a measurement of these sites/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Missing evidence" })).not.toBeInTheDocument();
  });

  it("does not expose a new backend path when no plain-language mapping exists", () => {
    render(
      <EngineeringReadiness
        results={[
          {
            ...calculated("clutter"),
            status: "missing-input",
            requiredInputs: [{ field: "inputs.futureField", label: "futureField" }],
          },
        ]}
        savedStatuses={{}}
      />,
    );
    expect(screen.getByText(/Additional model information is needed/)).toBeVisible();
    expect(screen.queryByText(/futureField/)).not.toBeInTheDocument();
  });
});
