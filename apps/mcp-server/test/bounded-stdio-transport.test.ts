import { PassThrough } from "node:stream";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import { BoundedStdioServerTransport } from "../src/bounded-stdio-transport.js";

const request: JSONRPCMessage = {
  jsonrpc: "2.0",
  id: 1,
  method: "ping",
};

describe("bounded stdio transport", () => {
  it("accepts a frame exactly at the configured byte limit", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const serialized = serializeMessage(request);
    const byteLength = Buffer.byteLength(serialized.slice(0, -1), "utf8");
    const transport = new BoundedStdioServerTransport(byteLength, input, output);
    const onmessage = vi.fn();
    transport.onmessage = onmessage;
    await transport.start();

    input.end(serialized);
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));

    expect(onmessage).toHaveBeenCalledWith(request);
  });

  it("closes on an over-limit unterminated frame without retaining more input", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new BoundedStdioServerTransport(8, input, output);
    const onerror = vi.fn();
    const onclose = vi.fn();
    transport.onerror = onerror;
    transport.onclose = onclose;
    await transport.start();

    input.write("123456789");
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));

    expect(onerror).toHaveBeenCalledWith(
      expect.objectContaining({ message: "MCP stdio message exceeds the 8 byte limit" }),
    );
    expect(onclose).toHaveBeenCalledOnce();
  });

  it("reports a truncated frame and closes on EOF", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new BoundedStdioServerTransport(1_024, input, output);
    const onerror = vi.fn();
    const onclose = vi.fn();
    transport.onerror = onerror;
    transport.onclose = onclose;
    await transport.start();

    input.end('{"jsonrpc":"2.0"');
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));

    expect(onerror).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("truncated JSON-RPC message") }),
    );
    expect(onclose).toHaveBeenCalledOnce();
  });

  it("reports stream errors and closes", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new BoundedStdioServerTransport(1_024, input, output);
    const onerror = vi.fn();
    const onclose = vi.fn();
    transport.onerror = onerror;
    transport.onclose = onclose;
    await transport.start();

    output.emit("error", new Error("broken pipe"));
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));

    expect(onerror).toHaveBeenCalledWith(expect.objectContaining({ message: "broken pipe" }));
    expect(onclose).toHaveBeenCalledOnce();
  });
});
