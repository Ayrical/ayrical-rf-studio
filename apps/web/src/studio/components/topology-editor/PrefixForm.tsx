import type { IpPrefix } from "@ayrical-rf/project-core";
import { ipPrefixSchema } from "@ayrical-rf/project-core";
import { useId, useState } from "react";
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

interface PrefixFormProps {
  entityId: string;
  existing?: IpPrefix | undefined;
  scenarioId: string;
  onRequestDelete?: (() => void) | undefined;
  onSubmit: (entity: IpPrefix) => void;
}

export function PrefixForm({
  entityId,
  existing,
  scenarioId,
  onRequestDelete,
  onSubmit,
}: PrefixFormProps) {
  const prefix = useId();
  const [cidr, setCidr] = useState(existing?.cidr ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [vrf, setVrf] = useState(existing?.vrf ?? "");
  const [vlanId, setVlanId] = useState(String(existing?.vlanId ?? ""));
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const id = (field: string) => `${prefix}-${field}`;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "cidr", cidr, "CIDR");
    finiteNumber(nextErrors, "vlanId", vlanId, "VLAN ID", { min: 1, max: 4094 });
    if (vlanId.trim() && !Number.isInteger(Number(vlanId)))
      nextErrors.vlanId = "VLAN ID must be an integer.";
    const normalizedName = optionalText(name);
    const normalizedVrf = optionalText(vrf);
    const normalizedVlanId = optionalNumber(vlanId);
    const entity: IpPrefix = {
      id: entityId,
      scenarioId,
      cidr: cidr.trim(),
      ...(normalizedName ? { name: normalizedName } : {}),
      ...(normalizedVrf ? { vrf: normalizedVrf } : {}),
      ...(normalizedVlanId === undefined ? {} : { vlanId: normalizedVlanId }),
      provenance: manualProvenance(new Date().toISOString()),
    };
    const parsed = ipPrefixSchema.safeParse(entity);
    if (!parsed.success && !nextErrors.cidr)
      nextErrors.cidr = "Enter valid IPv4 or IPv6 CIDR notation.";
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    onSubmit(entity);
  };

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field
          htmlFor={id("cidr")}
          label="Network CIDR"
          error={errors.cidr}
          hint="For example, 10.42.0.0/16 or 2001:db8::/48"
        >
          <input
            data-editor-initial-focus
            id={id("cidr")}
            value={cidr}
            onChange={(event) => setCidr(event.target.value)}
            aria-invalid={Boolean(errors.cidr)}
            aria-describedby={describedBy(id("cidr"), errors.cidr, "hint")}
          />
        </Field>
        <Field htmlFor={id("name")} label="Network name">
          <input id={id("name")} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
      </div>
      <AdvancedSection
        summary="VRF and VLAN"
        defaultOpen={Boolean(existing?.vrf || existing?.vlanId)}
        hasErrors={Boolean(errors.vlanId)}
      >
        <div className="entity-form__grid">
          <Field htmlFor={id("vrf")} label="VRF">
            <input id={id("vrf")} value={vrf} onChange={(event) => setVrf(event.target.value)} />
          </Field>
          <Field htmlFor={id("vlan")} label="VLAN ID" error={errors.vlanId}>
            <input
              id={id("vlan")}
              inputMode="numeric"
              value={vlanId}
              onChange={(event) => setVlanId(event.target.value)}
              aria-invalid={Boolean(errors.vlanId)}
              aria-describedby={describedBy(id("vlan"), errors.vlanId)}
            />
          </Field>
        </div>
      </AdvancedSection>
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="IP network"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
