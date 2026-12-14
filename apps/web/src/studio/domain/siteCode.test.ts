import { describe, expect, it } from "vitest";
import { siteCodeFromTags } from "./siteCode";

describe("siteCodeFromTags", () => {
  it("recognizes customer-neutral site-code tags while ignoring ordinary tags", () => {
    expect(siteCodeFromTags(["planned", "DEN-001", "backbone"])).toBe("DEN-001");
    expect(siteCodeFromTags(["planned", "AB12-345678"])).toBe("AB12-345678");
    expect(siteCodeFromTags(["planned", "den-001", "A-1", "TOOLONG99-1"])).toBeUndefined();
  });
});
