import type { Logger } from "pino";

export interface EmailMessage { to: string; subject: string; text: string }

/** Sends one email or throws. Never logs message bodies (they carry one-time codes) except the dev console sender. */
export interface EmailSender {
  readonly delivers: boolean;
  send(message: EmailMessage): Promise<void>;
}

/** Resend (https://resend.com) over its REST API; no SDK. The key is sent only as a header and never logged. */
export function createResendSender(options: { apiKey: string; from: string; timeoutMs?: number }): EmailSender {
  return {
    delivers: true,
    async send({ to, subject, text }) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: options.from, to: [to], subject, text }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
      if (!response.ok) throw new Error(`Email provider refused the message with status ${response.status}`);
    },
  };
}

/**
 * DEVELOPMENT ONLY (refused in production by env validation): writes the message to the server log instead of
 * sending it. It does not deliver anything and says so in the log line.
 */
export function createConsoleSender(logger: Logger): EmailSender {
  return {
    delivers: false,
    async send({ to, subject, text }) {
      logger.warn({ to, subject, text }, "EMAIL_PROVIDER=console: email NOT delivered, shown here for local development");
    },
  };
}
