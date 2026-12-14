import type { TerrainProfilePackage } from "@ayrical-rf/terrain-core";

interface StoredPackage {
  readonly value: TerrainProfilePackage;
  readonly bytes: number;
}

/**
 * In-process, content-addressed store of terrain packages an agent has already uploaded this
 * session, keyed by the package's own verified `integrity.payloadSha256`.
 *
 * This is a handle for package bytes already supplied to an analysis tool, not a fetch. Those bytes
 * may have come from acquire_terrain_profile, CLI terrain acquire, or desktop; the key is the digest
 * of a package whose checksum was verified against its payload at insertion. A repeat call may
 * therefore send the digest instead of re-shipping and re-verifying multiple megabytes over stdio.
 * The store is bounded so an adversarial or long session cannot grow process memory without limit;
 * eviction only forgets a handle, which downgrades a later reference to a re-send, never to a wrong
 * or stale package.
 */
export class TerrainPackageHandleStore {
  readonly #entries = new Map<string, StoredPackage>();
  readonly #maxBytes: number;
  readonly #maxEntries: number;
  #totalBytes = 0;

  constructor(maxBytes = 32 * 1024 * 1024, maxEntries = 16) {
    this.#maxBytes = maxBytes;
    this.#maxEntries = maxEntries;
  }

  /** Returns the verified package for a digest handle, refreshing its recency, or undefined. */
  get(handle: string): TerrainProfilePackage | undefined {
    const entry = this.#entries.get(handle);
    if (entry === undefined) return undefined;
    // Move to the most-recently-used position so eviction forgets cold handles first.
    this.#entries.delete(handle);
    this.#entries.set(handle, entry);
    return entry.value;
  }

  /** Records a package already verified against `handle` (its payload digest). */
  put(handle: string, value: TerrainProfilePackage, bytes: number): void {
    const existing = this.#entries.get(handle);
    if (existing !== undefined) {
      this.#totalBytes -= existing.bytes;
      this.#entries.delete(handle);
    }
    this.#entries.set(handle, { value, bytes });
    this.#totalBytes += bytes;
    while (
      this.#entries.size > this.#maxEntries ||
      (this.#totalBytes > this.#maxBytes && this.#entries.size > 1)
    ) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.#entries.get(oldest);
      this.#entries.delete(oldest);
      if (evicted !== undefined) this.#totalBytes -= evicted.bytes;
    }
  }
}
