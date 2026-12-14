import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The heaviest conformance and steering tests take ~4-5s on an idle machine;
    // under a full-monorepo parallel `pnpm check`/CI test job they exceed vitest's
    // 5s default and fail as spurious timeouts — the same #80 flake class
    // apps/web/vitest.config.ts already budgets for. This is an execution
    // budget, not an assertion: individual waits inside tests keep their own
    // tight timeouts.
    testTimeout: 30_000,
  },
});
