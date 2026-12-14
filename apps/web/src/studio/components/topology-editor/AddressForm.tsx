import {
  type IpAddress,
  type IpPrefix,
  ipAddressSchema,
  type NetworkInterface,
} from "@ayrical-rf/project-core";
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

interface AddressFormProps {
  entityId: string;
  existing?: IpAddress | undefined;
  initialInterfaceId?: string | undefined;
  interfaces: NetworkInterface[];
  prefixes: IpPrefix[];
  onRequestDelete?: (() => void) | undefined;
  onSubmit: (entity: IpAddress) => void;
}

export function AddressForm(props: AddressFormProps) {
  const {
    entityId,
    existing,
    initialInterfaceId,
    interfaces,
    prefixes,
    onRequestDelete,
    onSubmit,
  } = props;
  const prefix = useId();
  const [address, setAddress] = useState(existing?.address ?? "");
  const [interfaceId, setInterfaceId] = useState(
    existing?.interfaceId ?? initialInterfaceId ?? interfaces[0]?.id ?? "",
  );
  const [prefixId, setPrefixId] = useState(existing?.prefixId ?? "");
  const [role, setRole] = useState<IpAddress["role"]>(existing?.role ?? "management");
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const id = (field: string) => `${prefix}-${field}`;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "address", address, "IP address");
    requiredText(nextErrors, "interfaceId", interfaceId, "Interface");
    const normalizedPrefixId = optionalText(prefixId);
    const entity: IpAddress = {
      id: entityId,
      address: address.trim(),
      interfaceId,
      ...(normalizedPrefixId ? { prefixId: normalizedPrefixId } : {}),
      role,
      provenance: manualProvenance(new Date().toISOString()),
    };
    const parsed = ipAddressSchema.safeParse(entity);
    if (!parsed.success && !nextErrors.address)
      nextErrors.address = "Enter a valid IPv4 or IPv6 address without a prefix length.";
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    onSubmit(entity);
  };

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field htmlFor={id("address")} label="IP address" error={errors.address}>
          <input
            data-editor-initial-focus
            id={id("address")}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            aria-invalid={Boolean(errors.address)}
            aria-describedby={describedBy(id("address"), errors.address)}
          />
        </Field>
        <Field htmlFor={id("interface")} label="Interface" error={errors.interfaceId}>
          <select
            id={id("interface")}
            value={interfaceId}
            onChange={(event) => setInterfaceId(event.target.value)}
            aria-invalid={Boolean(errors.interfaceId)}
            aria-describedby={describedBy(id("interface"), errors.interfaceId)}
          >
            <option value="">Choose an interface</option>
            {interfaces.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <AdvancedSection
        summary="Network prefix and address role"
        defaultOpen={Boolean(existing?.prefixId || (existing && existing.role !== "management"))}
      >
        <div className="entity-form__grid">
          <Field htmlFor={id("prefix")} label="Network prefix">
            <select
              id={id("prefix")}
              value={prefixId}
              onChange={(event) => setPrefixId(event.target.value)}
            >
              <option value="">Not assigned</option>
              {prefixes.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.cidr}
                  {entry.name ? ` · ${entry.name}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field htmlFor={id("role")} label="Address role">
            <select
              id={id("role")}
              value={role}
              onChange={(event) => setRole(event.target.value as IpAddress["role"])}
            >
              {(["primary", "secondary", "management", "loopback", "other"] as const).map(
                (value) => (
                  <option key={value}>{value}</option>
                ),
              )}
            </select>
          </Field>
        </div>
      </AdvancedSection>
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="IP address"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
