import type { ProjectCommand, Site } from "@ayrical-rf/project-core";
import { useRef, useState } from "react";
import { createEntityId, type TopologyApplyResponse } from "../domain/topologyEditor";
import { ModalDialog } from "./ModalDialog";
import { SiteForm } from "./topology-editor/SiteForm";

interface NewSiteSheetProps {
  open: boolean;
  /** Where the engineer clicked. Seeds the coordinates field. */
  coordinates: { latitude: number; longitude: number };
  scenarioId: string;
  /** Sites already in this scenario — coordinate plausibility reads them. */
  sites: readonly Site[];
  revision: number;
  onApply: (
    commands: readonly ProjectCommand[],
    expectedRevision: number,
    reason: string,
  ) => Promise<TopologyApplyResponse>;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** Hand this pending site to the full seven-entity editor instead. */
  onOpenFullEditor: () => void;
}

/**
 * The focused creation path for a site placed on the map (design review A6).
 *
 * Clicking the map used to open the whole topology database — a seven-entity
 * sidebar, a record list, and a button that said "Create record" — to capture one
 * tower. This sheet is exactly the site form: the same fields, the same
 * validation, the same provenance, with a named commit button and a link out to
 * the full editor for anyone who wanted the database after all. Editing an
 * existing site and the explorer's "Add network object" still open the full
 * editor, which is where multi-entity work belongs.
 */
export function NewSiteSheet({
  open,
  coordinates,
  scenarioId,
  sites,
  revision,
  onApply,
  onClose,
  onSaved,
  onOpenFullEditor,
}: NewSiteSheetProps) {
  const [entityId] = useState(() => createEntityId("site"));
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  const submit = async (entity: Site) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await onApply(
        [{ type: "put-entity", entityType: "site", entity } as ProjectCommand],
        revision,
        `Create site ${entity.name}`,
      );
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      onSaved(result.message);
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The site could not be saved.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title="New site"
      description="Committed as one reversible transaction attributed to user:local."
      className="new-site-sheet"
      onDismiss={onClose}
      dismissible={!pending}
    >
      <fieldset
        disabled={pending}
        style={{ margin: 0, padding: 0, border: 0 }}
        aria-label="Site details"
      >
        <SiteForm
          key={entityId}
          entityId={entityId}
          scenarioId={scenarioId}
          otherSites={sites}
          initialCoordinates={coordinates}
          secondaryAction={
            <button
              disabled={pending}
              type="button"
              className="btn btn--ghost"
              onClick={onOpenFullEditor}
            >
              Open full topology editor…
            </button>
          }
          onSubmit={submit}
        />
      </fieldset>
      {message ? (
        <p className="entity-editor__error" role="alert">
          {message}
        </p>
      ) : null}
    </ModalDialog>
  );
}
