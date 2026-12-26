/**
 * Each mess's own WhatsApp Business connection. The mess id always comes from the signed-in messwala's membership (or,
 * for the webhook, from the phone number id registered here), never from anything a payload claims about a tenant.
 *
 * The WABA and phone number ids the browser reports are only hints: they are accepted only if the token obtained from
 * Meta's one-time code can actually reach that number on that account.
 */
import type { CompleteWhatsAppSignupRequest, WhatsAppConnectionResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { createNotifications } from "../notifications/notify.js";
import type { TokenCipher } from "./connection-cipher.js";
import { createMetaProvider, TEMPLATE_DEFINITIONS, type MetaProviderConfig } from "./meta-provider.js";
import { createMetaSignup, MetaSignupError, type MetaSignupConfig } from "./meta-signup.js";
import type { WhatsAppSenders } from "./senders.js";

export interface ConnectionConfig extends MetaSignupConfig {
  /** With appId: enables the dashboard's Connect button. */
  configId?: string;
  cipher: TokenCipher;
  templateLanguage?: string;
  templates?: MetaProviderConfig["templates"];
}

const live = { disconnectedAt: null } as const;
/** How old the last check with Meta may be before opening the page checks again. */
const RECHECK_MS = 6 * 60 * 60_000;
/** How long before a token expires the messwala is warned. */
const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60_000;
/** Template review results that stop a message type from reaching students outside the 24-hour window. */
const TEMPLATE_PROBLEMS: Record<string, string> = { REJECTED: "was rejected by Meta", DISABLED: "was disabled by Meta", PAUSED: "was paused by Meta (low quality)" };

export function createConnectionService(prisma: PrismaClient, config: ConnectionConfig | null) {
  const meta = config ? createMetaSignup(config) : null;

  function ready() {
    if (!config || !meta) throw new AppError(503, "WHATSAPP_SIGNUP_UNAVAILABLE", "Connecting WhatsApp is not set up on this server yet");
    return { config, meta };
  }

  const liveRow = (messId: string) => prisma.whatsAppConnection.findFirst({ where: { messId, ...live } });
  type Row = NonNullable<Awaited<ReturnType<typeof liveRow>>>;

  const usable = (row: Row, now = new Date()) => row.needsReconnectAt === null && (row.tokenExpiresAt === null || row.tokenExpiresAt > now);

  function tokenOf(row: Row): string {
    return ready().config.cipher.decrypt(row.messId, {
      ciphertext: row.tokenCiphertext as Uint8Array<ArrayBuffer>,
      nonce: row.tokenNonce as Uint8Array<ArrayBuffer>,
      authTag: row.tokenTag as Uint8Array<ArrayBuffer>,
      keyVersion: row.keyVersion as number,
    });
  }

  async function needsReconnect(messId: string, problem: string): Promise<void> {
    const changed = await prisma.whatsAppConnection.updateMany({ where: { messId, ...live, needsReconnectAt: null }, data: { needsReconnectAt: new Date(), problem: problem.slice(0, 40) } });
    if (changed.count === 0) return;
    await createNotifications(prisma, messId, `whatsapp-reconnect:${new Date().toISOString().slice(0, 10)}`, [
      { audience: "MESSWALA", kind: "whatsapp_failed", severity: "WARNING", important: true, title: "Reconnect your WhatsApp number", body: "WhatsApp stopped accepting messages from your mess. Connect the number again.", link: `/m/${messId}/whatsapp` },
    ]);
  }

  async function status(messId: string): Promise<WhatsAppConnectionResponse> {
    const row = await liveRow(messId);
    return {
      signup: config?.appId && config.configId ? { appId: config.appId, configId: config.configId, graphVersion: config.graphVersion } : null,
      connection: row
        ? {
            status: usable(row) ? "CONNECTED" : "NEEDS_RECONNECT",
            displayPhoneNumber: row.displayPhoneNumber,
            problem: row.problem ?? (usable(row) ? null : "TOKEN_EXPIRED"),
          }
        : null,
    };
  }

  /** Asks Meta whether a stored token still reaches its number. An auth refusal marks the mess as needing a reconnect. */
  async function checkRow(row: Row): Promise<void> {
    const { meta: m } = ready();
    try {
      const number = await m.number(tokenOf(row), row.phoneNumberId);
      await prisma.whatsAppConnection.update({ where: { id: row.id }, data: { displayPhoneNumber: number.displayPhoneNumber, verifiedName: number.verifiedName, lastCheckedAt: new Date(), needsReconnectAt: null, problem: null } });
    } catch (err) {
      if (!(err instanceof MetaSignupError) || !err.auth) throw err;
      await needsReconnect(row.messId, "TOKEN_REFUSED");
    }
  }

  /** Registers the number, choosing its PIN for the messwala. Only a PIN they set themselves has to be typed. */
  async function register(token: string, phoneNumberId: string, typed: string | undefined): Promise<void> {
    const { config: c, meta: m } = ready();
    const pins = typed ? [typed] : c.cipher.numberPins(phoneNumberId);
    for (const [i, pin] of pins.entries()) {
      try {
        return await m.register(token, phoneNumberId, pin);
      } catch (err) {
        if (!(err instanceof MetaSignupError) || err.code !== "META_PIN_MISMATCH" || i === pins.length - 1) throw err;
      }
    }
  }

  /** Submits the message templates to the mess's account. Never fails a connection (they may already exist). */
  async function createTemplates(token: string, wabaId: string): Promise<void> {
    const { config: c, meta: m } = ready();
    for (const kind of ["COLLECTION_CONFIRMED", "SHORTAGE_NOTICE"] as const) {
      const name = c.templates?.[kind];
      if (!name) continue;
      const { text, example } = TEMPLATE_DEFINITIONS[kind];
      await m.createTemplate(token, wabaId, { name, language: c.templateLanguage ?? "en", text, example: [...example] }).catch(() => undefined);
    }
  }

  /** Stops an account's webhooks once no mess uses a number of it. Best effort. */
  async function release(row: Row): Promise<void> {
    const { meta: m } = ready();
    const shared = await prisma.whatsAppConnection.count({ where: { wabaId: row.wabaId, ...live, id: { not: row.id } } });
    if (shared === 0) await m.unsubscribe(tokenOf(row), row.wabaId).catch(() => undefined);
  }

  /** Stores a number for one mess, after Meta confirms the token really reaches it on that account. */
  async function link(
    messId: string,
    input: { token: string; expiresInSeconds: number | null; wabaId: string; phoneNumberId: string | undefined; register?: (phoneNumberId: string) => Promise<void> },
    actor: Actor,
  ): Promise<void> {
    const { config: c, meta: m } = ready();
    const numbers = await m.phoneNumbers(input.token, input.wabaId);
    const chosen = input.phoneNumberId ? numbers.find((n) => n.id === input.phoneNumberId) : numbers.length === 1 ? numbers[0] : undefined;
    if (!chosen) throw new AppError(400, "WHATSAPP_NUMBER_NOT_FOUND", "That number is not on the WhatsApp Business account you authorised. Connect again");

    const taken = () => AppError.conflict("WHATSAPP_NUMBER_IN_USE", "This WhatsApp number is already connected to another mess. Disconnect it there first");
    if (await prisma.whatsAppConnection.findFirst({ where: { phoneNumberId: chosen.id, ...live, messId: { not: messId } }, select: { id: true } })) throw taken();

    await m.subscribe(input.token, input.wabaId);
    await input.register?.(chosen.id);
    const previous = await liveRow(messId);

    const sealed = c.cipher.encrypt(messId, input.token);
    const data = {
      wabaId: input.wabaId,
      phoneNumberId: chosen.id,
      displayPhoneNumber: chosen.displayPhoneNumber,
      verifiedName: chosen.verifiedName,
      tokenCiphertext: sealed.ciphertext,
      tokenNonce: sealed.nonce,
      tokenTag: sealed.authTag,
      keyVersion: sealed.keyVersion,
      tokenExpiresAt: input.expiresInSeconds ? new Date(Date.now() + input.expiresInSeconds * 1000) : null,
      needsReconnectAt: null,
      problem: null,
      connectedById: actor.userId,
      connectedAt: new Date(),
      lastCheckedAt: new Date(),
    };
    try {
      await prisma.$transaction(async (tx) => {
        const current = await tx.whatsAppConnection.findFirst({ where: { messId: messId, ...live }, select: { id: true, phoneNumberId: true } });
        if (current && current.phoneNumberId === chosen.id) await tx.whatsAppConnection.update({ where: { id: current.id }, data });
        else {
          if (current) await tx.whatsAppConnection.update({ where: { id: current.id }, data: { disconnectedAt: new Date(), tokenCiphertext: null, tokenNonce: null, tokenTag: null, keyVersion: null } });
          await tx.whatsAppConnection.create({ data: { ...data, messId: messId } });
        }
        await recordAudit(tx, { action: "whatsapp.number_connected", actorUserId: actor.userId, messId: messId, targetType: "mess", targetId: messId, metadata: { wabaId: input.wabaId, phoneNumberId: chosen.id }, ipAddress: actor.ipAddress });
      });
    } catch (err) {
      // Two messes connecting the same number at once: the unique index lets only one win.
      if ((err as { code?: string }).code === "P2002") throw taken();
      throw err;
    }
    // Changed to a number on another account: stop listening to the old one (its token is still in memory).
    if (previous && previous.wabaId !== input.wabaId) await release(previous).catch(() => undefined);
  }

  return {
    status,
    needsReconnect,

    /** Finishes Embedded Signup for this mess. Connecting again (same or another number) replaces what was there. */
    async complete(tenant: TenantContext, input: CompleteWhatsAppSignupRequest, actor: Actor): Promise<WhatsAppConnectionResponse> {
      const { config: c, meta: m } = ready();
      if (!c.appId || !c.configId) throw new AppError(503, "WHATSAPP_SIGNUP_UNAVAILABLE", "Connecting WhatsApp is not set up on this server yet");
      const { token, expiresInSeconds } = await m.exchangeCode(input.code);
      await link(tenant.messId, { token, expiresInSeconds, wabaId: input.wabaId, phoneNumberId: input.phoneNumberId, register: (id) => register(token, id, input.pin) }, actor);
      await createTemplates(token, input.wabaId);
      return status(tenant.messId);
    },

    /**
     * Operator only (no route): attaches a number that is already registered, with a token taken from Meta's dashboard,
     * such as Meta's test number. It is checked, encrypted and isolated exactly like any other connection.
     */
    async connectWithToken(tenant: TenantContext, input: { token: string; wabaId: string; phoneNumberId: string }, actor: Actor): Promise<WhatsAppConnectionResponse> {
      await link(tenant.messId, { ...input, expiresInSeconds: null }, actor);
      return status(tenant.messId);
    },

    /** The page's view. A stale connection is checked with Meta first, so nobody has to press a button. */
    async view(tenant: TenantContext): Promise<WhatsAppConnectionResponse> {
      const row = config ? await liveRow(tenant.messId) : null;
      if (row && usable(row) && (row.lastCheckedAt?.getTime() ?? 0) < Date.now() - RECHECK_MS) await this.check(tenant).catch(() => undefined);
      return status(tenant.messId);
    },

    /** Asks Meta whether the stored token still reaches the number. */
    async check(tenant: TenantContext): Promise<WhatsAppConnectionResponse> {
      ready();
      const row = await liveRow(tenant.messId);
      if (!row) throw AppError.notFound("No WhatsApp number is connected");
      await checkRow(row);
      return status(tenant.messId);
    },

    /** Removes our access at once: the token is erased and waiting messages are cancelled. Meta is told if possible. */
    async disconnect(tenant: TenantContext, actor: Actor): Promise<WhatsAppConnectionResponse> {
      ready(); // works for operator-connected numbers too
      const row = await liveRow(tenant.messId);
      if (!row) return status(tenant.messId);
      // An unreadable token (lost key) must not stop the messwala from disconnecting.
      await release(row).catch(() => undefined);
      await prisma.$transaction(async (tx) => {
        const now = new Date();
        await tx.whatsAppConnection.update({ where: { id: row.id }, data: { disconnectedAt: now, tokenCiphertext: null, tokenNonce: null, tokenTag: null, keyVersion: null } });
        await tx.whatsAppMessage.updateMany({ where: { messId: tenant.messId, status: "QUEUED" }, data: { status: "CANCELLED", cancelledAt: now, detail: "DISCONNECTED" } });
        await tx.whatsAppOwnerMessage.updateMany({ where: { status: "QUEUED", OR: [{ inbound: { messId: tenant.messId } }, { inbound: null, messId: tenant.messId }] }, data: { status: "CANCELLED", cancelledAt: now, detail: "DISCONNECTED", arg: null } });
        await recordAudit(tx, { action: "whatsapp.number_disconnected", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { wabaId: row.wabaId, phoneNumberId: row.phoneNumberId }, ipAddress: actor.ipAddress });
      });
      return status(tenant.messId);
    },

    /** Which mess a webhook's phone number id belongs to; null for a number nobody has connected. */
    async messForNumber(phoneNumberId: string): Promise<string | null> {
      const row = await prisma.whatsAppConnection.findFirst({ where: { phoneNumberId, ...live }, select: { messId: true } });
      return row?.messId ?? null;
    },

    /** A signed account event: Meta removed our access to this WhatsApp Business account. */
    async accessRemoved(wabaId: string): Promise<void> {
      const rows = await prisma.whatsAppConnection.findMany({ where: { wabaId, ...live }, select: { messId: true } });
      for (const r of rows) await needsReconnect(r.messId, "ACCESS_REMOVED");
    },

    /**
     * Background health pass over every live connection (no request needed): an expired token becomes "reconnect
     * needed", a token that expires within a week warns the messwala once a day, and a connection not checked for a
     * while is asked about. One failing mess never stops the others.
     */
    async sweep(now = new Date()): Promise<{ checked: number; warned: number; expired: number }> {
      const out = { checked: 0, warned: 0, expired: 0 };
      if (!config) return out;
      const rows = await prisma.whatsAppConnection.findMany({ where: { ...live, needsReconnectAt: null } });
      for (const row of rows) {
        try {
          if (row.tokenExpiresAt && row.tokenExpiresAt <= now) {
            await needsReconnect(row.messId, "TOKEN_EXPIRED");
            out.expired += 1;
            continue;
          }
          if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() - now.getTime() < EXPIRY_WARNING_MS) {
            const days = Math.max(1, Math.ceil((row.tokenExpiresAt.getTime() - now.getTime()) / 86_400_000));
            await createNotifications(prisma, row.messId, `whatsapp-expiring:${now.toISOString().slice(0, 10)}`, [
              { audience: "MESSWALA", kind: "whatsapp_expiring", severity: "WARNING", important: true, title: "WhatsApp connection expires soon", body: `Reconnect your WhatsApp number within ${days} day${days === 1 ? "" : "s"} so messages keep reaching students.`, link: `/m/${row.messId}/whatsapp` },
            ]);
            out.warned += 1;
          }
          if ((row.lastCheckedAt?.getTime() ?? 0) < now.getTime() - RECHECK_MS) {
            await checkRow(row);
            out.checked += 1;
          }
        } catch {
          // Meta unreachable or a transient error: the next pass tries again; nothing is marked broken on a guess.
        }
      }
      return out;
    },

    /** A signed template review result. Only a problem with one of our own templates is passed on, to that account's messes. */
    async templateUpdate(wabaId: string, name: string, event: string, reason?: string): Promise<void> {
      const problem = TEMPLATE_PROBLEMS[event];
      const ours = new Set(Object.values(config?.templates ?? {}));
      if (!problem || !ours.has(name)) return;
      const rows = await prisma.whatsAppConnection.findMany({ where: { wabaId, ...live }, select: { messId: true } });
      for (const r of rows) {
        await createNotifications(prisma, r.messId, `whatsapp-template:${name}:${event}:${new Date().toISOString().slice(0, 10)}`, [
          { audience: "MESSWALA", kind: "whatsapp_template", severity: "WARNING", important: true, title: "A WhatsApp message template needs attention", body: `Template "${name}" ${problem}${reason && reason !== "NONE" ? ` (${reason.toLowerCase().replace(/_/g, " ")})` : ""}. Until it is approved, messages outside the 24-hour window will not be delivered.`, link: `/m/${r.messId}/whatsapp` },
        ]);
      }
    },

    /** Whether this mess can send right now. */
    async deliverable(messId: string): Promise<boolean> {
      const row = config ? await liveRow(messId) : null;
      return row !== null && usable(row);
    },

    /** The sender of each mess, for the queues. A mess without a usable connection has none: its messages wait. */
    senders(): WhatsAppSenders {
      return {
        name: "meta",
        enabled: config !== null,
        async readyMessIds() {
          const now = new Date();
          const rows = await prisma.whatsAppConnection.findMany({ where: { ...live, needsReconnectAt: null, OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: now } }] }, select: { messId: true } });
          return rows.map((r) => r.messId);
        },
        async forMess(messId) {
          const row = config ? await liveRow(messId) : null;
          if (!config || !row || !usable(row)) return null;
          try {
            return createMetaProvider({
              accessToken: tokenOf(row),
              phoneNumberId: row.phoneNumberId,
              apiVersion: config.graphVersion,
              templateLanguage: config.templateLanguage ?? "en",
              templates: config.templates ?? {},
              ...(config.fetch ? { fetch: config.fetch } : {}),
              ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
            });
          } catch {
            await needsReconnect(messId, "TOKEN_UNREADABLE");
            return null;
          }
        },
        authFailed: (messId) => needsReconnect(messId, "TOKEN_REFUSED"),
      };
    },
  };
}
export type ConnectionService = ReturnType<typeof createConnectionService>;
