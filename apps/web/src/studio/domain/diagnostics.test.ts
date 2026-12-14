import { describe, expect, it } from "vitest";
import { redactDiagnosticText } from "./diagnostics";

describe("privacy-bounded browser diagnostics", () => {
  it("redacts paths, URLs, email addresses, identifiers, numeric inputs, and tokens", () => {
    const secret = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
    const redacted = redactDiagnosticText(
      `Open /Users/customer/Acme/project.rfstudio for user@example.com at https://example.com?q=secret near 39.7392,-104.9903 id 123e4567-e89b-12d3-a456-426614174000 ${secret}`,
    );
    expect(redacted).not.toContain("Acme");
    expect(redacted).not.toContain("user@example.com");
    expect(redacted).not.toContain("example.com");
    expect(redacted).not.toContain("39.7392");
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("[path]");
    expect(redacted).toContain("[email]");
    expect(redacted).toContain("[url]");
    expect(redacted).toContain("[number]");
    expect(redacted).toContain("[token]");
  });
});
