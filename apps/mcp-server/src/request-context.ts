import { AsyncLocalStorage } from "node:async_hooks";

interface PlannerRequestContext {
  signal: AbortSignal;
}

const requestContext = new AsyncLocalStorage<PlannerRequestContext>();

export function runWithRequestSignal<T>(signal: AbortSignal, operation: () => T): T {
  return requestContext.run({ signal }, operation);
}

export function currentRequestSignal(): AbortSignal | undefined {
  return requestContext.getStore()?.signal;
}

export function throwIfRequestAborted(signal = currentRequestSignal()): void {
  if (!signal?.aborted) return;
  const error = new Error("MCP request was cancelled");
  error.name = "AbortError";
  throw error;
}

export async function abortableDelay(
  milliseconds: number,
  signal = currentRequestSignal(),
): Promise<void> {
  throwIfRequestAborted(signal);
  if (!signal) {
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, milliseconds));
    return;
  }
  await new Promise<void>((resolveDelay, rejectDelay) => {
    const onAbort = () => {
      clearTimeout(timer);
      rejectDelay(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolveDelay();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error("MCP request was cancelled");
  error.name = "AbortError";
  return error;
}
