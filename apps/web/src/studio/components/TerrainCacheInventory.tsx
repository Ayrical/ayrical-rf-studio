import type { ProjectCogSource } from "@ayrical-rf/terrain-core";

export function TerrainCacheInventory({
  sources,
  onRemove,
}: {
  sources: readonly ProjectCogSource[];
  onRemove: (sha256: string) => void;
}) {
  return (
    <section aria-label="Project terrain sources">
      <h3>Project COG sources</h3>
      {sources.length === 0 ? (
        <p>No COG sources selected.</p>
      ) : (
        <ul>
          {sources.map((source) => (
            <li key={source.sha256}>
              <strong>{source.name}</strong> — {(source.byteSize / 1024 / 1024).toFixed(1)} MiB;
              EPSG:{source.vertical.crs}; {source.surface}; datum from {source.vertical.basis}
              <details>
                <summary>Source identity</summary>
                <code>{source.sha256}</code>
                <p>{source.release ?? "No dataset release declared"}</p>
              </details>
              <button type="button" onClick={() => onRemove(source.sha256)}>
                Remove from selection
              </button>
            </li>
          ))}
        </ul>
      )}
      <p>
        Selection changes do not delete stored source bytes or evidence referenced by project
        history. Browser memory is only a cache.
      </p>
    </section>
  );
}
