import { describe, expect, it } from "vitest";
import { canonicalJsonStringify, fnv1a64Checksum, sha256Hex, sha256Text } from "../src/index.js";

describe("SHA-256", () => {
  it("matches published SHA-256 vectors", () => {
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Text("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Text("a".repeat(1_000_000))).toBe(
      "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
    );
  });

  it("hashes UTF-8 bytes deterministically", () => {
    expect(sha256Text("Ayrical RF Studio 📡")).toMatch(/^[0-9a-f]{64}$/u);
    expect(sha256Text("é")).not.toBe(sha256Text("e"));
  });
});

describe("shared deterministic serialization", () => {
  it("sorts object keys, omits undefined object fields, and normalizes negative zero", () => {
    expect(canonicalJsonStringify({ z: -0, ignored: undefined, a: [true, null] })).toBe(
      '{"a":[true,null],"z":0}',
    );
    expect(fnv1a64Checksum({ z: -0, a: [true, null] })).toBe("fnv1a64:45c3162ca910feb7");
  });

  it("rejects values that cannot be represented canonically", () => {
    expect(() => canonicalJsonStringify([undefined])).toThrow(/undefined inside an array/u);
    expect(() => canonicalJsonStringify(Number.NaN)).toThrow(/non-finite/u);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJsonStringify(cyclic)).toThrow(/cyclic/u);
  });
});
