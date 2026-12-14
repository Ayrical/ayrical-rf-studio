import type { EntityTypeMap, ProjectCommand, ProjectState } from "@ayrical-rf/project-core";
import { AlertTriangle, Network, Plus, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lifecycleStateLabel } from "../domain/enumLabels";
import { type LinkTransition, linkTransitionReason } from "../domain/linkLifecycle";
import {
  createEntityId,
  deletionImpact,
  type EditableEntityType,
  type EditorIntent,
  entityForType,
  manualProvenance,
  type TopologyApplyResponse,
} from "../domain/topologyEditor";
import { EmptyState } from "./EmptyState";
import { AddressForm } from "./topology-editor/AddressForm";
import { DeviceForm } from "./topology-editor/DeviceForm";
import { EquipmentForm } from "./topology-editor/EquipmentForm";
import { InterfaceForm } from "./topology-editor/InterfaceForm";
import { PrefixForm } from "./topology-editor/PrefixForm";
import { RfLinkForm } from "./topology-editor/RfLinkForm";
import { SiteForm } from "./topology-editor/SiteForm";
import { useConfirm } from "./useConfirm";

const ENTITY_LABELS: Record<EditableEntityType, { singular: string; plural: string }> = {
  equipment: { singular: "equipment binding", plural: "Equipment catalog" },
  site: { singular: "site", plural: "Sites" },
  device: { singular: "device", plural: "Devices" },
  interface: { singular: "interface", plural: "Interfaces & VLANs" },
  ipPrefix: { singular: "IP network", plural: "IP networks" },
  ipAddress: { singular: "IP address", plural: "IP addresses" },
  rfLink: { singular: "RF link", plural: "RF links" },
};

const ENTITY_TYPES = Object.keys(ENTITY_LABELS) as EditableEntityType[];

interface EntityEditorProps {
  intent: EditorIntent;
  open: boolean;
  projectState: ProjectState;
  activeScenarioId: string;
  revision: number;
  onApply: (
    commands: readonly ProjectCommand[],
    expectedRevision: number,
    reason: string,
  ) => Promise<TopologyApplyResponse>;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function collectionFor(state: ProjectState, entityType: EditableEntityType, scenarioId?: string) {
  switch (entityType) {
    case "equipment":
      return state.equipment;
    case "site":
      return state.sites.filter((record) => !scenarioId || record.scenarioId === scenarioId);
    case "device":
      return state.devices.filter((record) => !scenarioId || record.scenarioId === scenarioId);
    case "interface":
      return state.interfaces.filter(
        (record) =>
          !scenarioId ||
          state.devices.some(
            (device) => device.id === record.deviceId && device.scenarioId === scenarioId,
          ),
      );
    case "ipPrefix":
      return state.ipPrefixes.filter((record) => !scenarioId || record.scenarioId === scenarioId);
    case "ipAddress":
      return state.ipAddresses.filter(
        (record) =>
          !scenarioId ||
          state.interfaces.some(
            (networkInterface) =>
              networkInterface.id === record.interfaceId &&
              state.devices.some(
                (device) =>
                  device.id === networkInterface.deviceId && device.scenarioId === scenarioId,
              ),
          ),
      );
    case "rfLink":
      return state.rfLinks.filter((record) => !scenarioId || record.scenarioId === scenarioId);
  }
}

function entityLabel(entity: EntityTypeMap[EditableEntityType]): string {
  if ("displayName" in entity && entity.displayName) return entity.displayName;
  if ("name" in entity && typeof entity.name === "string" && entity.name) return entity.name;
  if ("address" in entity) return entity.address;
  if ("cidr" in entity) return entity.cidr;
  return entity.id;
}

export function EntityEditor(props: EntityEditorProps) {
  const { intent, open, projectState, activeScenarioId, revision, onApply, onClose, onSaved } =
    props;
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [entityType, setEntityType] = useState(intent.entityType);
  const [mode, setMode] = useState(intent.mode);
  const [entityId, setEntityId] = useState(intent.entityId ?? createEntityId(intent.entityType));
  const [parentId, setParentId] = useState(intent.parentId);
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  // True while a discard-confirm dialog is open, so the editor's own Escape/Tab
  // handler stands down and lets the confirm own the keyboard.
  const confirmingRef = useRef(false);
  const { confirm, confirmDialog } = useConfirm();
  const scenarioId = activeScenarioId;
  const scenarioSites = projectState.sites.filter((site) => site.scenarioId === scenarioId);
  const scenarioDevices = projectState.devices.filter((device) => device.scenarioId === scenarioId);
  const scenarioDeviceIds = new Set(scenarioDevices.map(({ id }) => id));
  const scenarioInterfaces = projectState.interfaces.filter(({ deviceId }) =>
    scenarioDeviceIds.has(deviceId),
  );
  const scenarioPrefixes = projectState.ipPrefixes.filter(
    (prefix) => prefix.scenarioId === scenarioId,
  );
  const existing = mode === "edit" ? entityForType(projectState, entityType, entityId) : undefined;
  const impact = useMemo(
    () => (confirmDelete ? deletionImpact(projectState, entityType, entityId) : undefined),
    [confirmDelete, entityId, entityType, projectState],
  );

  // Any navigation away from a dirty form (Escape, close, record/type switch) routes
  // through here. A clean form proceeds immediately; a dirty one must be explicitly
  // discarded — typed engineering inputs are never dropped silently.
  const runGuarded = useCallback(
    async (proceed: () => void) => {
      if (pendingRef.current) return;
      if (!dirtyRef.current) {
        proceed();
        return;
      }
      const existingRecord =
        mode === "edit" ? entityForType(projectState, entityType, entityId) : undefined;
      const named = existingRecord ? ` "${entityLabel(existingRecord)}"` : "";
      confirmingRef.current = true;
      const discard = await confirm({
        title: `Discard unsaved ${ENTITY_LABELS[entityType].singular}${named}?`,
        body: (
          <p className="decision-dialog__prose">
            Your typed changes have not been committed. Keep editing to return to the form, or
            discard them to continue.
          </p>
        ),
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        tone: "danger",
      });
      confirmingRef.current = false;
      if (discard) {
        setDirty(false);
        proceed();
      }
    },
    [confirm, entityId, entityType, mode, projectState],
  );

  useEffect(() => {
    if (!open) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const handleKeyDown = (event: KeyboardEvent) => {
      // While the discard confirm is open it owns the keyboard (Escape returns to
      // editing there); the editor must not double-handle the same keypress.
      if (confirmingRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        void runGuarded(onClose);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [
        ...(panelRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? []),
      ];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previousFocus.current?.focus();
    };
  }, [onClose, open, runGuarded]);

  useEffect(() => {
    if (!open || confirmDelete || !entityId) return;
    panelRef.current?.querySelector<HTMLElement>("[data-editor-initial-focus]")?.focus();
  }, [confirmDelete, entityId, open]);

  if (!open) return null;

  const startCreate = (nextType: EditableEntityType, nextParentId?: string) => {
    setEntityType(nextType);
    setMode("create");
    setEntityId(createEntityId(nextType));
    setParentId(nextParentId);
    setMessage(undefined);
    setConfirmDelete(false);
    setDirty(false);
  };
  const startEdit = (nextType: EditableEntityType, nextId: string) => {
    setEntityType(nextType);
    setMode("edit");
    setEntityId(nextId);
    setParentId(undefined);
    setMessage(undefined);
    setDirty(false);
    setConfirmDelete(false);
  };
  const commit = async (commands: readonly ProjectCommand[], reason: string) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await onApply(commands, revision, reason);
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      onSaved(result.message);
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The change could not be saved.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const save = <K extends EditableEntityType>(type: K, entity: EntityTypeMap[K]) => {
    const verb = mode === "edit" ? "Update" : "Create";
    return commit(
      [{ type: "put-entity", entityType: type, entity } as ProjectCommand],
      `${verb} ${ENTITY_LABELS[type].singular} ${entityLabel(entity)}`,
    );
  };
  const remove = () => {
    if (!impact) return;
    const dependentCount = impact.commands.length - 1;
    return commit(
      impact.commands,
      `Delete ${ENTITY_LABELS[entityType].singular}${dependentCount ? ` and ${dependentCount} dependent record${dependentCount === 1 ? "" : "s"}` : ""}`,
    );
  };
  const applyTransition = async (transition: LinkTransition) => {
    if (pendingRef.current || confirmingRef.current) return;
    const linkRecord = entityForType(projectState, "rfLink", entityId);
    if (!linkRecord) return;
    const targetPhrase =
      transition.verb === "Retire" ? "Retire link" : `${transition.verb} to ${transition.label}`;
    if (transition.guarded) {
      confirmingRef.current = true;
      const proceed = await confirm({
        title: `${targetPhrase}?`,
        body: (
          <p className="decision-dialog__prose">
            {transition.consequence} It commits as one reversible transaction attributed to
            user:local.
          </p>
        ),
        confirmLabel: targetPhrase,
        cancelLabel: `Keep ${lifecycleStateLabel(linkRecord.state)}`,
        tone: transition.to === "retired" ? "danger" : "default",
      });
      confirmingRef.current = false;
      if (!proceed) return;
    }
    await commit(
      [
        {
          type: "put-entity",
          entityType: "rfLink",
          entity: {
            ...linkRecord,
            state: transition.to,
            provenance: manualProvenance(new Date().toISOString()),
          },
        } as ProjectCommand,
      ],
      linkTransitionReason(transition, linkRecord.name),
    );
  };
  const records = collectionFor(projectState, entityType, scenarioId);

  return (
    <div className="entity-editor-backdrop">
      <div
        className="entity-editor"
        role="dialog"
        aria-busy={pending}
        aria-modal="true"
        aria-labelledby="entity-editor-title"
        ref={panelRef}
      >
        <header className="entity-editor__header">
          <div>
            <span className="eyebrow" title={`Project revision ${revision}`}>
              Network details
            </span>
            <h2 id="entity-editor-title">
              {mode === "edit" ? "Edit" : "Create"} {ENTITY_LABELS[entityType].singular}
            </h2>
            <p>Save your changes when ready. You can undo them from History.</p>
          </div>
          <button
            disabled={pending}
            type="button"
            className="icon-button"
            aria-label="Close topology editor"
            onClick={() => void runGuarded(onClose)}
          >
            <X size={18} />
          </button>
        </header>
        <fieldset
          disabled={pending}
          className="entity-editor__body"
          style={{ margin: 0, padding: 0, border: 0 }}
        >
          <aside className="entity-editor__navigation" aria-label="Topology record types">
            {ENTITY_TYPES.map((type) => (
              <button
                disabled={pending}
                key={type}
                type="button"
                className={type === entityType ? "is-selected" : ""}
                onClick={() => void runGuarded(() => startCreate(type))}
              >
                <span>{ENTITY_LABELS[type].plural}</span>
                <small>{collectionFor(projectState, type, scenarioId).length}</small>
              </button>
            ))}
          </aside>
          <section className="entity-editor__records" aria-label={ENTITY_LABELS[entityType].plural}>
            <div className="entity-editor__records-heading">
              <strong>{ENTITY_LABELS[entityType].plural}</strong>
              <button
                disabled={pending}
                type="button"
                onClick={() => void runGuarded(() => startCreate(entityType))}
              >
                <Plus size={13} /> Add
              </button>
            </div>
            <div className="entity-editor__record-list">
              {records.map((record) => (
                <button
                  disabled={pending}
                  key={record.id}
                  type="button"
                  className={mode === "edit" && record.id === entityId ? "is-selected" : ""}
                  title={record.id}
                  onClick={() => void runGuarded(() => startEdit(entityType, record.id))}
                >
                  <span>{entityLabel(record)}</span>
                </button>
              ))}
              {!records.length ? (
                <EmptyState
                  size="inline"
                  body={<>No {ENTITY_LABELS[entityType].plural.toLowerCase()} yet.</>}
                />
              ) : null}
            </div>
          </section>
          <section
            className="entity-editor__form"
            aria-label={`${mode === "edit" ? "Edit" : "Create"} ${ENTITY_LABELS[entityType].singular}`}
            onInput={() => setDirty(true)}
            onChange={() => setDirty(true)}
          >
            {confirmDelete && impact ? (
              <div className="delete-confirmation">
                <AlertTriangle size={25} />
                <h3>
                  Delete {impact.commands.length} record{impact.commands.length === 1 ? "" : "s"}?
                </h3>
                <p>
                  References are removed in dependency order. Undo restores this exact set in one
                  step.
                </p>
                <ul>
                  {impact.commands.map((command, index) => (
                    <li
                      key={
                        command.type === "delete-entity"
                          ? `${command.entityType}:${command.entityId}`
                          : command.type === "put-entity"
                            ? `${command.entityType}:${command.entity.id}`
                            : command.type
                      }
                    >
                      {impact.labels[index]}
                    </li>
                  ))}
                </ul>
                <div>
                  <button
                    disabled={pending}
                    type="button"
                    className="editor-cancel-button"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Keep records
                  </button>
                  <button
                    disabled={pending}
                    type="button"
                    className="editor-delete-button"
                    onClick={remove}
                  >
                    Delete {impact.commands.length}
                  </button>
                </div>
              </div>
            ) : existing || mode === "create" ? (
              <Fragment key={`${entityType}:${mode}:${entityId}`}>
                {entityType === "equipment" ? (
                  <EquipmentForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["equipment"] | undefined}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("equipment", entity)}
                  />
                ) : null}
                {entityType === "site" ? (
                  <SiteForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["site"] | undefined}
                    scenarioId={scenarioId}
                    otherSites={scenarioSites.filter((site) => site.id !== entityId)}
                    initialCoordinates={intent.initialCoordinates}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("site", entity)}
                  />
                ) : null}
                {entityType === "device" ? (
                  <DeviceForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["device"] | undefined}
                    initialSiteId={parentId}
                    scenarioId={scenarioId}
                    sites={scenarioSites}
                    equipment={projectState.equipment}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("device", entity)}
                  />
                ) : null}
                {entityType === "interface" ? (
                  <InterfaceForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["interface"] | undefined}
                    initialDeviceId={parentId}
                    devices={scenarioDevices}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("interface", entity)}
                  />
                ) : null}
                {entityType === "ipPrefix" ? (
                  <PrefixForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["ipPrefix"] | undefined}
                    scenarioId={scenarioId}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("ipPrefix", entity)}
                  />
                ) : null}
                {entityType === "ipAddress" ? (
                  <AddressForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["ipAddress"] | undefined}
                    initialInterfaceId={parentId}
                    interfaces={scenarioInterfaces}
                    prefixes={scenarioPrefixes}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("ipAddress", entity)}
                  />
                ) : null}
                {entityType === "rfLink" ? (
                  <RfLinkForm
                    entityId={entityId}
                    existing={existing as EntityTypeMap["rfLink"] | undefined}
                    initialSiteId={parentId}
                    scenarioId={scenarioId}
                    sites={scenarioSites}
                    devices={scenarioDevices}
                    interfaces={scenarioInterfaces}
                    onRequestDelete={existing ? () => setConfirmDelete(true) : undefined}
                    onSubmit={(entity) => save("rfLink", entity)}
                    onTransition={(transition) => void applyTransition(transition)}
                  />
                ) : null}
              </Fragment>
            ) : (
              <EmptyState
                size="panel"
                className="editor-missing-record"
                icon={<Network size={24} />}
                title="Record no longer exists"
                body="It may have been removed by another edit. Choose another record or create a new one."
              />
            )}
            {message ? (
              <p className="entity-editor__error" role="alert">
                {message}
              </p>
            ) : null}
          </section>
        </fieldset>
      </div>
      {confirmDialog}
    </div>
  );
}
