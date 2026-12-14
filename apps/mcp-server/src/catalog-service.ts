import {
  CATALOG_SCHEMA_VERSION,
  type CatalogLifecycle,
  MANUFACTURER_PLACEHOLDERS,
  selectRadios,
  transitionCatalogRecord,
  validateCatalogRecord,
} from "@ayrical-rf/catalog-core";
import { SYNTHETIC_BUNDLE } from "@ayrical-rf/catalog-data";
import {
  commitTransaction,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  type ProjectCommand,
  type ProjectEquipmentBinding,
  type ProjectLedger,
  type ProjectState,
  planRebindScenarioEquipment,
  scenariosReferencingEquipment,
} from "@ayrical-rf/project-core";
import { reconcileRfRecordsForTopologyCommands } from "@ayrical-rf/rf-project";
import {
  assertValidCatalogRecord,
  CATALOG_PATTERN_PARSER_VERSION,
  catalogJson,
  catalogMetadata,
  catalogRecord,
  equipmentAntennaPattern,
  equipmentKind,
  equipmentSpecifications,
  patternPreview,
  productRecord,
  projectEquipment,
} from "./catalog-support.js";
import { assertAuthorized, scopedScenario } from "./policy.js";
import {
  assertBoundedText,
  assertEquipmentNotReferencedByArchivedScenario,
  assertScenarioWritable,
  digest,
  referencedScenarioState,
} from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type {
  AntennaPatternImportInput,
  AntennaPatternPreviewInput,
  EquipmentDraftInput,
  EquipmentDraftPatch,
  EquipmentWriteResult,
  WriteEnvelope,
  WriteResult,
} from "./service-types.js";

export class CatalogService {
  constructor(private readonly context: ServiceContext) {}

  private visibleEquipment(state: ProjectState): ProjectEquipmentBinding[] {
    const scenarioRef = this.context.scope.scenarioRef;
    return scenarioRef === undefined
      ? state.equipment
      : referencedScenarioState(state, scenarioRef).equipment;
  }

  private requiredVisibleEquipment(ledger: ProjectLedger, equipmentId: string) {
    const equipment = this.visibleEquipment(currentState(ledger)).find(
      ({ id }) => id === equipmentId,
    );
    if (!equipment)
      throw new McpServiceError(
        "not_found",
        `Equipment '${equipmentId}' was not found in this scope`,
      );
    return equipment;
  }

  /**
   * Turns an edited binding into the commands that apply it.
   *
   * A binding only one scenario depends on is edited in place, exactly as before. A binding two or
   * more scenarios depend on is an immutable dependency: editing it in place would rewrite another
   * scenario's inputs, so the edit is either refused or applied as a scenario-owned copy. This
   * lives in the shared service seam so the MCP tools and the CLI cannot diverge on it.
   */
  private equipmentContentCommands(
    state: ProjectState,
    before: ProjectEquipmentBinding,
    after: ProjectEquipmentBinding,
    scenarioRef: string | undefined,
    occurredAt: string,
  ): ProjectCommand[] {
    const referencing = scenariosReferencingEquipment(state, before.id);
    // A named scenario is a claim about which scenario the edit belongs to. If that scenario does
    // not depend on the record, the claim is false however many scenarios do depend on it, and
    // accepting the edit anyway would silently rewrite somebody else's inputs.
    if (scenarioRef !== undefined && !referencing.includes(scenarioRef)) {
      throw new McpServiceError(
        "dependency_conflict",
        `Scenario '${scenarioRef}' does not reference equipment '${before.id}', so this edit does not belong to it${
          referencing.length === 0
            ? "; no scenario references this record, so edit it without scenario_ref"
            : `; it is referenced by ${referencing.map((id) => `'${id}'`).join(", ")}`
        }`,
      );
    }
    if (referencing.length < 2) {
      assertEquipmentNotReferencedByArchivedScenario(state, before.id);
      return [{ type: "put-entity", entityType: "equipment", entity: after }];
    }
    if (scenarioRef === undefined) {
      throw new McpServiceError(
        "dependency_conflict",
        `Equipment '${before.id}' is a shared dependency of scenarios ${referencing
          .map((id) => `'${id}'`)
          .join(
            ", ",
          )}; editing it in place would change another scenario's recorded inputs. Name the scenario the edit belongs to with scenario_ref (or use a scenario-scoped connection) to copy it into that scenario, or create a separate equipment draft.`,
      );
    }
    assertScenarioWritable(state, scenarioRef);
    // The copy repoints the acting scenario's own devices and RF links, so this edit needs the
    // topology feature in addition to the catalog feature it declares unconditionally.
    assertAuthorized(this.context.scope, "topology", true);
    return planRebindScenarioEquipment(
      state,
      { scenarioId: scenarioRef, equipment: after },
      {
        method: this.context.provenanceMethod,
        actorId: this.context.scope.actorId,
        recordedAt: occurredAt,
      },
    ).commands;
  }

  /**
   * Reads the copy-on-write outcome back out of the committed transaction, so a retried write that
   * replays an earlier transaction reports exactly the same binding as the original call.
   */
  private withCopyOnWrite<T extends WriteResult>(
    result: T,
    sourceEquipmentId: string,
    scenarioRef: string | undefined,
  ): T & { copy_on_write?: EquipmentWriteResult["copy_on_write"] } {
    const upserted = result.transaction.events.flatMap((event) =>
      event.type === "entity.upserted" ? [event] : [],
    );
    const created = upserted.find(
      (event) => event.entityType === "equipment" && event.after.id !== sourceEquipmentId,
    );
    if (!created || scenarioRef === undefined) return result;
    const idsOf = (entityType: "device" | "rfLink") =>
      upserted
        .filter((event) => event.entityType === entityType)
        .map((event) => event.after.id)
        .sort((left, right) => left.localeCompare(right));
    return {
      ...result,
      copy_on_write: {
        source_equipment_id: sourceEquipmentId,
        equipment_id: created.after.id,
        scenario_ref: scenarioRef,
        repointed_device_ids: idsOf("device"),
        repointed_rf_link_ids: idsOf("rfLink"),
        reason:
          "The requested equipment record is a shared dependency of more than one scenario, so this edit was applied to a new scenario-owned binding instead of the shared record.",
      },
    };
  }

  async listManufacturerPlaceholders(): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("catalog");
    return {
      manufacturers: MANUFACTURER_PLACEHOLDERS,
      count: MANUFACTURER_PLACEHOLDERS.length,
      revision: currentSnapshot(ledger).revision,
      notice: "The bundled manufacturer and equipment specifications are synthetic.",
    };
  }

  async selectRadios(input: {
    region_code: "US";
    center_frequency_hz?: number | undefined;
    channel_width_hz?: number | undefined;
    minimum_capacity_mbps?: number | undefined;
    topology?: "1+0" | "1+1-hsb" | "2+0" | "2+0-xpic" | "mesh" | undefined;
    licensing?: "licensed" | "unlicensed" | "any" | undefined;
  }): Promise<ReturnType<typeof selectRadios>> {
    const products = SYNTHETIC_BUNDLE.records.filter((record) => record.recordType === "product");
    const regulatoryVariants = SYNTHETIC_BUNDLE.records.filter(
      (record) => record.recordType === "regulatory-variant",
    );
    const performanceProfiles = SYNTHETIC_BUNDLE.records.filter(
      (record) => record.recordType === "radio-performance-profile",
    );
    const selection = selectRadios(
      {
        regionCode: input.region_code,
        ...(input.center_frequency_hz === undefined
          ? {}
          : { centerFrequencyHz: input.center_frequency_hz }),
        ...(input.channel_width_hz === undefined ? {} : { channelWidthHz: input.channel_width_hz }),
        ...(input.minimum_capacity_mbps === undefined
          ? {}
          : { minimumCapacityMbps: input.minimum_capacity_mbps }),
        ...(input.topology === undefined ? {} : { topology: input.topology }),
        ...(input.licensing === undefined ? {} : { licensing: input.licensing }),
      },
      {
        products: () => products,
        regulatoryVariantsForProduct: (productId) =>
          regulatoryVariants.filter((variant) => variant.productId === productId),
        performanceProfilesForProduct: (productId) =>
          performanceProfiles.filter((profile) => profile.productId === productId),
      },
    );
    return {
      ...selection,
      candidates: selection.candidates.map((candidate) => ({
        ...candidate,
        warnings: [...candidate.warnings, "Synthetic radio specifications for demonstration only."],
      })),
    };
  }

  async listEquipment(): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("catalog");
    const equipment = this.visibleEquipment(currentState(ledger));
    return { equipment, count: equipment.length, revision: currentSnapshot(ledger).revision };
  }

  async getEquipment(input: { equipment_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("catalog");
    const equipment = this.requiredVisibleEquipment(ledger, input.equipment_id);
    return { equipment, revision: currentSnapshot(ledger).revision };
  }

  async createEquipmentDraft(
    input: WriteEnvelope & { equipment: EquipmentDraftInput },
  ): Promise<WriteResult> {
    const semanticInput = { equipment: input.equipment };
    return this.context.write(
      "catalog",
      "create_equipment_draft",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const record = productRecord(input.equipment, 1, "draft");
        assertValidCatalogRecord(record);
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "create_equipment_draft",
          semanticInput,
        );
        if (currentState(ledger).equipment.some(({ id }) => id === input.equipment.id)) {
          throw new HistoryConflictError(
            `Equipment '${input.equipment.id}' already exists`,
            "dependency",
          );
        }
        const equipment = projectEquipment(
          record,
          input.equipment.specifications ?? {},
          this.context.scope.actorId,
          occurredAt,
          this.context.provenanceMethod,
          undefined,
          {},
          input.equipment.configuration,
          input.equipment.kind,
        );
        return commitTransaction(
          ledger,
          reconcileRfRecordsForTopologyCommands(ledger, [
            { type: "put-entity", entityType: "equipment", entity: equipment },
          ]),
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }

  async updateEquipmentDraft(
    input: WriteEnvelope & {
      equipment_id: string;
      patch: EquipmentDraftPatch;
      scenario_ref?: string | undefined;
    },
  ): Promise<EquipmentWriteResult> {
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const semanticInput = {
      equipment_id: input.equipment_id,
      patch: input.patch,
      ...(scenarioRef === undefined ? {} : { scenario_ref: scenarioRef }),
    };
    const result = await this.context.write(
      "catalog",
      "update_equipment_draft",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "update_equipment_draft",
          semanticInput,
        );
        const before = this.requiredVisibleEquipment(ledger, input.equipment_id);
        const prior = catalogRecord(before);
        if (prior.lifecycle !== "draft")
          throw new McpServiceError(
            "dependency_conflict",
            "Only draft equipment records may be edited",
          );
        const manufacturer = input.patch.manufacturer ?? prior.manufacturerId;
        const model = input.patch.model ?? prior.model;
        const kind = input.patch.kind ?? equipmentKind(before);
        const sources = input.patch.sources ?? prior.provenance;
        const record = productRecord(
          { id: before.id, manufacturer, model, kind, sources },
          prior.revision + 1,
          "draft",
          prior.lifecycleHistory,
        );
        assertValidCatalogRecord(record);
        const userSpecifications = input.patch.specifications ?? equipmentSpecifications(before);
        const after = projectEquipment(
          record,
          userSpecifications,
          this.context.scope.actorId,
          occurredAt,
          this.context.provenanceMethod,
          equipmentAntennaPattern(before),
          catalogMetadata(before),
          input.patch.configuration ?? before.configuration,
          kind,
        );
        return commitTransaction(
          ledger,
          reconcileRfRecordsForTopologyCommands(
            ledger,
            this.equipmentContentCommands(
              currentState(ledger),
              before,
              after,
              scenarioRef,
              occurredAt,
            ),
          ),
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
    return this.withCopyOnWrite(result, input.equipment_id, scenarioRef);
  }

  async validateEquipmentRecord(input: { equipment_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("catalog");
    const equipment = this.requiredVisibleEquipment(ledger, input.equipment_id);
    const validation = validateCatalogRecord(catalogRecord(equipment));
    return {
      equipment_id: equipment.id,
      status: catalogRecord(equipment).lifecycle,
      ...validation,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async transitionEquipmentRecord(
    input: WriteEnvelope & {
      equipment_id: string;
      to_status: CatalogLifecycle;
      superseded_by_id?: string | undefined;
    },
  ): Promise<WriteResult> {
    const semanticInput = {
      equipment_id: input.equipment_id,
      to_status: input.to_status,
      superseded_by_id: input.superseded_by_id ?? null,
    };
    return this.context.write(
      "catalog",
      "transition_equipment_record",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "transition_equipment_record",
          semanticInput,
        );
        const before = this.requiredVisibleEquipment(ledger, input.equipment_id);
        if (input.superseded_by_id !== undefined) {
          this.requiredVisibleEquipment(ledger, input.superseded_by_id);
        }
        assertEquipmentNotReferencedByArchivedScenario(currentState(ledger), before.id);
        const prior = catalogRecord(before);
        const validation = validateCatalogRecord(prior);
        if (!validation.valid)
          throw new McpServiceError(
            "validation_failed",
            `Catalog validation failed: ${JSON.stringify(validation.diagnostics)}`,
          );
        const transitioned = transitionCatalogRecord(prior, input.to_status, {
          actorId: this.context.scope.actorId,
          occurredAt,
          reason: input.reason,
          ...(input.superseded_by_id === undefined
            ? {}
            : { supersededById: input.superseded_by_id }),
        });
        const after = projectEquipment(
          transitioned,
          equipmentSpecifications(before),
          this.context.scope.actorId,
          occurredAt,
          this.context.provenanceMethod,
          equipmentAntennaPattern(before),
          catalogMetadata(before),
          before.configuration,
          equipmentKind(before),
        );
        return commitTransaction(
          ledger,
          reconcileRfRecordsForTopologyCommands(ledger, [
            { type: "put-entity", entityType: "equipment", entity: after },
          ]),
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }

  async previewAntennaPattern(input: AntennaPatternPreviewInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("catalog");
    const preview = patternPreview(input);
    return {
      ...preview,
      source_sha256: digest(input.content),
      parser_version: CATALOG_PATTERN_PARSER_VERSION,
      catalog_schema_version: CATALOG_SCHEMA_VERSION,
      revision: currentSnapshot(ledger).revision,
      mutation: false,
    };
  }

  async importAntennaPattern(
    input: AntennaPatternImportInput,
  ): Promise<EquipmentWriteResult & { pattern_preview: unknown }> {
    await this.context.load("catalog", true);
    assertBoundedText(input.content, "content", 5_000_000);
    const preview = patternPreview(input);
    if (!preview.accepted || preview.diagnostics.some(({ severity }) => severity === "error")) {
      throw new McpServiceError(
        "validation_failed",
        `Antenna pattern preview rejected: ${JSON.stringify(preview.diagnostics)}`,
      );
    }
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const semanticInput = {
      equipment_id: input.equipment_id,
      format: input.format,
      content_sha256: digest(input.content),
      angle_unit: input.angle_unit,
      value_unit: input.value_unit,
      value_convention: input.value_convention,
      ...(scenarioRef === undefined ? {} : { scenario_ref: scenarioRef }),
    };
    const result = await this.context.write(
      "catalog",
      "import_antenna_pattern",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "import_antenna_pattern",
          semanticInput,
        );
        const before = this.requiredVisibleEquipment(ledger, input.equipment_id);
        const priorRecord = catalogRecord(before);
        if (priorRecord.lifecycle !== "draft")
          throw new McpServiceError(
            "dependency_conflict",
            "Antenna patterns may only be imported into draft equipment records",
          );
        const record = { ...priorRecord, revision: priorRecord.revision + 1 };
        const metadata = catalogMetadata(before);
        const patternMetadata = {
          ...metadata,
          antennaPattern: {
            schemaVersion: CATALOG_SCHEMA_VERSION,
            parserVersion: CATALOG_PATTERN_PARSER_VERSION,
            sourceSha256: digest(input.content),
            format: input.format,
            points: catalogJson(preview.points),
          },
        };
        const antennaPattern = preview.points
          .filter(({ cut }) => cut === "azimuth")
          .map(({ angleDegrees, relativeGainDb }) => ({
            azimuthDeg: angleDegrees,
            attenuationDb: Math.max(0, -relativeGainDb),
          }));
        const after = projectEquipment(
          record,
          equipmentSpecifications(before),
          this.context.scope.actorId,
          occurredAt,
          this.context.provenanceMethod,
          antennaPattern,
          patternMetadata,
          before.configuration,
          equipmentKind(before),
        );
        return commitTransaction(
          ledger,
          reconcileRfRecordsForTopologyCommands(
            ledger,
            this.equipmentContentCommands(
              currentState(ledger),
              before,
              after,
              scenarioRef,
              occurredAt,
            ),
          ),
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
    return {
      ...this.withCopyOnWrite(result, input.equipment_id, scenarioRef),
      pattern_preview: preview,
    };
  }
}
