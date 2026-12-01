import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 15_000,
    projects: [
      {
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          testTimeout: 20_000,
          // Apply migrations to the _test database once before any integration test.
          globalSetup: ["tests/setup/migrate-test-database.ts"],
          // Integration tests share one database; run files one at a time.
          fileParallelism: false,
        },
      },
    ],
  },
});
