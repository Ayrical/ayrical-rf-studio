import {
  type AntennaSelectionKind,
  CATALOG_SCHEMA_VERSION,
  type EquipmentConfiguration,
  type LinkTopology,
  validateCatalogRecord,
} from "@ayrical-rf/catalog-core";
import type { ProjectEquipmentBinding } from "@ayrical-rf/project-core";
import { type FormEvent, useId, useState } from "react";
import {
  CATALOG_BUNDLE_LABEL,
  catalogAntennaOptions,
  catalogBomRuleCount,
  catalogProductLabel,
  catalogProductOptions,
  catalogRegulatoryVariantOptions,
  FREQUENCY_UNITS,
  type FrequencyUnit,
  frequencyEntryValue,
  parseFrequencyToHz,
  preferredFrequencyUnit,
} from "../../domain/bomView";
import { antennaSelectionLabel, linkTopologyLabel } from "../../domain/enumLabels";
import { manualProvenance } from "../../domain/topologyEditor";
import {
  AdvancedSection,
  describedBy,
  EntityFormActions,
  Field,
  type FieldErrors,
  finiteNumber,
  optionalNumber,
  optionalText,
  requiredText,
  useSubmitErrorFocus,
  ValidationSummary,
} from "./FormControls";

interface EquipmentFormProps {
  entityId: string;
  existing?: ProjectEquipmentBinding | undefined;
  onSubmit: (equipment: ProjectEquipmentBinding) => void;
  onRequestDelete?: (() => void) | undefined;
}

const TOPOLOGIES: readonly LinkTopology[] = ["1+0", "1+1-hsb", "2+0", "2+0-xpic", "mesh"];
const ANTENNA_SELECTIONS: readonly AntennaSelectionKind[] = ["integrated", "external"];

/**
 * Validate a frequency entry and return canonical Hz, or record an error. Mirrors
 * `lengthField`: an explicit unit suffix beats the selector, a bare number is read
 * in the selected unit, and the caller only ever receives hertz.
 */
function frequencyField(
  errors: FieldErrors,
  key: string,
  raw: string,
  label: string,
  unit: FrequencyUnit,
): number | undefined {
  if (!raw.trim()) return undefined;
  const parsed = parseFrequencyToHz(raw, unit);
  if (!parsed.ok) {
    errors[key] = `${label} must be a number, optionally with a GHz or MHz suffix.`;
    return undefined;
  }
  if (parsed.hz <= 0) {
    errors[key] = `${label} must be greater than zero.`;
    return undefined;
  }
  return parsed.hz;
}

export function EquipmentForm({
  entityId,
  existing,
  onSubmit,
  onRequestDelete,
}: EquipmentFormProps) {
  const prefix = useId();
  const id = (name: string) => `${prefix}-${name}`;
  const product =
    existing?.catalogSnapshot?.recordType === "product" ? existing.catalogSnapshot : undefined;
  const configuration = existing?.configuration;
  const [recordId, setRecordId] = useState(product?.id ?? entityId);
  const [manufacturerId, setManufacturerId] = useState(product?.manufacturerId ?? "");
  const [model, setModel] = useState(product?.model ?? "");
  const [productType, setProductType] = useState<"antenna" | "radio" | "router" | "other">(
    product?.productType ?? "radio",
  );
  const [displayName, setDisplayName] = useState(existing?.displayName ?? "");
  const [sourceTitle, setSourceTitle] = useState(product?.provenance[0]?.title ?? "");
  const [sourceUri, setSourceUri] = useState(product?.provenance[0]?.uri ?? "");
  const [overrideReason, setOverrideReason] = useState(existing?.overrides?.reason ?? "");
  const [overrideJson, setOverrideJson] = useState(
    JSON.stringify(existing?.overrides?.fields ?? {}, null, 2),
  );
  // --- Bill-of-materials configuration (#335, #327) --------------------------
  const [topology, setTopology] = useState<LinkTopology | "">(configuration?.topology ?? "");
  const [antennaSelection, setAntennaSelection] = useState<AntennaSelectionKind | "">(
    configuration?.antennaSelection ?? "",
  );
  const [regulatoryVariantId, setRegulatoryVariantId] = useState(
    configuration?.regulatoryVariantId ?? "",
  );
  // The stored value is Hz; the field shows the unit an engineer reads it in and the
  // selector states which unit the typed number is in. Neither is ever implied.
  const [centerFrequencyUnit, setCenterFrequencyUnit] = useState<FrequencyUnit>(
    configuration?.centerFrequencyHz === undefined
      ? "GHz"
      : preferredFrequencyUnit(configuration.centerFrequencyHz),
  );
  const [centerFrequency, setCenterFrequency] = useState(() =>
    frequencyEntryValue(
      configuration?.centerFrequencyHz,
      configuration?.centerFrequencyHz === undefined
        ? "GHz"
        : preferredFrequencyUnit(configuration.centerFrequencyHz),
    ),
  );
  const [channelWidth, setChannelWidth] = useState(() =>
    frequencyEntryValue(configuration?.channelWidthHz, "MHz"),
  );
  const [antennaRecordId, setAntennaRecordId] = useState(configuration?.antennaRecordId ?? "");
  const [powerOption, setPowerOption] = useState(configuration?.powerOption ?? "");
  const [mountingOption, setMountingOption] = useState(configuration?.mountingOption ?? "");
  const [capacityLicense, setCapacityLicense] = useState(
    configuration?.capacityLicenseMbps === undefined
      ? ""
      : String(configuration.capacityLicenseMbps),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  // `form` is a whole-record error (locked record, catalog schema) with its own alert
  // below the fields. The summary counts only the controls the user can go and fix.
  const { form: formError, ...fieldErrors } = errors;
  const revision = (product?.revision ?? 0) + 1;
  const locked = product !== undefined && product.lifecycle !== "draft";

  // `configuration.productId` must equal the catalog pin's record id (project-core
  // rejects any other pairing), so the product is not a separate choice — it IS the
  // catalog record this binding pins. Saying so beats offering a picker that could
  // only ever agree with the field above it.
  const productId = recordId.trim();
  const catalogProducts = catalogProductOptions();
  const ruleCount = productId ? catalogBomRuleCount(productId) : 0;
  const catalogModel = productId ? catalogProductLabel(productId) : undefined;
  const variantOptions = catalogRegulatoryVariantOptions(productId);
  const antennaOptions = catalogAntennaOptions(productId);
  // An option is added for any stored id the loaded bundle does not know, so opening
  // an older project never silently drops a pinned variant or antenna on save.
  const unknownVariant = Boolean(
    regulatoryVariantId && !variantOptions.some((option) => option.id === regulatoryVariantId),
  );
  const unknownAntenna = Boolean(
    antennaRecordId && !antennaOptions.some((option) => option.id === antennaRecordId),
  );
  const advancedPrefilled = Boolean(
    regulatoryVariantId ||
      centerFrequency ||
      channelWidth ||
      antennaRecordId ||
      powerOption ||
      mountingOption ||
      capacityLicense ||
      existing?.overrides,
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "recordId", recordId, "Catalog record ID");
    requiredText(nextErrors, "manufacturerId", manufacturerId, "Manufacturer ID or name");
    requiredText(nextErrors, "model", model, "Model");
    requiredText(nextErrors, "displayName", displayName, "Display name");
    requiredText(nextErrors, "sourceTitle", sourceTitle, "Source title");
    if (locked) nextErrors.form = "Only draft catalog records can be edited in this workflow.";
    const centerFrequencyHz = frequencyField(
      nextErrors,
      "centerFrequency",
      centerFrequency,
      "Centre frequency",
      centerFrequencyUnit,
    );
    const channelWidthHz = frequencyField(
      nextErrors,
      "channelWidth",
      channelWidth,
      "Channel width",
      "MHz",
    );
    finiteNumber(nextErrors, "capacityLicense", capacityLicense, "Capacity licence", { min: 0 });
    let overrideFields: Record<string, import("@ayrical-rf/project-core").JsonValue> = {};
    try {
      const parsed = JSON.parse(overrideJson) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error("Overrides must be a JSON object.");
      overrideFields = parsed as Record<string, import("@ayrical-rf/project-core").JsonValue>;
      if (Object.keys(overrideFields).length > 0)
        requiredText(nextErrors, "overrideReason", overrideReason, "Override reason");
    } catch (error) {
      nextErrors.overrideJson = error instanceof Error ? error.message : "Overrides are invalid.";
    }
    const occurredAt = new Date().toISOString();
    const provenance = manualProvenance(occurredAt);
    const record = {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      recordType: "product" as const,
      id: recordId.trim(),
      lifecycle: "draft" as const,
      revision,
      provenance: [
        {
          id: `source:${entityId}:${revision}`,
          type: "user-provided" as const,
          title: sourceTitle.trim(),
          ...(optionalText(sourceUri) ? { uri: sourceUri.trim() } : {}),
        },
      ],
      manufacturerId: manufacturerId.trim(),
      model: model.trim(),
      productType,
    };
    const catalogValidation = validateCatalogRecord(record);
    for (const diagnostic of catalogValidation.diagnostics)
      if (diagnostic.severity === "error")
        nextErrors.form = [nextErrors.form, diagnostic.message].filter(Boolean).join(" ");
    if (Object.keys(nextErrors).length > 0) {
      armSubmitErrorFocus(nextErrors);
      setErrors(nextErrors);
      return;
    }
    // Only keys the planner actually chose are written. ADR 0005 rejects unknown keys
    // precisely so a default can never silently change a bill of materials; writing
    // `topology: undefined` would be the same mistake in a different shape.
    const chosen = {
      ...(topology ? { topology } : {}),
      ...(antennaSelection ? { antennaSelection } : {}),
      ...(optionalText(regulatoryVariantId)
        ? { regulatoryVariantId: regulatoryVariantId.trim() }
        : {}),
      ...(centerFrequencyHz === undefined ? {} : { centerFrequencyHz }),
      ...(channelWidthHz === undefined ? {} : { channelWidthHz }),
      ...(optionalText(antennaRecordId) ? { antennaRecordId: antennaRecordId.trim() } : {}),
      ...(optionalText(powerOption) ? { powerOption: powerOption.trim() } : {}),
      ...(optionalText(mountingOption) ? { mountingOption: mountingOption.trim() } : {}),
      ...(optionalNumber(capacityLicense) === undefined
        ? {}
        : { capacityLicenseMbps: Number(capacityLicense) }),
    };
    // No chosen field means no configuration at all, rather than a bare productId that
    // would read as "configured" while resolving to nothing.
    const equipmentConfiguration: EquipmentConfiguration | undefined =
      Object.keys(chosen).length === 0 ? undefined : { productId: record.id, ...chosen };
    onSubmit({
      id: entityId,
      catalogPin: {
        schemaVersion: CATALOG_SCHEMA_VERSION,
        recordType: "product",
        recordId: record.id,
        revision: record.revision,
      },
      catalogSnapshot: record,
      ...(equipmentConfiguration === undefined ? {} : { configuration: equipmentConfiguration }),
      displayName: displayName.trim(),
      ...(Object.keys(overrideFields).length === 0
        ? {}
        : {
            overrides: {
              fields: overrideFields,
              reason: overrideReason.trim(),
              provenance,
            },
          }),
      provenance,
    });
  };

  const resolutionHint =
    ruleCount > 0
      ? `${CATALOG_BUNDLE_LABEL} catalog holds ${ruleCount} bill-of-materials rule${ruleCount === 1 ? "" : "s"} for ${catalogModel ?? productId}. These parts are fictional.`
      : `No synthetic bill-of-materials rules match “${productId || "this record"}”. Choose a suggested demo ID to see example parts.`;

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={fieldErrors} />
      <Field htmlFor={id("record-id")} label="Catalog record ID" error={errors.recordId}>
        <input
          data-editor-initial-focus
          id={id("record-id")}
          list={id("catalog-products")}
          value={recordId}
          onChange={(event) => setRecordId(event.target.value)}
          disabled={Boolean(existing)}
          aria-invalid={Boolean(errors.recordId)}
          aria-describedby={describedBy(id("record-id"), errors.recordId)}
        />
      </Field>
      {/* Suggestions only — the field stays free text so equipment outside the
          synthetic catalog is still recordable. */}
      <datalist id={id("catalog-products")}>
        {catalogProducts.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </datalist>
      <Field
        htmlFor={id("manufacturer")}
        label="Manufacturer ID or name"
        error={errors.manufacturerId}
        hint="Use the exact identity from the uploaded source; no vendor facts are prefilled."
      >
        <input
          id={id("manufacturer")}
          value={manufacturerId}
          onChange={(event) => setManufacturerId(event.target.value)}
          aria-invalid={Boolean(errors.manufacturerId)}
          aria-describedby={describedBy(
            id("manufacturer"),
            errors.manufacturerId,
            "Use the exact identity from the uploaded source; no vendor facts are prefilled.",
          )}
        />
      </Field>
      <Field htmlFor={id("model")} label="Model" error={errors.model}>
        <input
          id={id("model")}
          value={model}
          onChange={(event) => setModel(event.target.value)}
          aria-invalid={Boolean(errors.model)}
          aria-describedby={describedBy(id("model"), errors.model)}
        />
      </Field>
      <Field htmlFor={id("product-type")} label="Product type">
        <select
          id={id("product-type")}
          value={productType}
          onChange={(event) => setProductType(event.target.value as typeof productType)}
        >
          {(["radio", "antenna", "router", "other"] as const).map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </Field>
      <Field htmlFor={id("display-name")} label="Project display name" error={errors.displayName}>
        <input
          id={id("display-name")}
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          aria-invalid={Boolean(errors.displayName)}
          aria-describedby={describedBy(id("display-name"), errors.displayName)}
        />
      </Field>
      <Field
        htmlFor={id("source-title")}
        label="Source title"
        error={errors.sourceTitle}
        hint={`Saving creates catalog revision ${revision}.`}
      >
        <input
          id={id("source-title")}
          value={sourceTitle}
          onChange={(event) => setSourceTitle(event.target.value)}
          aria-invalid={Boolean(errors.sourceTitle)}
          aria-describedby={describedBy(
            id("source-title"),
            errors.sourceTitle,
            `Saving creates catalog revision ${revision}.`,
          )}
        />
      </Field>
      <Field
        htmlFor={id("source-uri")}
        label="Source URI"
        hint="Optional reference to an uploaded file or authoritative page."
      >
        <input
          id={id("source-uri")}
          value={sourceUri}
          onChange={(event) => setSourceUri(event.target.value)}
        />
      </Field>

      {/* Topology and antenna choice are the two inputs that most change which parts
          get ordered, so they stay on the everyday path; everything else is detail. */}
      <fieldset className="bom-configuration">
        <legend>Bill of materials</legend>
        <p className="bom-configuration__resolution">{resolutionHint}</p>
        <Field
          htmlFor={id("topology")}
          label="Topology"
          hint="Protection and channel arrangement. Changes radio, coupler, and licence counts."
        >
          <select
            id={id("topology")}
            value={topology}
            onChange={(event) => setTopology(event.target.value as LinkTopology | "")}
            aria-describedby={describedBy(
              id("topology"),
              undefined,
              "Protection and channel arrangement. Changes radio, coupler, and licence counts.",
            )}
          >
            <option value="">Not set</option>
            {TOPOLOGIES.map((value) => (
              <option key={value} value={value}>
                {linkTopologyLabel(value)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          htmlFor={id("antenna-selection")}
          label="Antenna"
          hint="Integrated uses the built-in antenna. External adds a separate antenna."
        >
          <select
            id={id("antenna-selection")}
            value={antennaSelection}
            onChange={(event) =>
              setAntennaSelection(event.target.value as AntennaSelectionKind | "")
            }
            aria-describedby={describedBy(
              id("antenna-selection"),
              undefined,
              "Integrated uses the built-in antenna. External adds a separate antenna.",
            )}
          >
            <option value="">Not set</option>
            {ANTENNA_SELECTIONS.map((value) => (
              <option key={value} value={value}>
                {antennaSelectionLabel(value)}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>

      <AdvancedSection
        summary="Regulatory variant, frequency plan, power, mounting, project overrides"
        defaultOpen={advancedPrefilled}
      >
        <Field
          htmlFor={id("regulatory-variant")}
          label="Regulatory variant"
          hint="Suggested regulatory variants are fictional examples. Check certifications independently."
        >
          <select
            id={id("regulatory-variant")}
            value={regulatoryVariantId}
            onChange={(event) => setRegulatoryVariantId(event.target.value)}
          >
            <option value="">Not set</option>
            {variantOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
            {unknownVariant ? (
              <option value={regulatoryVariantId}>
                {regulatoryVariantId} (not in the loaded catalog)
              </option>
            ) : null}
          </select>
        </Field>
        <Field
          htmlFor={id("center-frequency")}
          label="Centre frequency"
          error={errors.centerFrequency}
          hint="Stored in hertz. A GHz or MHz suffix you type overrides the unit selector."
        >
          <span className="frequency-field">
            <input
              id={id("center-frequency")}
              inputMode="decimal"
              value={centerFrequency}
              onChange={(event) => setCenterFrequency(event.target.value)}
              aria-invalid={Boolean(errors.centerFrequency)}
              aria-describedby={describedBy(
                id("center-frequency"),
                errors.centerFrequency,
                "Stored in hertz. A GHz or MHz suffix you type overrides the unit selector.",
              )}
            />
            <select
              aria-label="Centre frequency unit"
              value={centerFrequencyUnit}
              onChange={(event) => setCenterFrequencyUnit(event.target.value as FrequencyUnit)}
            >
              {FREQUENCY_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          </span>
        </Field>
        <Field
          htmlFor={id("channel-width")}
          label="Channel width (MHz)"
          error={errors.channelWidth}
          hint="Stored in hertz; 40 means 40 MHz."
        >
          <input
            id={id("channel-width")}
            inputMode="decimal"
            value={channelWidth}
            onChange={(event) => setChannelWidth(event.target.value)}
            aria-invalid={Boolean(errors.channelWidth)}
            aria-describedby={describedBy(
              id("channel-width"),
              errors.channelWidth,
              "Stored in hertz; 40 means 40 MHz.",
            )}
          />
        </Field>
        <Field
          htmlFor={id("antenna-record")}
          label="External antenna record"
          hint="Applies when the antenna is external. Only catalog antennas are offered — a guessed part number is worse than none."
        >
          <select
            id={id("antenna-record")}
            value={antennaRecordId}
            onChange={(event) => setAntennaRecordId(event.target.value)}
          >
            <option value="">Not set</option>
            {antennaOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
            {unknownAntenna ? (
              <option value={antennaRecordId}>{antennaRecordId} (not in the loaded catalog)</option>
            ) : null}
          </select>
        </Field>
        <Field
          htmlFor={id("power-option")}
          label="Power option"
          hint="Power supply for this installation."
        >
          <input
            id={id("power-option")}
            value={powerOption}
            onChange={(event) => setPowerOption(event.target.value)}
          />
        </Field>
        <Field
          htmlFor={id("mounting-option")}
          label="Mounting option"
          hint="Vendor mounting choice, e.g. tilt bracket."
        >
          <input
            id={id("mounting-option")}
            value={mountingOption}
            onChange={(event) => setMountingOption(event.target.value)}
          />
        </Field>
        <Field
          htmlFor={id("capacity-license")}
          label="Capacity licence (Mbps)"
          error={errors.capacityLicense}
          hint="The licensed throughput tier ordered for this end."
        >
          <input
            id={id("capacity-license")}
            inputMode="decimal"
            value={capacityLicense}
            onChange={(event) => setCapacityLicense(event.target.value)}
            aria-invalid={Boolean(errors.capacityLicense)}
            aria-describedby={describedBy(
              id("capacity-license"),
              errors.capacityLicense,
              "The licensed throughput tier ordered for this end.",
            )}
          />
        </Field>
        <Field
          htmlFor={id("overrides")}
          label="Project overrides (JSON)"
          error={errors.overrideJson}
          hint="Installation-specific values only; catalog facts belong in catalog records."
        >
          <textarea
            id={id("overrides")}
            rows={6}
            value={overrideJson}
            onChange={(event) => setOverrideJson(event.target.value)}
            aria-invalid={Boolean(errors.overrideJson)}
            aria-describedby={describedBy(
              id("overrides"),
              errors.overrideJson,
              "Project-specific JSON object.",
            )}
          />
        </Field>
        <Field
          htmlFor={id("override-reason")}
          label="Override reason"
          error={errors.overrideReason}
        >
          <input
            id={id("override-reason")}
            value={overrideReason}
            onChange={(event) => setOverrideReason(event.target.value)}
            aria-invalid={Boolean(errors.overrideReason)}
            aria-describedby={describedBy(id("override-reason"), errors.overrideReason)}
          />
        </Field>
      </AdvancedSection>
      {formError ? (
        <p className="entity-editor__error" role="alert">
          {formError}
        </p>
      ) : null}
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="equipment binding"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
