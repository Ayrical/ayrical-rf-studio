import { COORDINATE_REGIONS } from "@ayrical-rf/import-core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  loadCoordinateRegion,
  saveCoordinateRegion,
  saveDefaultCoordinateRegion,
} from "./regionPreference";

function region(id: string) {
  const match = COORDINATE_REGIONS.find((candidate) => candidate.id === id);
  if (!match) throw new Error(`Missing coordinate region ${id}`);
  return match;
}

describe("coordinate region preference", () => {
  beforeEach(() => localStorage.clear());

  it("uses the onboarding choice as the default for a new project", () => {
    saveDefaultCoordinateRegion(region("europe"));
    expect(loadCoordinateRegion("project:new").id).toBe("europe");
  });

  it("keeps an explicit project choice ahead of the machine default", () => {
    saveDefaultCoordinateRegion(region("europe"));
    saveCoordinateRegion("project:canada", region("canada"));

    expect(loadCoordinateRegion("project:canada").id).toBe("canada");
    expect(loadCoordinateRegion("project:other").id).toBe("europe");
  });
});
