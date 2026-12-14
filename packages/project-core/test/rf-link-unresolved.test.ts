import { describe, expect, it } from "vitest";
import {
  createEmptyProject,
  ProjectValidationError,
  type Provenance,
  type RfLink,
  rfDependencyFingerprint,
  rfLinkSchema,
  unresolvedRfLinkInputs,
} from "../src/index.js";

/**
 * An RF link may omit a required engineering value only by naming the omission. That single rule
 * keeps three states apart — resolved, unresolved, and inapplicable — which is what lets every
 * downstream model fail closed instead of substituting a default for a value nobody has chosen.
 */

const NOW = "2026-08-11T00:00:00.000Z";
const provenance: Provenance = { method: "import", actorId: "user:importer", recordedAt: NOW };

function link(overrides: Partial<RfLink> = {}): Record<string, unknown> {
  return {
    id: "link:ab",
    scenarioId: "baseline",
    name: "A-B",
    kind: "ptp",
    endpointA: { siteId: "site:a", antennaHeightM: 20 },
    endpointB: { siteId: "site:b", antennaHeightM: 20 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
    ...overrides,
  };
}

/** The validator reports every issue in one error, so intent is asserted against the issue list. */
function issueMessages(value: unknown): string[] {
  try {
    rfLinkSchema.parse(value);
  } catch (error) {
    if (error instanceof ProjectValidationError)
      return error.issues.map(({ path, message }) => `${path} ${message}`);
    throw error;
  }
  throw new Error("Expected the RF link to be rejected");
}

describe("unresolved RF link inputs", () => {
  it("rejects a link that simply omits a required engineering value", () => {
    const { frequencyMHz: _omitted, ...withoutFrequency } = link();
    expect(issueMessages(withoutFrequency)).toContainEqual(
      expect.stringContaining("recorded in unresolvedInputs as 'frequencyMHz'"),
    );
  });

  it("accepts the same omission when it is recorded as unresolved", () => {
    const { frequencyMHz: _omitted, ...withoutFrequency } = link();
    const parsed = rfLinkSchema.parse({
      ...withoutFrequency,
      unresolvedInputs: [
        {
          path: "frequencyMHz",
          reason: "The source states no operating frequency.",
          sourceValue: "None",
        },
      ],
    });
    expect(parsed.frequencyMHz).toBeUndefined();
    expect(unresolvedRfLinkInputs(parsed)).toEqual(["frequencyMHz"]);
  });

  it("rejects a value that is both resolved and recorded as unresolved", () => {
    expect(
      issueMessages(
        link({
          unresolvedInputs: [{ path: "frequencyMHz", reason: "Contradicts the stored value." }],
        }),
      ),
    ).toContainEqual(expect.stringContaining("must not also be recorded"));
  });

  it("rejects an unresolved path outside the closed list so free text cannot excuse an omission", () => {
    expect(
      issueMessages(
        link({
          unresolvedInputs: [{ path: "frequency", reason: "Typo instead of a real field path." }],
        } as unknown as Partial<RfLink>),
      ),
    ).toContainEqual(expect.stringContaining("must be one of"));
  });

  it("distinguishes an unresolved reference from one the source never named", () => {
    const { frequencyMHz: _omitted, ...withoutFrequency } = link();
    const parsed = rfLinkSchema.parse({
      ...withoutFrequency,
      unresolvedInputs: [
        {
          path: "endpointA.antennaEquipmentId",
          reason: "The vendor antenna GUID matches no catalog record.",
          sourceValue: "cf7f457e-6015-4021-bc6b-422cfa1f287f",
        },
        { path: "frequencyMHz", reason: "The source states no operating frequency." },
      ],
    });
    // Endpoint B named no antenna at all, so it carries neither a value nor an unresolved entry.
    expect(parsed.endpointA.antennaEquipmentId).toBeUndefined();
    expect(parsed.unresolvedInputs?.map(({ path }) => path)).toContain(
      "endpointA.antennaEquipmentId",
    );
    expect(parsed.unresolvedInputs?.map(({ path }) => path)).not.toContain(
      "endpointB.antennaEquipmentId",
    );
    expect(parsed.endpointB.antennaEquipmentId).toBeUndefined();
  });

  it("changes the dependency fingerprint when an unresolved input is later resolved", () => {
    const state = createEmptyProject({
      projectId: "project:unresolved",
      name: "Unresolved",
      createdAt: NOW,
      actorId: provenance.actorId,
    });
    state.sites.push(
      {
        id: "site:a",
        scenarioId: "baseline",
        name: "A",
        location: { latitude: 35, longitude: -106 },
        tags: [],
        provenance,
      },
      {
        id: "site:b",
        scenarioId: "baseline",
        name: "B",
        location: { latitude: 35.1, longitude: -106.1 },
        tags: [],
        provenance,
      },
    );
    const { frequencyMHz: _omitted, ...withoutFrequency } = link();
    state.rfLinks.push(
      rfLinkSchema.parse({
        ...withoutFrequency,
        unresolvedInputs: [
          { path: "frequencyMHz", reason: "The source states no operating frequency." },
        ],
      }),
    );
    const unresolvedFingerprint = rfDependencyFingerprint(state, "link:ab");
    state.rfLinks[0] = rfLinkSchema.parse(link());
    // Resolving the input must stale every record derived from the unresolved link, exactly as
    // editing any other engineering field does.
    expect(rfDependencyFingerprint(state, "link:ab")).not.toBe(unresolvedFingerprint);
  });
});
