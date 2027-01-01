import { z } from "zod";

/**
 * Meta apps whose webhooks this server accepts.
 *
 * Every Meta app has its OWN app secret (it signs that app's webhook posts) and its own verify token. The app a request
 * belongs to is decided only by the callback PATH Meta was configured to call, which is ours to choose and is looked up
 * here on the server. Nothing in a request (a header, a payload field) ever selects a secret, and a request is checked
 * against exactly one secret: the one of the app named in its path.
 *
 *   /api/v1/whatsapp/webhook                    the original app ("default"): behaviour unchanged
 *   /api/v1/whatsapp/webhook/apps/<appKey>      one more app, listed in WHATSAPP_EXTRA_APPS
 *
 * Three different Meta ids are never interchangeable: the APP id (this registry, config only), the WABA id (an account;
 * its events are tied to the app through the connection) and the PHONE NUMBER id (decides the tenant, only for a
 * connection stored under the same app key).
 */
export const DEFAULT_APP_KEY = "default";

/** Lower-case letters, digits and hyphens: safe in a URL path and in a column. */
export const APP_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

export interface WebhookApp {
  appSecret: string;
  verifyToken: string;
}

const extraAppSchema = z
  .object({
    key: z.string().regex(APP_KEY_PATTERN, "key must be 3-32 lower-case letters, digits or hyphens"),
    appId: z.string().regex(/^\d{5,32}$/, "appId must be the numeric Meta app id").optional(),
    appSecret: z.string().min(16, "appSecret must be at least 16 characters"),
    verifyToken: z.string().min(16, "verifyToken must be at least 16 characters"),
  })
  .strict();

/**
 * Reads WHATSAPP_EXTRA_APPS (a JSON list). The result never echoes a secret: a problem names the entry position and the
 * rule that failed, nothing else.
 */
export function parseExtraApps(raw: string | undefined, primary?: WebhookApp): { apps: Record<string, WebhookApp> } | { problem: string } {
  if (raw === undefined || raw.trim() === "") return { apps: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { problem: "must be valid JSON: a list of { key, appSecret, verifyToken } objects" };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return { problem: "must be a non-empty JSON list of { key, appSecret, verifyToken } objects" };
  const apps: Record<string, WebhookApp> = {};
  const secrets = new Set<string>(primary ? [primary.appSecret] : []);
  const tokens = new Set<string>(primary ? [primary.verifyToken] : []);
  for (const [i, entry] of parsed.entries()) {
    const one = extraAppSchema.safeParse(entry);
    if (!one.success) return { problem: `entry ${i + 1}: ${one.error.issues[0]?.message ?? "is not valid"}` };
    const { key, appSecret, verifyToken } = one.data;
    if (key === DEFAULT_APP_KEY) return { problem: `entry ${i + 1}: the key "${DEFAULT_APP_KEY}" is reserved for the original app` };
    if (Object.hasOwn(apps, key)) return { problem: `entry ${i + 1}: the key is used twice` };
    // Independent apps: a shared secret or token would make two apps indistinguishable.
    if (secrets.has(appSecret)) return { problem: `entry ${i + 1}: appSecret is the same as another app's` };
    if (tokens.has(verifyToken)) return { problem: `entry ${i + 1}: verifyToken is the same as another app's` };
    secrets.add(appSecret);
    tokens.add(verifyToken);
    apps[key] = { appSecret, verifyToken };
  }
  return { apps };
}

/** The keys an operator may store on a connection: the original app plus every configured extra one. */
export const isKnownAppKey = (key: string, extras: Record<string, WebhookApp>): boolean => key === DEFAULT_APP_KEY || Object.hasOwn(extras, key);
