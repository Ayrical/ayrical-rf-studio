import { loadEngine } from "./engine";

const engine = loadEngine();
self.onmessage = async (event: MessageEvent<{ id: number; input: unknown }>) => {
  const { id, input } = event.data;
  try {
    const calculate = await engine;
    self.postMessage({ id, ...calculate(input) });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: {
        code: "nativeEngineFailure",
        message: error instanceof Error ? error.message : String(error),
      },
    });
  }
};
