import { MAX_IMPORT_SOURCE_BYTES, type NormalizedIpRecord } from "@ayrical-rf/import-core";
import { describe, expect, it } from "vitest";
import { importSource, networkCidr } from "../src/import-support.js";
import { McpServiceError } from "../src/service-errors.js";

function record(address: string, addressFamily: 4 | 6, prefixLength?: number): NormalizedIpRecord {
  return {
    kind: "ip",
    externalKey: "ip:test",
    externalKeyOrigin: "source",
    address,
    addressFamily,
    ...(prefixLength === undefined ? {} : { prefixLength }),
    sourceRecordIndex: 0,
  };
}

function capturedImportSourceError(source: Parameters<typeof importSource>[0]): McpServiceError {
  try {
    importSource(source);
  } catch (error) {
    expect(error).toBeInstanceOf(McpServiceError);
    return error as McpServiceError;
  }
  throw new Error("Expected import source validation to fail");
}

const sourceTooLargeMessage = (decodedByteLength: number) =>
  `SOURCE_TOO_LARGE: Import source decoded size is ${decodedByteLength} bytes; the 10 MiB decoded limit is ${MAX_IMPORT_SOURCE_BYTES} bytes.`;

describe("import source size validation", () => {
  it("rejects a decoded-cap-plus-one base64 payload with the typed validation error", () => {
    const content = Buffer.alloc(MAX_IMPORT_SOURCE_BYTES + 1).toString("base64");

    expect(capturedImportSourceError({ encoding: "base64", content })).toMatchObject({
      code: "validation_failed",
      message: sourceTooLargeMessage(MAX_IMPORT_SOURCE_BYTES + 1),
    });
  });

  it("rejects a decoded-cap-plus-one UTF-8 payload with the same typed validation error", () => {
    const content = "a".repeat(MAX_IMPORT_SOURCE_BYTES + 1);

    expect(capturedImportSourceError({ encoding: "utf8", content })).toMatchObject({
      code: "validation_failed",
      message: sourceTooLargeMessage(MAX_IMPORT_SOURCE_BYTES + 1),
    });
  });

  it("allows a canonical base64 payload at exactly the decoded cap through the size gate", () => {
    const content = Buffer.alloc(MAX_IMPORT_SOURCE_BYTES).toString("base64");

    expect(importSource({ encoding: "base64", content }).bytes).toHaveLength(
      MAX_IMPORT_SOURCE_BYTES,
    );
  });

  it("rejects a huge non-canonical base64 payload cleanly before canonicality validation", () => {
    const maximumEncodedLength = Math.ceil(MAX_IMPORT_SOURCE_BYTES / 3) * 4;
    const content = `${"A".repeat(maximumEncodedLength - 2)}B=`;

    expect(capturedImportSourceError({ encoding: "base64", content })).toMatchObject({
      code: "validation_failed",
      message: sourceTooLargeMessage(MAX_IMPORT_SOURCE_BYTES + 1),
    });
  });
});

describe("import relationship helpers", () => {
  it("derives exact IPv4 and IPv6 network prefixes without host bits", () => {
    expect(networkCidr(record("10.1.2.3", 4, 24))).toBe("10.1.2.0/24");
    expect(networkCidr(record("2001:db8:1::abcd", 6, 64))).toBe("2001:db8:1:0:0:0:0:0/64");
    expect(networkCidr(record("192.0.2.1", 4))).toBeUndefined();
  });
});
