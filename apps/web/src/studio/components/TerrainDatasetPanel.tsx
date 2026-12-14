import { sha256Hex } from "@ayrical-rf/import-core";
import {
  assertCogSource,
  COPERNICUS_HANDBOOK,
  openCog,
  type ProjectCogSource,
} from "@ayrical-rf/terrain-core";
import { useEffect, useRef, useState } from "react";
import { MAX_COG_BYTES, putTerrainBlob } from "../domain/terrainPersistence";
import { TerrainCacheInventory } from "./TerrainCacheInventory";
import { useFocusTrap } from "./useFocusTrap";
import "./TerrainDatasetPanel.css";

export interface TerrainDatasetPanelProps {
  open: boolean;
  projectId: string;
  userId: string;
  sources: readonly ProjectCogSource[];
  onSourcesChange: (sources: readonly ProjectCogSource[]) => void;
  onClose: () => void;
}
export function TerrainDatasetPanel({
  open,
  projectId,
  userId,
  sources,
  onSourcesChange,
  onClose,
}: TerrainDatasetPanelProps) {
  const [basis, setBasis] = useState<ProjectCogSource["vertical"]["basis"]>("tiff");
  const [crs, setCrs] = useState<5703 | 5773 | 3855>(3855);
  const [surface, setSurface] = useState<ProjectCogSource["surface"]>("unknown");
  const [release, setRelease] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined);
  const { containerRef: dialog } = useFocusTrap<HTMLDivElement>({
    active: open,
    onEscape: () => {
      abort.current?.abort();
      onClose();
    },
  });
  const scopeRef = useRef({ projectId, userId });
  useEffect(() => {
    scopeRef.current = { projectId, userId };
    return () => abort.current?.abort();
  }, [projectId, userId]);
  async function upload(file: File | undefined) {
    if (!file || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setMessage("Validating source metadata…");
    try {
      if (sources.length >= 8) throw new Error("At most eight COG sources can be selected");
      if (file.size < 8 || file.size > MAX_COG_BYTES)
        throw new Error("COG source must be between 8 bytes and 100 MiB");
      if (!release.trim())
        throw new Error("Record a dataset release or explicit user source-set label");
      const bytes = new Uint8Array(await file.arrayBuffer());
      controller.signal.throwIfAborted();
      const source: ProjectCogSource = {
        kind: "project-cog-v1",
        projectId,
        sha256: sha256Hex(bytes),
        byteSize: bytes.length,
        name: file.name,
        surface: basis === "copernicus-handbook" ? "surface" : surface,
        retrievedAt: new Date().toISOString(),
        release: release.trim(),
        vertical: {
          crs: basis === "copernicus-handbook" ? 3855 : crs,
          units: "metre",
          basis,
          ...(basis === "copernicus-handbook"
            ? { sourceUri: COPERNICUS_HANDBOOK, declaredBy: userId }
            : { declaredBy: userId }),
        },
      };
      assertCogSource(source);
      if (sources.some((s) => s.sha256 === source.sha256))
        throw new Error("This exact source is already selected");
      const reader = await openCog(
        source,
        async (offset, length) => {
          controller.signal.throwIfAborted();
          if (length > 8 * 1024 * 1024) throw new Error("COG metadata request exceeds limit");
          return bytes.slice(offset, offset + length);
        },
        { decodedBytes: 0 },
        controller.signal,
      );
      await reader.close();
      setMessage("Uploading source and verifying stored bytes…");
      await putTerrainBlob({ projectId, userId }, bytes, controller.signal);
      controller.signal.throwIfAborted();
      if (scopeRef.current.projectId !== projectId || scopeRef.current.userId !== userId)
        throw new Error("Terrain upload scope changed");
      onSourcesChange([...sources, source]);
      setMessage(
        "Source uploaded and digest-verified. Acquire the selected link profile to capture and commit replayable evidence.",
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(error instanceof Error ? error.message : "COG upload failed");
    } finally {
      if (abort.current === controller) {
        abort.current = undefined;
        setBusy(false);
      }
    }
  }
  if (!open) return null;
  return (
    <div className="terrain-dataset-backdrop">
      <div
        ref={dialog}
        className="terrain-dataset-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="terrain-cog-title"
      >
        <header className="terrain-dataset-panel__header">
          <h2 id="terrain-cog-title">Terrain COG sources</h2>
          <button
            type="button"
            onClick={() => {
              abort.current?.abort();
              onClose();
            }}
          >
            Close
          </button>
        </header>
        <div className="terrain-dataset-panel__body">
          <p>
            Upload geographic WGS84 Cloud Optimized GeoTIFFs. Samples use the original base-image
            cells; no reprojection, smoothing or missing-value filling.
          </p>
          <label>
            Vertical datum evidence
            <select
              value={basis}
              onChange={(e) => setBasis(e.target.value as typeof basis)}
              disabled={busy}
            >
              <option value="tiff">Embedded GeoTIFF CRS and metre units</option>
              <option value="copernicus-handbook">
                I identify this as Copernicus DEM (handbook datum)
              </option>
              <option value="user-declared">I declare the datum and metre units</option>
            </select>
          </label>
          {basis === "copernicus-handbook" ? (
            <p>
              Copernicus is a DSM including buildings and vegetation, with EGM2008 heights in
              metres. This is your source identification, not binary certification.{" "}
              <a href={COPERNICUS_HANDBOOK} target="_blank" rel="noreferrer">
                Official handbook
              </a>
            </p>
          ) : (
            <>
              <label>
                Vertical CRS
                <select
                  value={crs}
                  onChange={(e) => setCrs(Number(e.target.value) as typeof crs)}
                  disabled={busy}
                >
                  <option value={5703}>NAVD88 (EPSG:5703)</option>
                  <option value={5773}>EGM96 (EPSG:5773)</option>
                  <option value={3855}>EGM2008 (EPSG:3855)</option>
                </select>
              </label>
              <label>
                Surface classification
                <select
                  value={surface}
                  onChange={(e) => setSurface(e.target.value as typeof surface)}
                  disabled={busy}
                >
                  <option value="unknown">Unknown</option>
                  <option value="terrain">Terrain / bare-earth claim</option>
                  <option value="surface">Surface / buildings and vegetation</option>
                </select>
              </label>
            </>
          )}
          <label>
            Dataset release / user source-set label
            <input
              value={release}
              maxLength={256}
              onChange={(e) => setRelease(e.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            Choose COG file
            <input
              type="file"
              accept=".tif,.tiff,image/tiff"
              disabled={busy || sources.length >= 8}
              onChange={(e) => {
                void upload(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          {busy && (
            <button type="button" onClick={() => abort.current?.abort()}>
              Cancel upload
            </button>
          )}
          {message && <p role="status">{message}</p>}
          <TerrainCacheInventory
            sources={sources}
            onRemove={(sha) => {
              if (!busy) onSourcesChange(sources.filter((s) => s.sha256 !== sha));
            }}
          />
        </div>
      </div>
    </div>
  );
}
