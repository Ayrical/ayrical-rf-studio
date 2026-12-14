import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersReducedMotion, resolveMotionDuration } from "./motion";

describe("resolveMotionDuration", () => {
  it("returns zero when reduced motion is requested, so motion becomes instant", () => {
    // WHY: this is the reduced-motion guard — any duration handed to the DOM must
    // collapse to 0 for users who asked for no motion, matching the CSS path.
    expect(resolveMotionDuration(180, true)).toBe(0);
    expect(resolveMotionDuration(120, true)).toBe(0);
  });

  it("passes the duration through when motion is allowed", () => {
    expect(resolveMotionDuration(180, false)).toBe(180);
  });

  it("never returns a negative or non-finite duration", () => {
    expect(resolveMotionDuration(-40, false)).toBe(0);
    expect(resolveMotionDuration(Number.NaN, false)).toBe(0);
  });
});

describe("prefersReducedMotion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the reduce media query when matchMedia is available", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
    }));
    expect(prefersReducedMotion()).toBe(true);
  });

  it("defaults to false where matchMedia is unavailable (SSR / tests)", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});
