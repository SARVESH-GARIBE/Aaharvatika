import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Agent, request as httpRequest } from "node:http";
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

  it("finishes cleanup, including database work, despite repeated SIGINT/SIGTERM", async () => {
    const port = await freePort();
    const server = startServer({ DATABASE_URL: testDatabaseUrl, PORT: String(port) });
    await waitFor(() => server.output().includes("Database connection OK"));
    const count = (text: string) => server.output().split(text).length - 1;

    // A request that stays in flight until we send the rest of its body. Answering it
    // needs the database, so the connection must not be released before then.
    const body = JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" });
    // Keep-alive, like a browser or proxy: the server must close the connection itself.
    const agent = new Agent({ keepAlive: true });
    const req = httpRequest({
      agent,
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/v1/auth/login",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        expect: "100-continue",
      },
    });
    const status = new Promise<number | undefined>((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (res) => {
        res.resume();
        resolve(res.statusCode);
      });
    });
    status.catch(() => undefined); // awaited below; avoid an unhandled rejection if an earlier step fails
    const accepted = new Promise<void>((resolve) => req.once("continue", resolve));
    req.flushHeaders();
    await accepted;
    req.write(body.slice(0, 10));

    server.child.kill("SIGTERM");
    await waitFor(() => count("Shutting down") === 1);
    for (const [index, signal] of (["SIGTERM", "SIGINT", "SIGINT"] as const).entries()) {
      server.child.kill(signal);
      await waitFor(() => count("Shutdown already in progress") === index + 1);
    }
    expect(server.child.exitCode).toBeNull();
    expect(count("Shutdown complete")).toBe(0);
    await expect(fetch(`http://127.0.0.1:${port}/api/v1/health/live`)).rejects.toThrow(); // no new connections

    const finishedAt = Date.now();
    req.end(body.slice(10));
    expect(await status).toBe(401);
    expect(await server.exited).toBe(0);
    expect(Date.now() - finishedAt).toBeLessThan(3_000); // not waiting out the keep-alive timeout
    agent.destroy();
    expect(count("Shutting down")).toBe(1);
    expect(count("Shutdown complete")).toBe(1);
  });

  it("cuts off a request that outlives the 8-second deadline, logs it and exits 1", async () => {
    const port = await freePort();
    const server = startServer({ DATABASE_URL: testDatabaseUrl, PORT: String(port) });
    await waitFor(() => server.output().includes("Database connection OK"));

    // Headers only: the promised body never arrives, so the request cannot finish.
    const req = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/v1/auth/login",
      headers: { "content-type": "application/json", "content-length": 50, expect: "100-continue" },
    });
    const failed = new Promise<Error>((resolve) => req.once("error", resolve));
    const accepted = new Promise<void>((resolve) => req.once("continue", resolve));
    req.flushHeaders();
    await accepted;

    const startedAt = Date.now();
    server.child.kill("SIGTERM");
    expect(await server.exited).toBe(1);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(7_900);
    expect(elapsed).toBeLessThan(9_500); // before the 10 s forced exit
    await failed;
    expect(server.output()).toContain("Forcibly terminating requests");
    expect(server.output()).toContain('"path":"/api/v1/auth/login"');
    expect(server.output()).toContain("Shutdown complete"); // the database was still disconnected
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
