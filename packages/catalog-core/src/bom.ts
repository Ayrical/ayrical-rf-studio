import { pinCatalogRecord } from "./registry.js";
import type {
  BomConfigurationField,
  BomNecessity,
  BomPredicate,
  BomQuantityBasis,
  BomRuleRecord,
  CatalogRecordPin,
  EquipmentConfiguration,
  OrderableCategory,
  OrderableItemRecord,
} from "./types.js";

export interface BomLookup {
  orderableItem(id: string): OrderableItemRecord | undefined;
  bomRulesForProduct(productId: string): readonly BomRuleRecord[];
}

export interface ResolvedBomLine {
  readonly orderableItemPin: CatalogRecordPin;
  readonly rulePin: CatalogRecordPin;
  readonly partNumber: string;
  readonly description: string;
  readonly category: OrderableCategory;
  readonly necessity: BomNecessity;
  readonly quantity: number;
  readonly quantityBasis: BomQuantityBasis;
  readonly reason: string;
}

export type BomUnresolvedCode =
  | "BOM_ITEM_MISSING"
  | "BOM_ITEM_UNPUBLISHED"
  | "BOM_FIELD_MISSING"
  | "BOM_REQUIREMENT_UNSOURCED";

export interface BomUnresolved {
  readonly code: BomUnresolvedCode;
  readonly message: string;
  readonly ruleId: string;
  readonly rulePin: CatalogRecordPin;
  readonly orderableItemId?: string;
  readonly field?: BomConfigurationField;
  readonly description?: string;
  readonly reason?: string;
}

export interface BomResolution {
  readonly lines: readonly ResolvedBomLine[];
  readonly unresolved: readonly BomUnresolved[];
  readonly matchedRuleIds: readonly string[];
}

export function evaluateBomPredicate(
  predicate: BomPredicate,
  configuration: EquipmentConfiguration,
): boolean {
  const configurationValue = configuration[predicate.field];
  switch (predicate.operator) {
    case "present":
      return configurationValue !== undefined;
    case "absent":
      return configurationValue === undefined;
    case "eq":
      return configurationValue === predicate.value;
    case "neq":
      return configurationValue !== predicate.value;
    case "in":
      return (
        Array.isArray(predicate.value) && predicate.value.includes(configurationValue as never)
      );
    case "gte":
      return (
        typeof configurationValue === "number" &&
        typeof predicate.value === "number" &&
        configurationValue >= predicate.value
      );
    case "lte":
      return (
        typeof configurationValue === "number" &&
        typeof predicate.value === "number" &&
        configurationValue <= predicate.value
      );
  }
}

export function resolveBom(
  configuration: EquipmentConfiguration,
  lookup: BomLookup,
): BomResolution {
  const lines: ResolvedBomLine[] = [];
  const unresolved: BomUnresolved[] = [];
  const matchedRuleIds: string[] = [];
  const rules = lookup
    .bomRulesForProduct(configuration.productId)
    .filter(({ productId }) => productId === configuration.productId)
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id));

  for (const rule of rules) {
    const rulePin = pinCatalogRecord(rule);
    const missingFields: BomConfigurationField[] = [];
    let blockedByEvaluatedClause = false;
    for (const predicate of rule.when) {
      const value = configuration[predicate.field];
      if (
        value === undefined &&
        predicate.operator !== "present" &&
        predicate.operator !== "absent"
      ) {
        missingFields.push(predicate.field);
        continue;
      }
      if (!evaluateBomPredicate(predicate, configuration)) blockedByEvaluatedClause = true;
    }
    if (missingFields.length > 0) {
      // An unevaluable clause is only a hole the planner must fill when every other clause
      // held: otherwise the rule describes a configuration the user did not choose, and
      // reporting its inputs as "missing" would bury the real gaps in irrelevant warnings.
      if (!blockedByEvaluatedClause)
        for (const field of missingFields)
          unresolved.push({
            code: "BOM_FIELD_MISSING",
            message: `Configuration field ${field} is required to evaluate rule ${rule.id}.`,
            ruleId: rule.id,
            rulePin,
            field,
          });
      continue;
    }
    if (blockedByEvaluatedClause) continue;
    matchedRuleIds.push(rule.id);
    for (const requirement of rule.unsourcedRequirements ?? [])
      unresolved.push({
        code: "BOM_REQUIREMENT_UNSOURCED",
        message: `${requirement.description}: ${requirement.reason}`,
        ruleId: rule.id,
        rulePin,
        description: requirement.description,
        reason: requirement.reason,
      });
    for (const ruleItem of rule.items) {
      const orderableItem = lookup.orderableItem(ruleItem.orderableItemId);
      if (orderableItem === undefined) {
        unresolved.push({
          code: "BOM_ITEM_MISSING",
          message: `Orderable item ${ruleItem.orderableItemId} required by rule ${rule.id} is missing.`,
          ruleId: rule.id,
          rulePin,
          orderableItemId: ruleItem.orderableItemId,
        });
        continue;
      }
      if (orderableItem.lifecycle !== "published")
        unresolved.push({
          code: "BOM_ITEM_UNPUBLISHED",
          message: `Orderable item ${orderableItem.id} required by rule ${rule.id} is not published.`,
          ruleId: rule.id,
          rulePin,
          orderableItemId: orderableItem.id,
        });
      lines.push({
        orderableItemPin: pinCatalogRecord(orderableItem),
        rulePin,
        partNumber: orderableItem.partNumber,
        description: orderableItem.description,
        category: orderableItem.category,
        necessity: ruleItem.necessity,
        quantity: ruleItem.quantity,
        quantityBasis: ruleItem.quantityBasis,
        reason: ruleItem.reason,
      });
    }
  }

  lines.sort(
    (left, right) =>
      left.partNumber.localeCompare(right.partNumber) ||
      left.necessity.localeCompare(right.necessity) ||
      left.rulePin.recordId.localeCompare(right.rulePin.recordId),
  );
  unresolved.sort(
    (left, right) =>
      left.code.localeCompare(right.code) ||
      left.ruleId.localeCompare(right.ruleId) ||
      (left.orderableItemId ?? "").localeCompare(right.orderableItemId ?? ""),
  );
  matchedRuleIds.sort((left, right) => left.localeCompare(right));
  return { lines, unresolved, matchedRuleIds };
}
