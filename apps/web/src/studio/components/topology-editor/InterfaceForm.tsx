import type { Device, NetworkInterface } from "@ayrical-rf/project-core";
import { useId, useState } from "react";
import { manualProvenance } from "../../domain/topologyEditor";
import {
  AdvancedSection,
  describedBy,
  EntityFormActions,
  Field,
  type FieldErrors,
  finiteNumber,
  integerList,
  optionalNumber,
  optionalText,
  requiredText,
  useSubmitErrorFocus,
  ValidationSummary,
} from "./FormControls";

interface InterfaceFormProps {
  devices: Device[];
  entityId: string;
  existing?: NetworkInterface | undefined;
  initialDeviceId?: string | undefined;
  onRequestDelete?: (() => void) | undefined;
  onSubmit: (entity: NetworkInterface) => void;
}

export function InterfaceForm(props: InterfaceFormProps) {
  const { devices, entityId, existing, initialDeviceId, onRequestDelete, onSubmit } = props;
  const prefix = useId();
  const [name, setName] = useState(existing?.name ?? "");
  const [deviceId, setDeviceId] = useState(
    existing?.deviceId ?? initialDeviceId ?? devices[0]?.id ?? "",
  );
  const [kind, setKind] = useState<NetworkInterface["kind"]>(existing?.kind ?? "ethernet");
  const [macAddress, setMacAddress] = useState(existing?.macAddress ?? "");
  const [mtu, setMtu] = useState(String(existing?.mtu ?? ""));
  const [vlans, setVlans] = useState(existing?.vlanIds.join(", ") ?? "");
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const id = (field: string) => `${prefix}-${field}`;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "name", name, "Name");
    requiredText(nextErrors, "deviceId", deviceId, "Device");
    if (macAddress.trim() && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(macAddress.trim()))
      nextErrors.macAddress = "Use a colon-delimited MAC address.";
    finiteNumber(nextErrors, "mtu", mtu, "MTU", { min: 576, max: 65_535 });
    const vlanIds = integerList(vlans);
    if (
      vlans.trim() &&
      (vlanIds.some((vlan) => !Number.isInteger(vlan) || vlan < 1 || vlan > 4094) ||
        vlanIds.some(Number.isNaN))
    )
      nextErrors.vlans = "VLANs must be comma-separated integers from 1 through 4094.";
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    const normalizedMacAddress = optionalText(macAddress)?.toLowerCase();
    const normalizedMtu = optionalNumber(mtu);
    onSubmit({
      id: entityId,
      deviceId,
      name: name.trim(),
      kind,
      ...(normalizedMacAddress ? { macAddress: normalizedMacAddress } : {}),
      ...(normalizedMtu === undefined ? {} : { mtu: normalizedMtu }),
      vlanIds,
      provenance: manualProvenance(new Date().toISOString()),
    });
  };

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field htmlFor={id("name")} label="Interface name" error={errors.name}>
          <input
            data-editor-initial-focus
            id={id("name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy(id("name"), errors.name)}
          />
        </Field>
        <Field htmlFor={id("device")} label="Device" error={errors.deviceId}>
          <select
            id={id("device")}
            value={deviceId}
            onChange={(event) => setDeviceId(event.target.value)}
            aria-invalid={Boolean(errors.deviceId)}
            aria-describedby={describedBy(id("device"), errors.deviceId)}
          >
            <option value="">Choose a device</option>
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </Field>
        <Field htmlFor={id("kind")} label="Media type">
          <select
            id={id("kind")}
            value={kind}
            onChange={(event) => setKind(event.target.value as NetworkInterface["kind"])}
          >
            {(["ethernet", "fiber", "wireless", "loopback", "tunnel", "other"] as const).map(
              (value) => (
                <option key={value}>{value}</option>
              ),
            )}
          </select>
        </Field>
      </div>
      <AdvancedSection
        summary="MAC address, MTU and VLANs"
        defaultOpen={Boolean(existing?.macAddress || existing?.mtu || existing?.vlanIds.length)}
        hasErrors={Boolean(errors.macAddress || errors.mtu || errors.vlans)}
      >
        <div className="entity-form__grid">
          <Field htmlFor={id("mac")} label="MAC address" error={errors.macAddress}>
            <input
              id={id("mac")}
              placeholder="00:11:22:33:44:55"
              value={macAddress}
              onChange={(event) => setMacAddress(event.target.value)}
              aria-invalid={Boolean(errors.macAddress)}
              aria-describedby={describedBy(id("mac"), errors.macAddress)}
            />
          </Field>
          <Field htmlFor={id("mtu")} label="MTU" error={errors.mtu}>
            <input
              id={id("mtu")}
              inputMode="numeric"
              value={mtu}
              onChange={(event) => setMtu(event.target.value)}
              aria-invalid={Boolean(errors.mtu)}
              aria-describedby={describedBy(id("mtu"), errors.mtu)}
            />
          </Field>
          <Field
            htmlFor={id("vlans")}
            label="VLAN IDs"
            error={errors.vlans}
            hint="Comma-separated; blank means untagged or not recorded."
          >
            <input
              id={id("vlans")}
              value={vlans}
              onChange={(event) => setVlans(event.target.value)}
              aria-invalid={Boolean(errors.vlans)}
              aria-describedby={describedBy(id("vlans"), errors.vlans, "hint")}
            />
          </Field>
        </div>
      </AdvancedSection>
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="interface"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
