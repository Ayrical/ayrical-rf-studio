import { describe, expect, it } from "vitest";
import { signInDestination } from "./browserAuth";

describe("post-login navigation", () => {
  it.each([
    "https://evil.example/app",
    "//evil.example/app",
    "/\\evil.example/app",
    "javascript:alert(1)",
    "/api/auth/sign-out",
    "/app/../../sign-in",
    "/%2f%2fevil.example",
    null,
  ])("refuses an untrusted destination %s", (value) => {
    expect(signInDestination(value)).toBe("/app");
  });
  it.each([
    "/app/projects/abc?scenario=one",
    "/device?user_code=ABCD-EFGH",
    "/accept-invitation?invitationId=verified-server-id",
  ])("preserves allowed local flow context %s", (path) => {
    expect(signInDestination(path)).toBe(path);
  });
});
