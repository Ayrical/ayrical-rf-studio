import { FolderOpen, FolderPlus, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatDate } from "../format";
import { ModalDialog } from "../studio/components/ModalDialog";
import {
  createLocalProject,
  localProjectFiles,
  localProjectStore,
  openLocalProjectFile,
} from "./localServices";
import { PROJECT_FILE_ACCEPT } from "./projectFile";
import { WorkingCopyConflictError, type WorkingCopySummary } from "./workingCopyStore";

function fileState(project: WorkingCopySummary): string {
  if (!project.file) return "Not saved to a file";
  if (project.file.head !== project.head) return `Unsaved changes · ${project.file.name}`;
  return project.file.via === "download"
    ? `Downloaded ${project.file.name}`
    : `Saved to ${project.file.name}`;
}

function NewLocalProject({
  onCreated,
  onCancel,
}: {
  readonly onCreated: (project: WorkingCopySummary) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      onCreated(await createLocalProject(name));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The project could not be created.");
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="create-project">
      <fieldset disabled={busy}>
        <legend className="sr-only">Create a project</legend>
        <label className="field">
          Project name
          <input
            className="field__control"
            required
            value={name}
            placeholder="e.g. North ridge backhaul"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <p className="create-project__hint">
          The project is kept in this browser until you save it as an <code>.rfstudio</code> file,
          the same format the <code>rf-studio</code> CLI opens.
        </p>
      </fieldset>
      {error ? (
        <p role="alert" className="notice notice--error">
          {error}
        </p>
      ) : null}
      <div className="create-project__actions">
        <button type="button" className="btn btn--secondary" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn btn--primary" type="submit" disabled={busy} aria-busy={busy}>
          {busy ? "Creating project…" : "Create project"}
        </button>
      </div>
    </form>
  );
}

/** Local mode's home: the projects kept in this browser, plus New and Open file. */
export default function LocalProjects() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<WorkingCopySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    localProjectStore()
      .list()
      .then(setProjects, (cause: unknown) =>
        setError(
          cause instanceof Error
            ? `Projects stored in this browser could not be listed: ${cause.message}`
            : "Projects stored in this browser could not be listed.",
        ),
      );
  }, []);
  useEffect(refresh, [refresh]);

  const open = (project: WorkingCopySummary) =>
    navigate(`/app/local/${encodeURIComponent(project.id)}`);

  async function openFile(
    file:
      | {
          readonly name: string;
          readonly size?: number;
          readonly text: () => Promise<string>;
          readonly handle?: FileSystemFileHandle;
        }
      | undefined,
  ) {
    if (!file) return;
    setOpening(true);
    setError(null);
    try {
      open(await openLocalProjectFile(file));
    } catch (cause) {
      setError(
        `${file.name} could not be opened: ${cause instanceof Error ? cause.message : "unknown error"}`,
      );
    } finally {
      setOpening(false);
    }
  }

  async function chooseFile() {
    const files = localProjectFiles();
    if (!files.canWriteFiles) {
      fileInput.current?.click();
      return;
    }
    try {
      const picked = await files.open();
      if (picked) await openFile({ ...picked, text: async () => picked.text });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The file could not be opened.");
    }
  }

  async function remove(project: WorkingCopySummary) {
    const { file } = project;
    const question = `Remove “${project.name}” from this browser?`;
    const consequence =
      !file || file.head !== project.head
        ? "It has changes that are not saved to a file; they will be lost."
        : file.via === "download"
          ? `Its latest revision was downloaded as ${file.name}, but the browser cannot confirm the download. Check that you have that file first.`
          : `${file.name} is not affected.`;
    if (!window.confirm(`${question} ${consequence}`)) return;
    try {
      await localProjectStore().remove(project.id, project);
      refresh();
    } catch (cause) {
      refresh();
      setError(
        cause instanceof WorkingCopyConflictError
          ? `“${project.name}” changed in another tab, so it was not removed. Check it, then try again.`
          : cause instanceof Error
            ? cause.message
            : "The project could not be removed.",
      );
    }
  }

  const actions = (
    <>
      <button
        type="button"
        className="btn btn--secondary"
        disabled={opening}
        onClick={() => void chooseFile()}
      >
        <FolderOpen size={16} aria-hidden="true" />
        Open file…
      </button>
      <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
        <Plus size={16} aria-hidden="true" />
        New project
      </button>
    </>
  );

  return (
    <main className="page-body projects-page">
      <div className="page-heading">
        <div>
          <h1>Projects</h1>
          <p className="page-heading__sub">
            Kept in this browser. Save them as files to keep them.
          </p>
        </div>
        <div className="page-heading__actions">{actions}</div>
      </div>
      <input
        ref={fileInput}
        className="sr-only"
        type="file"
        accept={PROJECT_FILE_ACCEPT}
        aria-label="Open a project file"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void openFile(file);
        }}
      />

      {error !== null && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
      {projects === null && error === null && <p className="loading">Loading projects…</p>}

      {projects !== null && projects.length === 0 && (
        <div className="empty-panel">
          <FolderPlus size={22} aria-hidden="true" />
          <h2>No projects in this browser yet</h2>
          <p>
            Create a project, or open an <code>.rfstudio</code> file made by Ayrical RF Studio or
            the <code>rf-studio</code> CLI. No account is needed, and project data is not sent
            anywhere.
          </p>
          <div className="empty-panel__actions">{actions}</div>
        </div>
      )}

      {projects !== null && projects.length > 0 && (
        <table className="project-table">
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col" className="num">
                Revision
              </th>
              <th scope="col" className="num">
                Updated
              </th>
              <th scope="col" className="num">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => (
              <tr key={project.id}>
                <td>
                  <Link
                    className="project-table__link"
                    to={`/app/local/${encodeURIComponent(project.id)}`}
                  >
                    {project.name}
                  </Link>
                  <span className="project-table__state">{fileState(project)}</span>
                </td>
                <td className="num mono" data-label="Revision">
                  r{project.revision}
                </td>
                <td className="num" data-label="Updated">
                  {formatDate(project.updatedAt)}
                </td>
                <td className="num">
                  <button
                    type="button"
                    className="icon-button project-table__action"
                    aria-label={`Remove ${project.name} from this browser`}
                    title="Remove from this browser"
                    onClick={() => void remove(project)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="local-storage-note">
        Browsers can clear stored site data, for example when storage runs low or when you clear
        your browsing data. Save each project to an <code>.rfstudio</code> file to keep it; to share
        one, share the file.
      </p>

      <ModalDialog
        open={creating}
        title="New project"
        description="Start an empty project in this browser."
        className="new-project-dialog"
        onDismiss={() => setCreating(false)}
      >
        <NewLocalProject
          onCreated={(project) => {
            setCreating(false);
            open(project);
          }}
          onCancel={() => setCreating(false)}
        />
      </ModalDialog>
    </main>
  );
}
