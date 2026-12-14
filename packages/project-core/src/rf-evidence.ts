import type { ProjectLedger, ProjectState, RfCalculationRecord, RfLink } from "./domain.js";
import { effectiveRfCalculation } from "./rf-integrity.js";

const EMPTY_CALCULATION_COMMIT_ORDER: ReadonlyMap<string, number> = new Map();

export function calculationCommitOrder(ledger: ProjectLedger): ReadonlyMap<string, number> {
  const order = new Map<string, number>();
  let position = 0;
  for (const transaction of ledger.transactions) {
    for (const event of transaction.events) {
      position += 1;
      if (event.type === "entity.upserted" && event.entityType === "rfCalculation")
        order.set(event.after.id, position);
    }
  }
  return order;
}

function compareCalculationOrder(
  left: RfCalculationRecord,
  right: RfCalculationRecord,
  commitOrder: ReadonlyMap<string, number>,
): number {
  const leftCommitOrder = commitOrder.get(left.id);
  const rightCommitOrder = commitOrder.get(right.id);
  if (leftCommitOrder !== undefined || rightCommitOrder !== undefined) {
    const order = (leftCommitOrder ?? -1) - (rightCommitOrder ?? -1);
    return order !== 0 ? order : left.id.localeCompare(right.id);
  }
  const timeOrder = (left.calculatedAt ?? left.provenance.recordedAt).localeCompare(
    right.calculatedAt ?? right.provenance.recordedAt,
  );
  if (timeOrder !== 0) return timeOrder;
  if (left.designRevision !== right.designRevision)
    return left.designRevision - right.designRevision;
  return left.id.localeCompare(right.id);
}

/**
 * Select the authoritative latest calculation from an already scoped set.
 *
 * Ledger commit order is authoritative when present because record timestamps can be
 * supplied by clients and need not reflect transaction order. Timestamp, design
 * revision, and id provide deterministic fallback ordering for detached records.
 */
export function latestRfCalculation(
  calculations: readonly RfCalculationRecord[],
  commitOrder: ReadonlyMap<string, number> = EMPTY_CALCULATION_COMMIT_ORDER,
): RfCalculationRecord | undefined {
  let latest: RfCalculationRecord | undefined;
  for (const calculation of calculations) {
    if (!latest || compareCalculationOrder(latest, calculation, commitOrder) < 0)
      latest = calculation;
  }
  return latest;
}

/** Select before checking status: a failed retry must never reveal an older success. */
export function currentScalarLinkBudget(
  state: ProjectState,
  link: RfLink,
  order: ReadonlyMap<string, number>,
): RfCalculationRecord | undefined {
  const latest = latestRfCalculation(
    state.rfCalculations.filter(
      (record) => record.rfLinkId === link.id && record.model.id === "scalar-link-budget",
    ),
    order,
  );
  if (!latest) return undefined;
  const record = effectiveRfCalculation(state, latest);
  if (record.status !== "complete" && record.status !== "partial") return undefined;
  const design = state.rfDesigns.find(({ id }) => id === record.designId);
  if (!design || design.status === "superseded") return undefined;
  // Earlier clients could submit a scalar budget with values contradicting its design.
  // A current fingerprint alone does not make that result a budget for the visible link.
  const declared = [
    ["transmitPowerDbm", link.txPowerDbm],
    ["transmitPowerDbm", design.endpointA.radio.txPowerDbm],
    ["transmitterAntennaGainDbi", design.endpointA.antenna.gainDbi],
    ["receiverAntennaGainDbi", design.endpointB.antenna.gainDbi],
    ["receiverSensitivityDbm", design.endpointB.radio.receiverThresholdDbm],
  ] as const;
  if (declared.some(([key, value]) => value !== undefined && record.inputs[key] !== value))
    return undefined;
  // Design chains have separate feeder/connector/miscellaneous buckets, whereas
  // the scalar model exposes cable/miscellaneous. Compare totals without guessing
  // which scalar bucket contains a connector, or treating an absent loss as zero.
  for (const [chain, prefix] of [
    [design.endpointA, "transmitter"],
    [design.endpointB, "receiver"],
  ] as const) {
    const declaredLosses = [
      chain.feederLossDb,
      chain.connectorLossDb,
      chain.miscellaneousLossDb,
    ].filter((value): value is number => value !== undefined);
    if (declaredLosses.length === 0) continue;
    const cable = record.inputs[`${prefix}CableLossDb`];
    const other = record.inputs[`${prefix}MiscellaneousLossDb`];
    if (typeof cable !== "number" || typeof other !== "number" || !Number.isFinite(cable + other))
      return undefined;
    const declaredTotal = declaredLosses.reduce((total, loss) => total + loss, 0);
    const difference = cable + other - declaredTotal;
    if (difference < -1e-9 || (declaredLosses.length === 3 && Math.abs(difference) > 1e-9))
      return undefined;
  }
  if (
    typeof record.outputs?.receivedPowerDbm !== "number" ||
    !Number.isFinite(record.outputs.receivedPowerDbm)
  )
    return undefined;
  return record;
}
