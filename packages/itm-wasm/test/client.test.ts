import type { ItmPointToPointInput } from "@ayrical-rf/rf-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createItmWorkerClient } from "../src/index";

class FakeWorker {
  static current: FakeWorker;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: (event: { message: string }) => void;
  onmessageerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.current = this;
  }
}
const input = {} as ItmPointToPointInput;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("worker ownership and request isolation", () => {
  it("routes simultaneous replies to the correct caller and preserves engine rejections", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const client = createItmWorkerClient();
    const first = client.calculate(input);
    const second = client.calculate(input);
    const rejection = expect(first).rejects.toEqual({
      code: "invalidInput",
      message: "Bad terrain",
    });
    const worker = FakeWorker.current;
    worker.onmessage?.({ data: { id: 2, ok: true, result: { status: "success" } } });
    worker.onmessage?.({
      data: { id: 1, ok: false, error: { code: "invalidInput", message: "Bad terrain" } },
    });
    await rejection;
    await expect(second).resolves.toEqual({ status: "success" });
    client.dispose();
  });
  it("terminates stalled compute and settles every outstanding request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const client = createItmWorkerClient();
    const outcomes = Promise.allSettled([client.calculate(input), client.calculate(input)]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await outcomes).every((result) => result.status === "rejected")).toBe(true);
    expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
    await expect(client.calculate(input)).rejects.toThrow("unavailable");
  });
  it("rejects pending work on worker startup failure or owner disposal", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const client = createItmWorkerClient();
    const promise = client.calculate(input);
    FakeWorker.current.onerror?.({ message: "WASM fetch failed" });
    await expect(promise).rejects.toThrow("WASM fetch failed");
    const next = createItmWorkerClient();
    const pending = next.calculate(input);
    next.dispose();
    await expect(pending).rejects.toThrow("disposed");
  });
});
