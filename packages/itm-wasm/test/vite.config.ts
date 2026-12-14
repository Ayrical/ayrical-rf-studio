import { defineConfig } from "vite";
import { corpus, nativeCalculate, references } from "./cases";

export default defineConfig({
  root: new URL("./browser/", import.meta.url).pathname,
  base: "/itm-smoke/",
  define: {
    __ITM_CASES__: JSON.stringify([
      ...references.map(({ input, referenceLoss }) => ({
        input,
        expected: nativeCalculate(input),
        referenceLoss,
      })),
      ...corpus().map((input) => ({ input, expected: nativeCalculate(input) })),
    ]),
  },
  build: { outDir: "../../dist/smoke", emptyOutDir: true },
  worker: { format: "es" },
});
