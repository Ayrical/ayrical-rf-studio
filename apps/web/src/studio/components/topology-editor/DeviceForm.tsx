import type { Device, ProjectEquipmentBinding, Site } from "@ayrical-rf/project-core";
import { useId, useState } from "react";
import { manualProvenance } from "../../domain/topologyEditor";
import {
  AdvancedSection,
  describedBy,
  EntityFormActions,
  Field,
  type FieldErrors,
  optionalText,
  requiredText,
  useSubmitErrorFocus,
  ValidationSummary,
} from "./FormControls";

interface DeviceFormProps {
  entityId: string;
  equipment: ProjectEquipmentBinding[];
  existing?: Device | undefined;
  initialSiteId?: string | undefined;
  scenarioId: string;
  sites: Site[];
  onRequestDelete?: (() => void) | undefined;
  onSubmit: (entity: Device) => void;
}

export function DeviceForm(props: DeviceFormProps) {
  const {
    entityId,
    equipment,
    existing,
    initialSiteId,
    scenarioId,
    sites,
    onRequestDelete,
    onSubmit,
  } = props;
  const prefix = useId();
  const [name, setName] = useState(existing?.name ?? "");
  const [siteId, setSiteId] = useState(existing?.siteId ?? initialSiteId ?? sites[0]?.id ?? "");
  const [role, setRole] = useState<NonNullable<Device["role"]>>(existing?.role ?? "radio");
  const [equipmentId, setEquipmentId] = useState(existing?.equipmentId ?? "");
  const [serialNumber, setSerialNumber] = useState(existing?.serialNumber ?? "");
  const [assetTag, setAssetTag] = useState(existing?.assetTag ?? "");
  const [firmwareVersion, setFirmwareVersion] = useState(existing?.firmwareVersion ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const id = (field: string) => `${prefix}-${field}`;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "name", name, "Name");
    requiredText(nextErrors, "siteId", siteId, "Site");
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    const normalizedEquipmentId = optionalText(equipmentId);
    const normalizedSerialNumber = optionalText(serialNumber);
    const normalizedAssetTag = optionalText(assetTag);
    const normalizedFirmwareVersion = optionalText(firmwareVersion);
    const normalizedNotes = optionalText(notes);
    onSubmit({
      id: entityId,
      scenarioId,
      siteId,
      name: name.trim(),
      role,
      ...(normalizedEquipmentId ? { equipmentId: normalizedEquipmentId } : {}),
      ...(normalizedSerialNumber ? { serialNumber: normalizedSerialNumber } : {}),
      ...(normalizedAssetTag ? { assetTag: normalizedAssetTag } : {}),
      ...(normalizedFirmwareVersion ? { firmwareVersion: normalizedFirmwareVersion } : {}),
      ...(normalizedNotes ? { notes: normalizedNotes } : {}),
      provenance: manualProvenance(new Date().toISOString()),
    });
  };

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field htmlFor={id("name")} label="Device name" error={errors.name}>
          <input
            data-editor-initial-focus
            id={id("name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy(id("name"), errors.name)}
          />
        </Field>
        <Field htmlFor={id("site")} label="Site" error={errors.siteId}>
          <select
            id={id("site")}
            value={siteId}
            onChange={(event) => setSiteId(event.target.value)}
            aria-invalid={Boolean(errors.siteId)}
            aria-describedby={describedBy(id("site"), errors.siteId)}
          >
            <option value="">Choose a site</option>
            {sites.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </select>
        </Field>
        <Field htmlFor={id("role")} label="Role">
          <select
            id={id("role")}
            value={role}
            onChange={(event) => setRole(event.target.value as Device["role"])}
          >
            {(["radio", "router", "switch", "firewall", "server", "power", "other"] as const).map(
              (value) => (
                <option key={value}>{value}</option>
              ),
            )}
          </select>
        </Field>
        <Field
          htmlFor={id("equipment")}
          label="Catalog equipment"
          hint="Only records already stored in this project are shown."
        >
          <select
            id={id("equipment")}
            value={equipmentId}
            onChange={(event) => setEquipmentId(event.target.value)}
            aria-describedby={`${id("equipment")}-hint`}
          >
            <option value="">Unassigned</option>
            {equipment.map((record) => (
              <option key={record.id} value={record.id}>
                {record.displayName} ({record.catalogSnapshot?.lifecycle ?? "pin unavailable"})
              </option>
            ))}
          </select>
        </Field>
      </div>
      <AdvancedSection
        summary="Serial number, asset tag, firmware and notes"
        defaultOpen={Boolean(
          existing?.serialNumber ||
            existing?.assetTag ||
            existing?.firmwareVersion ||
            existing?.notes,
        )}
      >
        <div className="entity-form__grid">
          <Field htmlFor={id("serial")} label="Serial number">
            <input
              id={id("serial")}
              value={serialNumber}
              onChange={(event) => setSerialNumber(event.target.value)}
            />
          </Field>
          <Field htmlFor={id("asset")} label="Asset tag">
            <input
              id={id("asset")}
              value={assetTag}
              onChange={(event) => setAssetTag(event.target.value)}
            />
          </Field>
          <Field htmlFor={id("firmware")} label="Firmware version">
            <input
              id={id("firmware")}
              value={firmwareVersion}
              onChange={(event) => setFirmwareVersion(event.target.value)}
            />
          </Field>
          <Field htmlFor={id("notes")} label="Notes">
            <textarea
              id={id("notes")}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </Field>
        </div>
      </AdvancedSection>
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="device"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
