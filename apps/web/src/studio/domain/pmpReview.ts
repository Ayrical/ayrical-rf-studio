import {
  currentState,
  type PmpEvaluationRecord,
  type PmpTerminalSnapshot,
  type ProjectLedger,
  pmpEvaluationIsCurrent,
} from "@ayrical-rf/project-core";

/** Creation order is ledger order; later stale updates must not promote an older run. */
export function buildPmpReview(ledger: ProjectLedger, scenarioId: string) {
  const state = currentState(ledger);
  const order = new Map<string, number>();
  let position = 0;
  const remember = (id: string) => {
    if (!order.has(id)) order.set(id, position++);
  };
  for (const record of ledger.snapshots[0]?.state.pmpEvaluations ?? []) remember(record.id);
  for (const transaction of ledger.transactions)
    for (const event of transaction.events) {
      if (event.type === "entity.upserted" && event.entityType === "pmpEvaluation")
        remember(event.after.id);
    }
  const latest = new Map<string, PmpEvaluationRecord>();
  for (const record of state.pmpEvaluations ?? []) {
    if (record.scenarioId !== scenarioId) continue;
    const previous = latest.get(record.inputs.sector.id);
    if (!previous || (order.get(record.id) ?? -1) > (order.get(previous.id) ?? -1))
      latest.set(record.inputs.sector.id, record);
  }
  const name = (terminal: PmpTerminalSnapshot) => {
    const site = state.sites.find(({ id }) => id === terminal.siteId)?.name ?? "Unavailable site";
    const device = state.devices.find(({ id }) => id === terminal.deviceId)?.name;
    return device ? `${site} · ${device}` : site;
  };
  return {
    scenarioName:
      state.scenarios.find(({ id }) => id === scenarioId)?.name ?? "Unavailable scenario",
    sectors: [...latest.values()]
      .map((record) => ({
        record,
        name: name(record.inputs.sector.ap),
        current: pmpEvaluationIsCurrent(state, record),
        subscribers: record.outputs.subscribers.map((result) => {
          const input = record.inputs.subscribers.find(({ id }) => id === result.subscriberId)!;
          return { name: name(input.terminal), input, result };
        }),
      }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.record.inputs.sector.id.localeCompare(b.record.inputs.sector.id),
      ),
  };
}
