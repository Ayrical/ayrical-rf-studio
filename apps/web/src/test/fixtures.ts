/**
 * Fixtures built with `@ayrical-rf/project-core` and validated with the same zod
 * schemas the server answers with. A hand-written literal that drifts from the
 * real project schema would let the viewer's tests pass against data the service
 * can never send, so `projectHead()` parses what it returns.
 */

import {
  type MeResponse,
  meResponseSchema,
  type ProjectSummary,
  projectSummarySchema,
  type RemoteProjectHead,
  remoteProjectHeadSchema,
} from "@ayrical-rf/cloud-api";
import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentSnapshot,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_SCHEMA_VERSION,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
  type RfLink,
  type Scenario,
  type Site,
  stateAtRevision,
} from "@ayrical-rf/project-core";

const RECORDED_AT = "2026-08-01T00:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:test", recordedAt: RECORDED_AT };
const sha = (seed: string) => seed.repeat(64).slice(0, 64);

export const BASELINE = "scenario:baseline";
export const VARIANT = "scenario:variant";

function site(
  id: string,
  scenarioId: string,
  name: string,
  latitude: number,
  longitude: number,
): Site {
  return {
    id,
    scenarioId,
    name,
    location: { latitude, longitude },
    structureType: "tower",
    structureHeightM: 45,
    tags: [],
    provenance,
  };
}

function rfLink(
  id: string,
  scenarioId: string,
  name: string,
  siteA: string,
  siteB: string,
  overrides: Partial<RfLink> = {},
): RfLink {
  const link: RfLink = {
    id,
    scenarioId,
    name,
    kind: "ptp",
    endpointA: { siteId: siteA, antennaHeightM: 40 },
    endpointB: { siteId: siteB, antennaHeightM: 38 },
    frequencyMHz: 11_200,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
    ...overrides,
  };
  // `frequencyMHz` is absent, not undefined, on a link whose band is unresolved:
  // `exactOptionalPropertyTypes` and the project schema both mean absent.
  if (link.unresolvedInputs?.some(({ path }) => path === "frequencyMHz")) delete link.frequencyMHz;
  return link;
}

const variantScenario: Scenario = {
  id: VARIANT,
  name: "Ridge relay",
  state: "draft",
  baseScenarioId: BASELINE,
  provenance,
};

/**
 * Two scenarios that differ in both directions: the variant drops one baseline
 * site and adds a relay, so a scenario switch must change what the map draws and
 * a comparison must show a non-zero delta in both columns.
 */
export function projectState(): ProjectState {
  const state = createEmptyProject({
    projectId: "local:denver",
    name: "Denver backhaul",
    createdAt: RECORDED_AT,
    actorId: "user:test",
    scenarioId: BASELINE,
  });
  const baseline = state.scenarios[0] as Scenario;
  return {
    ...state,
    scenarios: [{ ...baseline, name: "Baseline", state: "approved" }, variantScenario],
    sites: [
      site("site:lookout", BASELINE, "Lookout Mountain", 39.7326, -105.2409),
      site("site:capitol", BASELINE, "Capitol Hill", 39.7392, -104.9847),
      site("site:green", BASELINE, "Green Mountain", 39.6822, -105.1546),
      site("site:ridge", VARIANT, "Ridge Relay", 39.7101, -105.1502),
      site("site:capitol-v", VARIANT, "Capitol Hill", 39.7392, -104.9847),
    ],
    rfLinks: [
      rfLink(
        "link:lookout-capitol",
        BASELINE,
        "Lookout ↔ Capitol",
        "site:lookout",
        "site:capitol",
        {
          state: "live",
        },
      ),
      rfLink("link:green-capitol", BASELINE, "Green ↔ Capitol", "site:green", "site:capitol"),
      rfLink("link:ridge-capitol", VARIANT, "Ridge ↔ Capitol", "site:ridge", "site:capitol-v", {
        unresolvedInputs: [{ path: "frequencyMHz", reason: "Source left the band unstated" }],
      }),
    ],
  };
}

/** Genuine immutable history, including a named milestone used by the editor route tests. */
export function projectLedger(): ProjectLedger {
  let ledger = createProjectLedger(projectState(), RECORDED_AT);
  for (let revision = 1; revision <= 11; revision++) {
    const snapshot = currentSnapshot(ledger);
    ledger = commitTransaction(
      ledger,
      [
        {
          type: "update-project",
          project: { ...snapshot.state.project, description: `Audited revision ${revision}` },
        },
      ],
      {
        transactionId: `transaction:fixture-${revision}`,
        actorId: "user:test",
        actorType: "human",
        occurredAt: RECORDED_AT,
        expectedRevision: revision - 1,
        reason: `Record project note ${revision}`,
      },
    );
  }
  return createNamedRevision(
    ledger,
    { name: "Review baseline", scenarioId: BASELINE },
    {
      transactionId: "transaction:review-baseline",
      actorId: "user:test",
      actorType: "human",
      occurredAt: RECORDED_AT,
      expectedRevision: 11,
    },
  );
}

export function projectHead(ledger = projectLedger()): RemoteProjectHead {
  const snapshot = currentSnapshot(ledger);
  return remoteProjectHeadSchema.parse({
    revision: snapshot.revision,
    state: snapshot.state,
    snapshotChecksum: checksum(snapshot.state),
    stateSha256: sha("b"),
  });
}

export function projectCheckpoint(ledger = projectLedger()) {
  const genesis = ledger.snapshots.find(({ revision }) => revision === 0);
  if (!genesis) throw new Error("Fixture has no genesis");
  return {
    revision: 0,
    state: genesis.state,
    snapshotChecksum: genesis.checksum,
    stateSha256: sha("b"),
    createdAt: genesis.createdAt,
  };
}

export function projectTransactions(after: number, ledger = projectLedger()) {
  return {
    commits: ledger.transactions
      .filter(({ committedRevision }) => committedRevision > after)
      .slice(0, 7)
      .map((transaction) => {
        const { chainChecksum: _, ...portable } = transaction;
        return {
          transaction: portable,
          snapshotChecksum: checksum(stateAtRevision(ledger, transaction.committedRevision)),
        };
      }),
    headRevision: currentSnapshot(ledger).revision,
  };
}

export function projectSummary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return projectSummarySchema.parse({
    id: "project:denver-backhaul",
    orgId: "org:mountain",
    localProjectId: "local:denver",
    name: "Denver backhaul",
    lifecycleState: "approved",
    portableFormat: PORTABLE_FORMAT,
    portableFormatVersion: PORTABLE_FORMAT_VERSION,
    projectSchemaVersion: PROJECT_SCHEMA_VERSION,
    currentRevision: 12,
    createdBy: "user:test",
    createdAt: RECORDED_AT,
    updatedAt: "2026-08-20T09:00:00.000Z",
    scenarios: [
      { externalId: BASELINE, name: "Baseline", state: "approved", headRevision: 12 },
      { externalId: VARIANT, name: "Ridge relay", state: "draft", headRevision: 12 },
    ],
    ...overrides,
  });
}

export function me(organizationCount = 1): MeResponse {
  const organizations = [
    { id: "org:mountain", slug: "mountain", name: "Mountain Wireless" },
    { id: "org:plains", slug: "plains", name: "Plains Broadband" },
  ]
    .slice(0, organizationCount)
    .map((organization) => ({ ...organization, role: "viewer" as const }));
  return meResponseSchema.parse({
    user: { id: "user:test", email: "planner@example.com", name: "Planner" },
    organizations,
  });
}
