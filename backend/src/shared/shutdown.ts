import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Logger } from "pino";

/** How often to drop connections that have become idle while draining. */
const IDLE_SWEEP_MS = 100;

export interface ShutdownOptions {
  server: Server;
  /** Releases the database connections. */
  disconnect: () => Promise<void>;
  /**
   * Ends long-lived responses (live notification streams) once no new connections are accepted, so the drain does
   * not wait for them until the deadline. Failures are logged, not fatal.
   */
  endStreams?: () => Promise<void>;
  logger: Logger;
  /** How long in-flight requests may take before their connections are cut. */
  drainTimeoutMs: number;
  /** Longest the whole cleanup may take before the process is forced to exit. */
  timeoutMs: number;
  exit: (code: number) => void;
}

/**
 * Graceful shutdown that runs ONCE however often it is requested:
 *   1. stop accepting new connections; a new request on an open connection gets 503
 *   2. end long-lived streams; let in-flight requests finish, closing each connection as it becomes idle
 *   3. after `drainTimeoutMs` cut what is left — if that terminates a request, exit 1
 *   4. disconnect the database and exit
 *
 * Call it when the server is created, so that it sees every request from the start.
 *
 * Repeats are normal (Ctrl+C under `npm start` delivers the signal twice) and never
 * interrupt the cleanup already running. A later failure still raises the exit code.
 */
export function createShutdown({ server, disconnect, endStreams, logger, drainTimeoutMs, timeoutMs, exit }: ShutdownOptions) {
  let started = false;
  let exitCode = 0;

  const inFlight = new Map<ServerResponse, { method: string | undefined; path: string | undefined }>();
  // Prepended so the URL is read before routing rewrites it. The query string is never kept.
  server.prependListener("request", (req: IncomingMessage, res: ServerResponse) => {
    inFlight.set(res, { method: req.method, path: req.url?.split("?")[0] });
    res.once("close", () => inFlight.delete(res));
  });

  function rejectRequest(req: IncomingMessage, res: ServerResponse): void {
    const requestId = randomUUID();
    logger.info({ requestId, method: req.method }, "Rejected request: shutting down");
    res.writeHead(503, { "Content-Type": "application/json", "X-Request-Id": requestId, Connection: "close" });
    res.end(JSON.stringify({ error: { code: "SERVICE_UNAVAILABLE", message: "The server is shutting down", requestId } }));
  }

  async function closeServer(): Promise<void> {
    // Requests already handed to the app carry on; nothing new reaches it.
    server.removeAllListeners("request");
    server.on("request", rejectRequest);
    for (const res of inFlight.keys()) {
      if (!res.headersSent) res.setHeader("Connection", "close");
    }

    const closed = new Promise<void>((resolve) => server.once("close", () => resolve()));
    server.close();
    server.closeIdleConnections();
    if (endStreams) {
      try {
        await endStreams();
      } catch (err) {
        logger.warn({ err }, "Could not end live streams; they will be cut at the deadline");
      }
    }
    // Responses whose headers had already gone out stay keep-alive: sweep for them.
    const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
    const deadline = setTimeout(() => {
      if (inFlight.size > 0) {
        exitCode = 1;
        logger.error(
          { terminatedRequests: inFlight.size, requests: [...inFlight.values()], drainTimeoutMs },
          "Forcibly terminating requests that did not finish before the shutdown deadline",
        );
      } else {
        logger.warn("Closing connections that never sent a complete request");
      }
      server.closeAllConnections();
    }, drainTimeoutMs);

    await closed;
    clearInterval(sweep);
    clearTimeout(deadline);
  }

  return async function shutdown(reason: string, requestedExitCode: number): Promise<void> {
    exitCode = Math.max(exitCode, requestedExitCode);
    if (started) {
      logger.info({ reason }, "Shutdown already in progress");
      return;
    }
    started = true;
    logger.info({ reason }, "Shutting down");

    const forceExit = setTimeout(() => {
      logger.error("Graceful shutdown timed out; forcing exit");
      exit(1);
    }, timeoutMs);

    try {
      // If the server never started listening there is nothing to close.
      if (server.listening) await closeServer();
      await disconnect();
      logger.info("Shutdown complete");
    } catch (err) {
      logger.error({ err }, "Shutdown failed");
      exitCode = 1;
    }

    clearTimeout(forceExit);
    exit(exitCode);
  };
}
