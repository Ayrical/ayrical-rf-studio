import type { ItmPointToPointInput, ItmPointToPointResult } from "@ayrical-rf/rf-core";
import type { ItmReply } from "./protocol";

export type { ItmPointToPointInput, ItmPointToPointResult } from "@ayrical-rf/rf-core";

/** One dedicated worker per client; call dispose when the owning UI is unmounted. */
export function createItmWorkerClient() {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const pending = new Map<
    number,
    {
      resolve: (result: ItmPointToPointResult) => void;
      reject: (error: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let nextId = 0;
  let stopped = false;
  const dispose = (error: unknown = new Error("ITM worker disposed")) => {
    stopped = true;
    worker.terminate();
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  };
  worker.onmessage = (event: MessageEvent<ItmReply & { id: number }>) => {
    const request = pending.get(event.data.id);
    if (!request) return;
    pending.delete(event.data.id);
    clearTimeout(request.timer);
    if (event.data.ok) request.resolve(event.data.result);
    else request.reject(event.data.error);
  };
  worker.onerror = (event) => dispose(new Error(event.message || "ITM worker failed"));
  worker.onmessageerror = () => dispose(new Error("ITM worker response could not be decoded"));
  return {
    calculate(input: ItmPointToPointInput): Promise<ItmPointToPointResult> {
      if (stopped) return Promise.reject(new Error("ITM worker is unavailable"));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(
          () => dispose(new Error("ITM worker exceeded 30 seconds")),
          30_000,
        );
        pending.set(id, { resolve, reject, timer });
        try {
          worker.postMessage({ id, input });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    },
    dispose: () => dispose(),
  };
}
