import { isStrictIso8601DateTime } from "./iso-date.js";
import type { CatalogLifecycle, CatalogRecord, LifecycleEvent } from "./types.js";

const ALLOWED_TRANSITIONS: Readonly<Record<CatalogLifecycle, readonly CatalogLifecycle[]>> = {
  draft: ["validated"],
  validated: ["reviewed", "draft"],
  reviewed: ["published", "draft"],
  published: ["superseded"],
  superseded: [],
};

export function canTransitionLifecycle(from: CatalogLifecycle, to: CatalogLifecycle): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export interface LifecycleTransitionInput {
  readonly actorId: string;
  readonly occurredAt: string;
  readonly reason: string;
  readonly supersededById?: string;
}

export function transitionCatalogRecord<T extends CatalogRecord>(
  record: T,
  to: CatalogLifecycle,
  input: LifecycleTransitionInput,
): T {
  if (!canTransitionLifecycle(record.lifecycle, to)) {
    throw new Error(`Invalid catalog lifecycle transition: ${record.lifecycle} -> ${to}`);
  }
  if (
    input.actorId.trim() === "" ||
    input.reason.trim() === "" ||
    !isStrictIso8601DateTime(input.occurredAt)
  ) {
    throw new Error(
      "Lifecycle transition requires actorId, reason, and a strict ISO-8601 occurredAt date-time with timezone.",
    );
  }
  if (to === "superseded" && !input.supersededById?.trim()) {
    throw new Error("A superseded record requires supersededById.");
  }
  if (to !== "superseded" && input.supersededById !== undefined)
    throw new Error("supersededById is only accepted when transitioning to superseded.");
  if (record.lifecycle !== "superseded" && record.supersededById !== undefined)
    throw new Error("A non-superseded record cannot already have supersededById.");
  const event: LifecycleEvent = {
    from: record.lifecycle,
    to,
    actorId: input.actorId.trim(),
    occurredAt: input.occurredAt,
    reason: input.reason.trim(),
  };
  return {
    ...record,
    lifecycle: to,
    revision: record.revision + 1,
    lifecycleHistory: [...(record.lifecycleHistory ?? []), event],
    ...(input.supersededById === undefined ? {} : { supersededById: input.supersededById.trim() }),
  };
}
