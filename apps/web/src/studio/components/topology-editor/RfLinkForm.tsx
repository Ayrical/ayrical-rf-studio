import { channelWidthAuthorizationWarnings } from "@ayrical-rf/catalog-core";
import type { Device, NetworkInterface, RfLink, Site } from "@ayrical-rf/project-core";
import { useId, useMemo, useState } from "react";
import { lifecycleStateLabel, linkKindLabel } from "../../domain/enumLabels";
import { allowedLinkTransitions, type LinkTransition } from "../../domain/linkLifecycle";
import { manualProvenance } from "../../domain/topologyEditor";
import { useUnitSystem } from "../../domain/unitPreference";
import { lengthEntryValue } from "../../domain/units";
import {
  AdvancedSection,
  describedBy,
  EntityFormActions,
  Field,
  type FieldErrors,
  finiteNumber,
  lengthField,
  optionalNumber,
  requiredText,
  UnitLengthField,
  useSubmitErrorFocus,
  ValidationSummary,
} from "./FormControls";

interface RfLinkFormProps {
  devices: Device[];
  entityId: string;
  existing?: RfLink | undefined;
  initialSiteId?: string | undefined;
  interfaces: NetworkInterface[];
  scenarioId: string;
  sites: Site[];
  onRequestDelete?: (() => void) | undefined;
  onSubmit: (entity: RfLink) => void;
  /** Commit a lifecycle transition as its own labeled, reversible transaction. */
  onTransition?: ((transition: LinkTransition) => void) | undefined;
}

interface EndpointFieldsProps {
  label: string;
  idPrefix: string;
  siteId: string;
  deviceId: string;
  interfaceId: string;
  antennaHeight: string;
  sites: Site[];
  devices: Device[];
  interfaces: NetworkInterface[];
  errors: FieldErrors;
  previousHeightMeters?: number | undefined;
  onSite: (value: string) => void;
  onDevice: (value: string) => void;
  onInterface: (value: string) => void;
  onHeight: (value: string) => void;
}

function EndpointFields(props: EndpointFieldsProps) {
  const {
    label,
    idPrefix,
    siteId,
    deviceId,
    interfaceId,
    antennaHeight,
    sites,
    devices,
    interfaces,
    errors,
    previousHeightMeters,
    onSite,
    onDevice,
    onInterface,
    onHeight,
  } = props;
  const siteDevices = devices.filter((device) => device.siteId === siteId);
  const deviceInterfaces = interfaces.filter((entry) => entry.deviceId === deviceId);
  return (
    <fieldset className="endpoint-fields">
      <legend>{label}</legend>
      <Field htmlFor={`${idPrefix}-site`} label="Site" error={errors[`${label}.site`]}>
        <select
          id={`${idPrefix}-site`}
          value={siteId}
          onChange={(event) => onSite(event.target.value)}
          aria-invalid={Boolean(errors[`${label}.site`])}
          aria-describedby={describedBy(`${idPrefix}-site`, errors[`${label}.site`])}
        >
          <option value="">Choose a site</option>
          {sites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
            </option>
          ))}
        </select>
      </Field>
      <UnitLengthField
        htmlFor={`${idPrefix}-height`}
        label="Antenna height AGL"
        value={antennaHeight}
        onChange={onHeight}
        error={errors[`${label}.height`]}
        previousMeters={previousHeightMeters}
      />
      <AdvancedSection
        summary="Radio and interface assignment"
        defaultOpen={Boolean(deviceId || interfaceId)}
      >
        <Field
          htmlFor={`${idPrefix}-device`}
          label="Radio/device"
          hint="Optional when the equipment record has not been created yet."
        >
          <select
            id={`${idPrefix}-device`}
            value={deviceId}
            onChange={(event) => onDevice(event.target.value)}
            aria-describedby={`${idPrefix}-device-hint`}
          >
            <option value="">Unassigned</option>
            {siteDevices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </Field>
        <Field htmlFor={`${idPrefix}-interface`} label="RF interface">
          <select
            id={`${idPrefix}-interface`}
            value={interfaceId}
            onChange={(event) => onInterface(event.target.value)}
            disabled={!deviceId}
          >
            <option value="">Unassigned</option>
            {deviceInterfaces.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
      </AdvancedSection>
    </fieldset>
  );
}

export function RfLinkForm(props: RfLinkFormProps) {
  const {
    devices,
    entityId,
    existing,
    initialSiteId,
    interfaces,
    scenarioId,
    sites,
    onRequestDelete,
    onSubmit,
    onTransition,
  } = props;
  const prefix = useId();
  const unitSystem = useUnitSystem();
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState<RfLink["kind"]>(existing?.kind ?? "ptp");
  const [siteA, setSiteA] = useState(
    existing?.endpointA.siteId ?? initialSiteId ?? sites[0]?.id ?? "",
  );
  const [siteB, setSiteB] = useState(existing?.endpointB.siteId ?? "");
  const [deviceA, setDeviceA] = useState(existing?.endpointA.deviceId ?? "");
  const [deviceB, setDeviceB] = useState(existing?.endpointB.deviceId ?? "");
  const [interfaceA, setInterfaceA] = useState(existing?.endpointA.interfaceId ?? "");
  const [interfaceB, setInterfaceB] = useState(existing?.endpointB.interfaceId ?? "");
  const [heightA, setHeightA] = useState(() =>
    lengthEntryValue(existing?.endpointA.antennaHeightM, unitSystem),
  );
  const [heightB, setHeightB] = useState(() =>
    lengthEntryValue(existing?.endpointB.antennaHeightM, unitSystem),
  );
  const [frequency, setFrequency] = useState(String(existing?.frequencyMHz ?? ""));
  const [channelWidth, setChannelWidth] = useState(String(existing?.channelWidthMHz ?? ""));
  const [txPower, setTxPower] = useState(String(existing?.txPowerDbm ?? ""));
  const [polarization, setPolarization] = useState(existing?.polarization ?? "");
  const [availability, setAvailability] = useState(
    String(existing?.targetAvailabilityPercent ?? ""),
  );
  // Lifecycle state is not a free field: new links start "proposed" and existing links
  // change state only through the guarded transition buttons below, each its own
  // labeled transaction. Field edits never move a link's lifecycle state.
  const state: RfLink["state"] = existing?.state ?? "proposed";
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const channelWidthWarning = useMemo(() => {
    if (!frequency.trim() || !channelWidth.trim()) return undefined;
    const centerFrequencyMHz = Number(frequency);
    const channelWidthMHz = Number(channelWidth);
    if (!Number.isFinite(centerFrequencyMHz) || !Number.isFinite(channelWidthMHz)) return undefined;
    return channelWidthAuthorizationWarnings({
      regionCode: "US",
      centerFrequencyHz: centerFrequencyMHz * 1_000_000,
      channelWidthHz: channelWidthMHz * 1_000_000,
    })[0];
  }, [channelWidth, frequency]);

  const updateSiteA = (value: string) => {
    setSiteA(value);
    setDeviceA("");
    setInterfaceA("");
  };
  const updateSiteB = (value: string) => {
    setSiteB(value);
    setDeviceB("");
    setInterfaceB("");
  };
  const updateDeviceA = (value: string) => {
    setDeviceA(value);
    setInterfaceA("");
  };
  const updateDeviceB = (value: string) => {
    setDeviceB(value);
    setInterfaceB("");
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "name", name, "Name");
    requiredText(nextErrors, "A.site", siteA, "Endpoint A site");
    requiredText(nextErrors, "B.site", siteB, "Endpoint B site");
    if (siteA && siteA === siteB) nextErrors["B.site"] = "Endpoints must use different sites.";
    const antennaHeightAM = lengthField(
      nextErrors,
      "A.height",
      heightA,
      "Endpoint A antenna height",
      unitSystem,
      { required: true, min: 0 },
    );
    const antennaHeightBM = lengthField(
      nextErrors,
      "B.height",
      heightB,
      "Endpoint B antenna height",
      unitSystem,
      { required: true, min: 0 },
    );
    finiteNumber(nextErrors, "frequency", frequency, "Center frequency", {
      required: true,
      min: 1,
    });
    finiteNumber(nextErrors, "channelWidth", channelWidth, "Channel width", {
      required: true,
      min: 0.001,
    });
    finiteNumber(nextErrors, "txPower", txPower, "TX power", { min: -200, max: 200 });
    finiteNumber(nextErrors, "availability", availability, "Target availability", {
      min: 0,
      max: 100,
    });
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    const normalizedTxPower = optionalNumber(txPower);
    const normalizedAvailability = optionalNumber(availability);
    onSubmit({
      id: entityId,
      scenarioId,
      name: name.trim(),
      kind,
      endpointA: {
        siteId: siteA,
        ...(deviceA ? { deviceId: deviceA } : {}),
        ...(interfaceA ? { interfaceId: interfaceA } : {}),
        antennaHeightM: antennaHeightAM ?? 0,
      },
      endpointB: {
        siteId: siteB,
        ...(deviceB ? { deviceId: deviceB } : {}),
        ...(interfaceB ? { interfaceId: interfaceB } : {}),
        antennaHeightM: antennaHeightBM ?? 0,
      },
      frequencyMHz: Number(frequency),
      channelWidthMHz: Number(channelWidth),
      ...(normalizedTxPower === undefined ? {} : { txPowerDbm: normalizedTxPower }),
      ...(polarization
        ? { polarization: polarization as NonNullable<RfLink["polarization"]> }
        : {}),
      ...(normalizedAvailability === undefined
        ? {}
        : { targetAvailabilityPercent: normalizedAvailability }),
      state,
      provenance: manualProvenance(new Date().toISOString()),
    });
  };

  return (
    <form className="entity-form entity-form--link" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field htmlFor={`${prefix}-name`} label="Link name" error={errors.name}>
          <input
            data-editor-initial-focus
            id={`${prefix}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy(`${prefix}-name`, errors.name)}
          />
        </Field>
        <Field htmlFor={`${prefix}-kind`} label="Link type">
          <select
            id={`${prefix}-kind`}
            value={kind}
            onChange={(event) => setKind(event.target.value as RfLink["kind"])}
          >
            {(["ptp", "pmp", "mesh", "licensed-microwave", "unlicensed"] as const).map((value) => (
              <option key={value} value={value}>
                {linkKindLabel(value)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="endpoint-grid">
        <EndpointFields
          label="A"
          idPrefix={`${prefix}-a`}
          siteId={siteA}
          deviceId={deviceA}
          interfaceId={interfaceA}
          antennaHeight={heightA}
          sites={sites}
          devices={devices}
          interfaces={interfaces}
          errors={errors}
          previousHeightMeters={existing?.endpointA.antennaHeightM}
          onSite={updateSiteA}
          onDevice={updateDeviceA}
          onInterface={setInterfaceA}
          onHeight={setHeightA}
        />
        <EndpointFields
          label="B"
          idPrefix={`${prefix}-b`}
          siteId={siteB}
          deviceId={deviceB}
          interfaceId={interfaceB}
          antennaHeight={heightB}
          sites={sites}
          devices={devices}
          interfaces={interfaces}
          errors={errors}
          previousHeightMeters={existing?.endpointB.antennaHeightM}
          onSite={updateSiteB}
          onDevice={updateDeviceB}
          onInterface={setInterfaceB}
          onHeight={setHeightB}
        />
      </div>
      <div className="entity-form__grid">
        <Field
          htmlFor={`${prefix}-frequency`}
          label="Center frequency (MHz)"
          error={errors.frequency}
          hint="Required link input; no catalog value is assumed."
        >
          <input
            id={`${prefix}-frequency`}
            inputMode="decimal"
            value={frequency}
            onChange={(event) => setFrequency(event.target.value)}
            aria-invalid={Boolean(errors.frequency)}
            aria-describedby={describedBy(`${prefix}-frequency`, errors.frequency, "hint")}
          />
        </Field>
        <Field
          htmlFor={`${prefix}-channel`}
          label="Channel width (MHz)"
          error={errors.channelWidth}
        >
          <input
            id={`${prefix}-channel`}
            inputMode="decimal"
            value={channelWidth}
            onChange={(event) => setChannelWidth(event.target.value)}
            aria-invalid={Boolean(errors.channelWidth)}
            aria-describedby={describedBy(`${prefix}-channel`, errors.channelWidth)}
          />
        </Field>
        <Field
          htmlFor={`${prefix}-power`}
          label="TX power (dBm)"
          error={errors.txPower}
          hint="Leave blank when not yet selected or verified."
        >
          <input
            id={`${prefix}-power`}
            inputMode="decimal"
            value={txPower}
            onChange={(event) => setTxPower(event.target.value)}
            aria-invalid={Boolean(errors.txPower)}
            aria-describedby={describedBy(`${prefix}-power`, errors.txPower, "hint")}
          />
        </Field>
        <Field htmlFor={`${prefix}-polarization`} label="Polarization">
          <select
            id={`${prefix}-polarization`}
            value={polarization}
            onChange={(event) => setPolarization(event.target.value)}
          >
            <option value="">Not set</option>
            {(["horizontal", "vertical", "dual", "circular"] as const).map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </Field>
        <Field
          htmlFor={`${prefix}-availability`}
          label="Target availability (%)"
          error={errors.availability}
          hint="A target only; this editor does not claim an availability calculation."
        >
          <input
            id={`${prefix}-availability`}
            inputMode="decimal"
            value={availability}
            onChange={(event) => setAvailability(event.target.value)}
            aria-invalid={Boolean(errors.availability)}
            aria-describedby={describedBy(`${prefix}-availability`, errors.availability, "hint")}
          />
        </Field>
        <div className="editor-field">
          <span className="editor-field__label">Lifecycle state</span>
          {existing ? (
            <div className="link-lifecycle">
              <span className="pill" data-status="info">
                {lifecycleStateLabel(state)}
              </span>
              <div className="link-lifecycle__actions">
                {allowedLinkTransitions(state).map((transition) => (
                  <button
                    key={transition.to}
                    type="button"
                    className={transition.guarded ? "btn btn--secondary" : "btn btn--ghost"}
                    onClick={() => onTransition?.(transition)}
                  >
                    {transition.verb === "Retire"
                      ? "Retire"
                      : `${transition.verb} to ${transition.label}`}
                  </button>
                ))}
              </div>
              <small>
                Lifecycle changes commit separately from field edits, each as its own reversible
                transaction.
              </small>
            </div>
          ) : (
            <p className="link-lifecycle__new">
              New links start as <strong>{lifecycleStateLabel("proposed")}</strong>. Save first,
              then use the guarded transitions to advance the lifecycle.
            </p>
          )}
        </div>
      </div>
      {channelWidthWarning ? (
        <div className="channel-width-warning" role="status" aria-live="polite">
          <span aria-hidden="true">⚠</span>
          <span>{channelWidthWarning.message}</span>
        </div>
      ) : null}
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="RF link"
        onRequestDelete={onRequestDelete}
      />
    </form>
  );
}
