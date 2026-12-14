import { describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("better-auth/client", () => ({ createAuthClient: () => client }));

import { signOut } from "./auth";

describe("account switching", () => {
  it("does not report logout success while Better Auth refuses to clear the session", async () => {
    client.signOut.mockResolvedValue({ error: { status: 500, message: "internal detail" } });
    await expect(signOut()).rejects.toThrow("Sign-out could not be completed");
    client.signOut.mockResolvedValue({ data: { success: true }, error: null });
    await expect(signOut()).resolves.toBeUndefined();
  });
});
