import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { deserializeMessage, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { McpServiceError } from "./service-errors.js";

export const MAX_STDIO_MESSAGE_BYTES = 64 * 1024 * 1024;

export class BoundedStdioServerTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  readonly #stdin: Readable;
  readonly #stdout: Writable;
  readonly #maximumMessageBytes: number;
  #chunks: Buffer[] = [];
  #bufferedBytes = 0;
  #started = false;
  #closed = false;

  constructor(
    maximumMessageBytes = MAX_STDIO_MESSAGE_BYTES,
    stdin: Readable = process.stdin,
    stdout: Writable = process.stdout,
  ) {
    if (!Number.isSafeInteger(maximumMessageBytes) || maximumMessageBytes <= 0) {
      throw new McpServiceError(
        "validation_failed",
        "maximum stdio message bytes must be a positive safe integer",
      );
    }
    this.#maximumMessageBytes = maximumMessageBytes;
    this.#stdin = stdin;
    this.#stdout = stdout;
  }

  async start(): Promise<void> {
    if (this.#started) throw new Error("Bounded stdio transport is already started");
    this.#started = true;
    this.#stdin.on("data", this.#onData);
    this.#stdin.on("error", this.#onInputError);
    this.#stdin.on("end", this.#onEnd);
    this.#stdout.on("error", this.#onOutputError);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#stdin.off("data", this.#onData);
    this.#stdin.off("error", this.#onInputError);
    this.#stdin.off("end", this.#onEnd);
    this.#stdout.off("error", this.#onOutputError);
    if (this.#stdin.listenerCount("data") === 0) this.#stdin.pause();
    this.#clear();
    this.onclose?.();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.#closed) throw new Error("Bounded stdio transport is closed");
    const serialized = serializeMessage(message);
    if (this.#stdout.write(serialized)) return;
    await new Promise<void>((resolveDrain, rejectDrain) => {
      const onDrain = () => {
        this.#stdout.off("error", onError);
        resolveDrain();
      };
      const onError = (error: Error) => {
        this.#stdout.off("drain", onDrain);
        rejectDrain(error);
      };
      this.#stdout.once("drain", onDrain);
      this.#stdout.once("error", onError);
    });
  }

  #onData = (chunk: Buffer | string): void => {
    if (this.#closed) return;
    let remaining = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    while (remaining.length > 0 && !this.#closed) {
      const newline = remaining.indexOf(0x0a);
      if (newline === -1) {
        this.#append(remaining);
        return;
      }
      this.#append(remaining.subarray(0, newline));
      if (this.#closed) return;
      const line =
        this.#chunks.length === 1
          ? (this.#chunks[0] ?? Buffer.alloc(0))
          : Buffer.concat(this.#chunks, this.#bufferedBytes);
      this.#clear();
      try {
        this.onmessage?.(deserializeMessage(line.toString("utf8")));
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
      remaining = remaining.subarray(newline + 1);
    }
  };

  #onInputError = (error: Error): void => {
    this.onerror?.(error);
    void this.close();
  };

  #onOutputError = (error: Error): void => {
    this.onerror?.(error);
    void this.close();
  };

  #onEnd = (): void => {
    if (this.#bufferedBytes > 0) {
      this.onerror?.(new Error("MCP stdio ended with a truncated JSON-RPC message"));
    }
    void this.close();
  };

  #append(chunk: Buffer): void {
    if (this.#bufferedBytes + chunk.length > this.#maximumMessageBytes) {
      this.onerror?.(
        new Error(`MCP stdio message exceeds the ${this.#maximumMessageBytes} byte limit`),
      );
      void this.close();
      return;
    }
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#bufferedBytes += chunk.length;
  }

  #clear(): void {
    this.#chunks = [];
    this.#bufferedBytes = 0;
  }
}
