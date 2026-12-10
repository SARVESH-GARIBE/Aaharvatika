import { EventEmitter } from "node:events";
import { Agent, createServer, request, type RequestListener, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createShutdown } from "../../src/shared/shutdown.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

/** A server whose close, and a database whose disconnect, finish only when told to. */
function setup(options: { listening?: boolean } = {}) {
  const events = new EventEmitter();
  const server = Object.assign(events, {
    listening: options.listening ?? true,
    close: vi.fn(),
    closeIdleConnections: vi.fn(),
    closeAllConnections: vi.fn(),
  });
  let finishDisconnect!: () => void;
  let failDisconnect!: (err: Error) => void;
  const disconnect = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        finishDisconnect = resolve;
        failDisconnect = reject;
      }),
  );
  const exit = vi.fn();
  const { logger, raw } = createCapturingLogger();
  const shutdown = createShutdown({ server: server as unknown as Server, disconnect, logger, drainTimeoutMs: 800, timeoutMs: 1_000, exit });
  return {
    server,
    disconnect,
    exit,
    raw,
    shutdown,
    closeServer: () => events.emit("close"),
    finishDisconnect: () => finishDisconnect(),
    failDisconnect: () => failDisconnect(new Error("connection reset")),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("graceful shutdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the server, then the database, then exits — once, however often it is asked", async () => {
    const t = setup();
    const first = t.shutdown("SIGINT", 0);
    await t.shutdown("SIGINT", 0);
    expect(t.disconnect).not.toHaveBeenCalled(); // requests may still be in flight

    t.closeServer();
    await tick();
    await t.shutdown("SIGTERM", 0);
    expect(t.exit).not.toHaveBeenCalled(); // database cleanup is still running

    t.finishDisconnect();
    await first;
    await t.shutdown("SIGTERM", 0);
    expect(t.server.close).toHaveBeenCalledTimes(1);
    expect(t.disconnect).toHaveBeenCalledTimes(1);
    expect(t.exit.mock.calls).toEqual([[0]]);
  });

  it("keeps a failure exit code raised during a signal shutdown, and a signal never lowers it", async () => {
    for (const codes of [[0, 1], [1, 0]]) {
      const t = setup({ listening: false });
      const first = t.shutdown("first", codes[0]!);
      await t.shutdown("second", codes[1]!);
      await tick();
      t.finishDisconnect();
      await first;
      expect(t.exit.mock.calls).toEqual([[1]]);
    }
  });

  it("disconnects the database even if the server never started listening", async () => {
    const t = setup({ listening: false });
    const done = t.shutdown("uncaughtException", 1);
    await tick();
    t.finishDisconnect();
    await done;
    expect(t.server.close).not.toHaveBeenCalled();
    expect(t.disconnect).toHaveBeenCalledTimes(1);
  });

  it("exits 1 and logs when the database cannot be disconnected", async () => {
    const t = setup({ listening: false });
    const done = t.shutdown("SIGTERM", 0);
    await tick();
    t.failDisconnect();
    await done;
    expect(t.exit.mock.calls).toEqual([[1]]);
    expect(t.raw()).toContain("Shutdown failed");
    expect(t.raw()).not.toContain("Shutdown complete");
  });

  it("forces exit 1 if cleanup hangs, even when signals keep arriving", async () => {
    vi.useFakeTimers();
    const t = setup();
    void t.shutdown("SIGTERM", 0);
    await vi.advanceTimersByTimeAsync(600);
    void t.shutdown("SIGTERM", 0); // must not restart the clock
    await vi.advanceTimersByTimeAsync(400);
    expect(t.server.closeAllConnections).toHaveBeenCalledTimes(1); // the drain deadline came first
    expect(t.exit.mock.calls).toEqual([[1]]);
  });
});

describe("graceful shutdown of real HTTP connections", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.closeAllConnections();
  });

  /** A real server with shutdown attached from the start, as in server.ts. */
  async function start(handler: RequestListener, drainTimeoutMs = 4_000) {
    const server = createServer(handler);
    servers.push(server);
    const { logger, raw, lines } = createCapturingLogger();
    const disconnect = vi.fn(async () => undefined);
    let exited!: (code: number) => void;
    const exitCode = new Promise<number>((resolve) => (exited = resolve));
    const shutdown = createShutdown({ server, disconnect, logger, drainTimeoutMs, timeoutMs: drainTimeoutMs + 2_000, exit: exited });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    /** Signals shutdown; resolves once the process would have exited. */
    async function stop() {
      const startedAt = Date.now();
      void shutdown("SIGTERM", 0);
      const code = await exitCode;
      return { code, disconnected: disconnect.mock.calls.length === 1, ms: Date.now() - startedAt };
    }
    return { port, stop, raw, lines };
  }

  function get(port: number, path: string, agent?: Agent) {
    return new Promise<{ status: number; connection: string | undefined }>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path, ...(agent ? { agent } : {}) }, (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode!, connection: res.headers.connection }));
        res.on("error", reject);
      })
        .on("error", reject)
        .end();
    });
  }

  /** A raw connection that sends `data`, and everything the server sends back. */
  async function rawConnection(port: number, data: string) {
    const socket = connect(port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => (received += chunk.toString()));
    socket.on("error", () => undefined);
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.write(data);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { socket, closed, received: () => received };
  }

  it("drains the in-flight request, refuses new connections and exits 0 without waiting out keep-alive", async () => {
    let release: (() => void) | undefined;
    const t = await start((_req, res) => (release = () => res.end("done")));
    const agent = new Agent({ keepAlive: true });
    const slow = get(t.port, "/slow", agent);
    await vi.waitFor(() => expect(release).toBeDefined());

    const stopped = t.stop();
    await expect(get(t.port, "/new")).rejects.toThrow(/ECONNREFUSED/);
    release!();
    expect(await slow).toEqual({ status: 200, connection: "close" });

    const result = await stopped;
    agent.destroy();
    expect(result).toMatchObject({ code: 0, disconnected: true });
    expect(result.ms).toBeLessThan(2_000);
    expect(t.raw()).not.toContain("Forcibly");
  });

  it("closes a connection whose response headers were already sent once it becomes idle", async () => {
    let release: (() => void) | undefined;
    const t = await start((_req, res) => {
      res.write("part");
      release = () => res.end("done");
    });
    const agent = new Agent({ keepAlive: true });
    const streaming = get(t.port, "/stream", agent);
    await vi.waitFor(() => expect(release).toBeDefined());

    const stopped = t.stop();
    release!();
    expect((await streaming).status).toBe(200);

    const result = await stopped;
    agent.destroy();
    expect(result).toMatchObject({ code: 0, disconnected: true });
    expect(result.ms).toBeLessThan(2_000);
  });

  it("closes idle keep-alive connections immediately", async () => {
    const t = await start((_req, res) => res.end("ok"));
    const agent = new Agent({ keepAlive: true });
    await get(t.port, "/", agent);

    const result = await t.stop();
    agent.destroy();
    expect(result).toMatchObject({ code: 0, disconnected: true });
    expect(result.ms).toBeLessThan(1_000);
  });

  it("answers 503 to a request completed after shutdown began, without running the app", async () => {
    const handler = vi.fn<RequestListener>((_req, res) => void res.end("ok"));
    const t = await start(handler);
    const half = await rawConnection(t.port, "POST /late HTTP/1.1\r\nHost: x\r\n");

    const stopped = t.stop();
    half.socket.write("Content-Length: 0\r\n\r\n");
    await half.closed;

    expect(half.received()).toMatch(/^HTTP\/1\.1 503 /);
    expect(half.received()).toContain("Connection: close");
    expect(half.received()).toContain('"code":"SERVICE_UNAVAILABLE"');
    expect(handler).not.toHaveBeenCalled();
    await expect(stopped).resolves.toMatchObject({ code: 0, disconnected: true });
  });

  it("at the deadline terminates unfinished requests, logs which, and exits 1 after disconnecting", async () => {
    const t = await start(() => undefined, 500); // never answers
    const stuck = [get(t.port, "/stuck?token=secret-value"), get(t.port, "/also-stuck")];
    const outcomes = Promise.allSettled(stuck);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const result = await t.stop();
    expect(result).toMatchObject({ code: 1, disconnected: true });
    expect(result.ms).toBeGreaterThanOrEqual(450);
    expect(result.ms).toBeLessThan(1_500);
    expect((await outcomes).map((o) => o.status)).toEqual(["rejected", "rejected"]);
    expect(t.lines().find((line) => String(line["msg"]).startsWith("Forcibly terminating"))).toMatchObject({
      level: 50,
      terminatedRequests: 2,
      requests: expect.arrayContaining([
        { method: "GET", path: "/stuck" },
        { method: "GET", path: "/also-stuck" },
      ]),
    });
    expect(t.raw()).not.toContain("secret-value");
  });

  it.each([
    ["has sent nothing", ""],
    ["stopped half way through its headers", "GET / HTTP/1.1\r\nHost: x\r\n"],
  ])("cuts a connection that %s at the deadline, but exits 0 because no request was lost", async (_name, data) => {
    const t = await start((_req, res) => res.end("ok"), 500);
    const connection = await rawConnection(t.port, data);

    const result = await t.stop();
    connection.socket.destroy();
    expect(result).toMatchObject({ code: 0, disconnected: true });
    expect(t.raw()).toContain("never sent a complete request");
    expect(t.raw()).not.toContain("Forcibly");
  });
});

describe("ending live streams", () => {
  it("ends them right after the server stops accepting, before waiting for the drain; a failure there is not fatal", async () => {
    const events = new EventEmitter();
    const order: string[] = [];
    const server = Object.assign(events, {
      listening: true,
      close: vi.fn(() => order.push("close")),
      closeIdleConnections: vi.fn(),
      closeAllConnections: vi.fn(),
    });
    const exit = vi.fn();
    const { logger, raw } = createCapturingLogger();
    const endStreams = vi.fn(async () => {
      order.push("endStreams");
      events.emit("close"); // the streams were the last open requests
      throw new Error("listener already gone");
    });
    const disconnect = vi.fn(async () => void order.push("disconnect"));
    await createShutdown({ server: server as unknown as Server, disconnect, endStreams, logger, drainTimeoutMs: 800, timeoutMs: 1_000, exit })("SIGTERM", 0);
    expect(order).toEqual(["close", "endStreams", "disconnect"]);
    expect(exit).toHaveBeenCalledWith(0);
    expect(raw()).toContain("Could not end live streams");
  });
});
