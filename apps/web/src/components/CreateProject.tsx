import type { MeResponse } from "@ayrical-rf/cloud-api";
import {
  createEmptyProject,
  createProjectLedger,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { FileJson, X } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { createCloudProject } from "../api/client";
import { canEditProjects } from "../domain/agentConnection";

const MAX_PROJECT_FILE_BYTES = 25 * 1024 * 1024;

export function CreateProject({
  me,
  onCreated,
  onCancel,
}: {
  me: MeResponse;
  onCreated: () => void;
  onCancel?: () => void;
}) {
  const organizations = me.organizations.filter(canEditProjects);
  const [orgId, setOrgId] = useState(organizations[0]?.id ?? "");
  const [name, setName] = useState("");
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const busyRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const candidate = useRef<
    { name: string; file: File | undefined; ledger: ProjectLedger } | undefined
  >(undefined);
  const navigate = useNavigate();
  const ids = useId();
  if (!organizations.length)
    return (
      <p className="notice">
        The editor role in an organization is required to create or import projects.
      </p>
    );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !orgId || (!file && !name.trim())) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (
        !candidate.current ||
        candidate.current.name !== name ||
        candidate.current.file !== file
      ) {
        if (file && file.size > MAX_PROJECT_FILE_BYTES)
          throw new Error(
            "Portable project files must be 25 MiB or smaller. Use the CLI for larger projects.",
          );
        const ledger = file
          ? importProjectJson(await file.text())
          : createProjectLedger(
              createEmptyProject({
                projectId: crypto.randomUUID(),
                name: name.trim(),
                actorId: me.user.id,
                createdAt: new Date().toISOString(),
              }),
            );
        candidate.current = { name, file, ledger };
      }
      const created = await createCloudProject(orgId, candidate.current.ledger, me.user.id);
      onCreated();
      navigate(`/app/projects/${encodeURIComponent(created.id)}`);
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : "Project creation could not be confirmed"}. Check the project list before retrying. Your selected file and form are retained.`,
      );
      onCreated();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="create-project">
      <fieldset disabled={busy}>
        <legend className="sr-only">Create or import a project</legend>
        <label className="field">
          Organization
          <select
            className="field__control"
            value={orgId}
            onChange={(event) => setOrgId(event.target.value)}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Project name
          <input
            className="field__control"
            required={!file}
            value={name}
            disabled={Boolean(file)}
            placeholder={file ? "Taken from the imported file" : "e.g. North ridge backhaul"}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="field">
          <span id={`${ids}-import`}>Or import a portable project</span>
          <div className="file-pick">
            <label className="file-pick__button">
              <FileJson size={16} aria-hidden="true" />
              <span className="truncate">{file ? file.name : "Choose an .rfstudio.json file"}</span>
              <input
                ref={fileInput}
                className="sr-only"
                type="file"
                accept=".json,.rfstudio"
                aria-describedby={`${ids}-import`}
                onChange={(event) => setFile(event.target.files?.[0])}
              />
            </label>
            {file ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Remove selected file"
                onClick={() => {
                  setFile(undefined);
                  if (fileInput.current) fileInput.current.value = "";
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
        <p className="create-project__hint">
          Survey files (CSV, KML/KMZ, GeoJSON and LINKPlanner) are imported inside an open project.
        </p>
      </fieldset>
      {error ? (
        <p role="alert" className="notice notice--error">
          {error}
        </p>
      ) : null}
      <div className="create-project__actions">
        {onCancel ? (
          <button type="button" className="btn btn--secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button className="btn btn--primary" type="submit" disabled={busy} aria-busy={busy}>
          {busy ? "Creating project…" : file ? "Import project" : "Create project"}
        </button>
      </div>
    </form>
  );
}
