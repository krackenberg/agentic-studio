// The factory's own tests only. The example under examples/ is a separate project with its own suite and gate.
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Packed-consumer tests launch compilers that themselves use multiple cores.
    maxWorkers: Math.min(4, availableParallelism()),
  },
});
