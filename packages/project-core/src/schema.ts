import type {
  EntityType,
  EntityTypeMap,
  ProjectLedger,
  ProjectMetadata,
  ProjectState,
} from "./domain.js";
import { assertProjectLedgerIntegrity } from "./history.js";
import { cloneJson } from "./serialization.js";
import { assertEntity, assertProjectMetadata, assertProjectState } from "./validation.js";

export type SchemaResult<T> = { success: true; data: T } | { success: false; error: Error };

export interface RuntimeSchema<T> {
  readonly version: 1;
  parse(value: unknown): T;
  safeParse(value: unknown): SchemaResult<T>;
}

function schema<T>(assertion: (value: unknown) => asserts value is T): RuntimeSchema<T> {
  const parse = (value: unknown): T => {
    assertion(value);
    return cloneJson(value);
  };
  return {
    version: 1,
    parse,
    safeParse(value) {
      try {
        return { success: true, data: parse(value) };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error : new Error(String(error)) };
      }
    },
  };
}

function entitySchema<K extends EntityType>(entityType: K): RuntimeSchema<EntityTypeMap[K]> {
  return schema((value: unknown): asserts value is EntityTypeMap[K] =>
    assertEntity(entityType, value),
  );
}

export const projectMetadataSchema = schema<ProjectMetadata>(assertProjectMetadata);
export const scenarioSchema = entitySchema("scenario");
export const siteSchema = entitySchema("site");
export const projectEquipmentBindingSchema = entitySchema("equipment");
/** @deprecated Use projectEquipmentBindingSchema. */
export const equipmentCatalogRecordSchema = projectEquipmentBindingSchema;
export const deviceSchema = entitySchema("device");
export const networkInterfaceSchema = entitySchema("interface");
export const ipPrefixSchema = entitySchema("ipPrefix");
export const ipAddressSchema = entitySchema("ipAddress");
export const rfLinkSchema = entitySchema("rfLink");
export const rfDesignSchema = entitySchema("rfDesign");
export const rfCalculationSchema = entitySchema("rfCalculation");
export const attachmentSchema = entitySchema("attachment");
export const pmpEvaluationSchema = entitySchema("pmpEvaluation");
export const projectStateSchema = schema<ProjectState>(assertProjectState);
export const projectLedgerSchema = schema<ProjectLedger>(assertProjectLedgerIntegrity);

export const schemas = {
  projectMetadata: projectMetadataSchema,
  scenario: scenarioSchema,
  site: siteSchema,
  projectEquipmentBinding: projectEquipmentBindingSchema,
  equipmentCatalogRecord: equipmentCatalogRecordSchema,
  device: deviceSchema,
  networkInterface: networkInterfaceSchema,
  ipPrefix: ipPrefixSchema,
  ipAddress: ipAddressSchema,
  rfLink: rfLinkSchema,
  rfDesign: rfDesignSchema,
  rfCalculation: rfCalculationSchema,
  attachment: attachmentSchema,
  pmpEvaluation: pmpEvaluationSchema,
  projectState: projectStateSchema,
  projectLedger: projectLedgerSchema,
} as const;
