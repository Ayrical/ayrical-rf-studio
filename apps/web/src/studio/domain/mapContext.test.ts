import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAP_CONTEXT,
  loadMapContext,
  saveMapContext,
  validateMapContext,
} from "./mapContext";

function memoryStorage(): { adapter: Storage; values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    adapter: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key) => values.get(key) ?? null,
      key: (index) => [...values.keys()][index] ?? null,
      removeItem: (key) => values.delete(key),
      setItem: (key, value) => values.set(key, value),
    },
  };
}

describe("machine-local map context preference", () => {
  it("starts fresh installations on satellite imagery", () => {
    const { adapter } = memoryStorage();
    expect(loadMapContext(adapter)).toMatchObject({ basemap: "satellite", dimension: "2d" });
  });

  it("round-trips a versioned preference without touching project state", () => {
    const { adapter } = memoryStorage();
    saveMapContext(
      {
        schemaVersion: 1,
        basemap: "hybrid",
        dimension: "3d",
        terrainExaggeration: 1.4,
        showCoordinateGrid: true,
      },
      adapter,
    );
    expect(loadMapContext(adapter)).toEqual({
      schemaVersion: 1,
      basemap: "hybrid",
      dimension: "3d",
      terrainExaggeration: 1.4,
      showCoordinateGrid: true,
    });
  });

  it("migrates corrupt and out-of-range local values to bounded defaults", () => {
    expect(validateMapContext({ basemap: "invented", terrainExaggeration: 99 })).toEqual({
      ...DEFAULT_MAP_CONTEXT,
      terrainExaggeration: 2,
    });
    expect(validateMapContext(null)).toEqual(DEFAULT_MAP_CONTEXT);
    expect(validateMapContext({ basemap: "offline", dimension: "3d" })).toMatchObject({
      basemap: "offline",
      dimension: "2d",
    });
  });

  // #184: the coordinate grid/pointer readout is an advanced aid — any input
  // that does not explicitly opt in lands on the same off default.
  it("keeps the coordinate grid off unless a preference explicitly opts in", () => {
    expect(validateMapContext({ basemap: "hybrid" }).showCoordinateGrid).toBe(false);
    expect(validateMapContext({ showCoordinateGrid: "true" }).showCoordinateGrid).toBe(false);
    expect(validateMapContext({ showCoordinateGrid: true }).showCoordinateGrid).toBe(true);
  });

  it("rejects and quarantines unknown future schemas instead of coercing them to v1", () => {
    const { adapter, values } = memoryStorage();
    const future = JSON.stringify({
      schemaVersion: 2,
      basemap: "satellite",
      dimension: "3d",
      terrainExaggeration: 1.8,
      futureEvidenceMode: "surveyed",
    });
    adapter.setItem("rfstudio.map-context.v1", future);

    expect(loadMapContext(adapter)).toEqual(DEFAULT_MAP_CONTEXT);
    expect(values.get("rfstudio.map-context.quarantine")).toBe(future);
    expect(values.has("rfstudio.map-context.v1")).toBe(false);
    expect(validateMapContext(JSON.parse(future))).toEqual(DEFAULT_MAP_CONTEXT);
  });
});
