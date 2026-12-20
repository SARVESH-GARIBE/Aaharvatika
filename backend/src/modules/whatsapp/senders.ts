import type { WhatsAppProvider } from "./provider.js";

/** Who sends each mess's messages. There is no platform-wide sender in production: each mess has its own number. */
export interface WhatsAppSenders {
  readonly name: WhatsAppProvider["name"];
  readonly enabled: boolean;
  /** The messes whose queued messages may be claimed now; null = every mess (development mock and tests). */
  readyMessIds(): Promise<string[] | null>;
  forMess(messId: string): Promise<WhatsAppProvider | null>;
  /** Meta refused this mess's token. */
  authFailed?(messId: string): Promise<void>;
}

/** One provider for every mess (the development mock and tests). */
export function singleSender(provider: WhatsAppProvider): WhatsAppSenders {
  return { name: provider.name, enabled: provider.enabled, readyMessIds: () => Promise.resolve(null), forMess: () => Promise.resolve(provider) };
}

export const asSenders = (p: WhatsAppProvider | WhatsAppSenders): WhatsAppSenders => ("forMess" in p ? p : singleSender(p));
