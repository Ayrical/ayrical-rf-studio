import type { ItmPointToPointInput } from "@ayrical-rf/rf-core";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ calculate: vi.fn(), dispose: vi.fn() }));
vi.mock("@ayrical-rf/itm-wasm", () => ({ createItmWorkerClient: () => mocks }));

import { calculateItmPointToPoint, getItmEngineCapability } from "./itmClient";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("has no native fallback when the browser lacks workers", async () => {
  vi.stubGlobal("Worker", undefined);
  expect(getItmEngineCapability().available).toBe(false);
  await expect(calculateItmPointToPoint({} as ItmPointToPointInput)).rejects.toThrow(
    "dedicated worker",
  );
  expect(mocks.calculate).not.toHaveBeenCalled();
});
it("releases the worker after a successful model result", async () => {
  vi.stubGlobal("Worker", class {});
  mocks.calculate.mockResolvedValueOnce({ status: "modelError", modelReturnCode: 123 });
  expect(await calculateItmPointToPoint({} as ItmPointToPointInput)).toMatchObject({
    status: "modelError",
  });
  expect(mocks.dispose).toHaveBeenCalledOnce();
});
it("preserves structured validation failure and releases the worker", async () => {
  vi.stubGlobal("Worker", class {});
  const failure = { code: "invalidInput", message: "frequency" };
  mocks.calculate.mockRejectedValueOnce(failure);
  await expect(calculateItmPointToPoint({} as ItmPointToPointInput)).rejects.toEqual(failure);
  expect(mocks.dispose).toHaveBeenCalledOnce();
});
