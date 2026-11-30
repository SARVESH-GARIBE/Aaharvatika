import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Starts the real entry point (src/server.ts) in a child process, exactly as
 * `npm run dev` does, to test startup, configuration failures and shutdown.
 */
const BACKEND_DIR = fileURLToPath(new URL("../..", import.meta.url));
const testDatabaseUrl = getTestDatabaseUrl();
const children: ChildProcessWithoutNullStreams[] = [];

interface Started {
  child: ChildProcessWithoutNullStreams;
  output: () => string;
  exited: Promise<number | null>;
}

function startServer(env: Record<string, string>): Started {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: BACKEND_DIR,
    // Minimal environment: only what the test sets (plus PATH), so nothing leaks in.
    env: { PATH: process.env["PATH"] ?? "", LOG_LEVEL: "info", ...env },
  });
  children.push(child);
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, output: () => out, exited };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for condition");
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});

describe("server process", () => {
  it("starts, reports ready, and shuts down cleanly on SIGTERM (exit 0)", async () => {
    const port = await freePort();
    const server = startServer({ DATABASE_URL: testDatabaseUrl, PORT: String(port) });

    await waitFor(() => server.output().includes("Database connection OK"));
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`);
    expect(res.status).toBe(200);

    server.child.kill("SIGTERM");
    expect(await server.exited).toBe(0);
    expect(server.output()).toContain("Shutdown complete");
  });

  it("exits 1 on invalid configuration and never prints the secret value", async () => {
    const server = startServer({ DATABASE_URL: "mysql://root:TopSecret99@db/x", PORT: "99999" });

    expect(await server.exited).toBe(1);
    expect(server.output()).toContain("Invalid environment configuration");
    expect(server.output()).toContain("DATABASE_URL: must be a postgresql:// connection string");
    expect(server.output()).toContain("PORT:");
    expect(server.output()).not.toContain("TopSecret99");
  });

  it("exits 1 when the port is already in use", async () => {
    const blocker = createServer();
    const port = await new Promise<number>((resolve) =>
      blocker.listen(0, () => {
        const address = blocker.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );
    try {
      const server = startServer({ DATABASE_URL: testDatabaseUrl, PORT: String(port) });
      expect(await server.exited).toBe(1);
      expect(server.output()).toContain("Failed to start HTTP server");
    } finally {
      blocker.close();
    }
  });

  it("still starts when the database is down, reporting 503 until it is reachable", async () => {
    const port = await freePort();
    const unreachable = new URL(testDatabaseUrl);
    unreachable.port = "1";
    const server = startServer({ DATABASE_URL: unreachable.toString(), PORT: String(port) });

    await waitFor(() => server.output().includes("Database is unreachable at startup"));
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`);
    expect(res.status).toBe(503);
    expect(server.output()).not.toContain(new URL(testDatabaseUrl).password);

    server.child.kill("SIGTERM");
    expect(await server.exited).toBe(0);
  });
});
