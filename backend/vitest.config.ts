import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Integration tests share one database; run files one at a time.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
