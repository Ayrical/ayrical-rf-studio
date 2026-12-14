import { describe, expect, it } from "vitest";
import { parseIpAddress } from "../src/index.js";

describe("parseIpAddress", () => {
  it.each([
    ["0.0.0.0", { address: "0.0.0.0", family: 4 }],
    ["192.168.001.010/24", { address: "192.168.1.10", family: 4, embeddedPrefixLength: 24 }],
    ["2001:0DB8:0000:0000:0000:0000:0000:0001", { address: "2001:db8::1", family: 6 }],
    ["::", { address: "::", family: 6 }],
    ["::ffff:192.0.2.128/96", { address: "::ffff:c000:280", family: 6, embeddedPrefixLength: 96 }],
  ])("normalizes %s", (input, expected) => {
    expect(parseIpAddress(input)).toEqual(expected);
  });

  it.each([
    "",
    "1.2.3",
    "256.1.1.1",
    "1.2.3.4/33",
    "2001:::1",
    "2001:db8:1:2:3:4:5:6:7",
    "2001:db8::1/129",
    "fe80::1%en0",
    "1.2.3.4/24/1",
  ])("rejects %s", (input) => {
    expect(parseIpAddress(input)).toBeNull();
  });
});
