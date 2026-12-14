import {
  parseTerrainProfilePackage,
  serializeTerrainProfilePackage,
  terrainProfilePackageBytes,
} from "./package.js";
import type {
  TerrainCacheEntry,
  TerrainCacheStorage,
  TerrainCacheSummary,
  TerrainProfilePackage,
} from "./types.js";

const INDEX_KEY = "rfstudio.terrain-cache.v1:index";
const ENTRY_PREFIX = "rfstudio.terrain-cache.v1:profile:";

function parseIndex(storage: TerrainCacheStorage): TerrainCacheEntry[] {
  const raw = storage.getItem(INDEX_KEY);
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new TypeError("Terrain cache index is corrupt");
  }
  if (!Array.isArray(value) || value.length > 10_000)
    throw new RangeError("Terrain cache index is outside its safety bounds");
  return value.map((rawEntry, index) => {
    if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry))
      throw new TypeError(`Terrain cache index entry ${index} is invalid`);
    const entry = rawEntry as TerrainCacheEntry;
    if (
      !entry.key ||
      !entry.profileId ||
      !entry.linkId ||
      !Number.isSafeInteger(entry.sizeBytes) ||
      entry.sizeBytes < 0 ||
      typeof entry.storedAt !== "string" ||
      new Date(entry.storedAt).toISOString() !== entry.storedAt
    )
      throw new TypeError(`Terrain cache index entry ${index} is invalid`);
    return entry;
  });
}

export class TerrainProfileCache {
  readonly #storage: TerrainCacheStorage;
  readonly #quotaBytes: number;

  constructor(storage: TerrainCacheStorage, quotaBytes = 4 * 1024 * 1024) {
    if (
      !Number.isSafeInteger(quotaBytes) ||
      quotaBytes < 64 * 1024 ||
      quotaBytes > 100 * 1024 * 1024
    )
      throw new RangeError("Terrain cache quota must be between 64 KiB and 100 MiB");
    this.#storage = storage;
    this.#quotaBytes = quotaBytes;
  }

  summary(): TerrainCacheSummary {
    const entries = parseIndex(this.#storage);
    return {
      quotaBytes: this.#quotaBytes,
      usedBytes: entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
      entries,
    };
  }

  get(key: string): TerrainProfilePackage | undefined {
    const raw = this.#storage.getItem(`${ENTRY_PREFIX}${key}`);
    return raw ? parseTerrainProfilePackage(raw) : undefined;
  }

  put(key: string, value: TerrainProfilePackage, storedAt = new Date().toISOString()): void {
    if (!key.trim() || key.length > 512)
      throw new TypeError("Terrain cache key must be a bounded non-empty string");
    const serialized = serializeTerrainProfilePackage(value);
    const sizeBytes = terrainProfilePackageBytes(value);
    const entries = parseIndex(this.#storage).filter((entry) => entry.key !== key);
    const usedBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    if (usedBytes + sizeBytes > this.#quotaBytes)
      throw new RangeError(
        `Terrain cache quota exceeded by ${usedBytes + sizeBytes - this.#quotaBytes} bytes`,
      );
    if (new Date(storedAt).toISOString() !== storedAt)
      throw new TypeError("Terrain cache storedAt must be exact UTC ISO-8601");
    const entryKey = `${ENTRY_PREFIX}${key}`;
    const previous = this.#storage.getItem(entryKey);
    this.#storage.setItem(entryKey, serialized);
    try {
      this.#storage.setItem(
        INDEX_KEY,
        JSON.stringify([
          ...entries,
          { key, profileId: value.profile.id, linkId: value.profile.linkId, storedAt, sizeBytes },
        ]),
      );
    } catch (error) {
      if (previous === null) this.#storage.removeItem(entryKey);
      else this.#storage.setItem(entryKey, previous);
      throw error;
    }
  }

  remove(key: string): void {
    this.#storage.removeItem(`${ENTRY_PREFIX}${key}`);
    this.#storage.setItem(
      INDEX_KEY,
      JSON.stringify(parseIndex(this.#storage).filter((entry) => entry.key !== key)),
    );
  }
}

export function terrainProfileCacheKey(
  linkId: string,
  start: { longitude: number; latitude: number },
  end: { longitude: number; latitude: number },
  spacingMeters: number,
): string {
  return `${encodeURIComponent(linkId)}:${start.longitude.toFixed(7)},${start.latitude.toFixed(7)}:${end.longitude.toFixed(7)},${end.latitude.toFixed(7)}:${spacingMeters.toFixed(3)}`;
}
