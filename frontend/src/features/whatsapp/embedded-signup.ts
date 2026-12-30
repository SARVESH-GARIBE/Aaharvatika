/**
 * Meta's WhatsApp Embedded Signup in the browser. The messwala signs in with Meta in a popup; we get back a short-lived
 * one-time code (through `FB.login`) and the ids of the account and number they chose (through a window message). Both go
 * to our server, which checks them with Meta. No access token ever reaches the browser.
 */
export interface SignupConfig {
  appId: string;
  configId: string;
  graphVersion: string;
}

export interface SignupResult {
  code: string;
  wabaId: string;
  phoneNumberId?: string;
}

export type SignupFailure = "popup-blocked" | "sdk-error" | "meta-error" | "closed" | "timeout" | "cancelled";

/** `message` is safe to show to the messwala; `detail` is a short technical note (never a code or token). */
export class SignupError extends Error {
  constructor(
    message: string,
    readonly reason: SignupFailure = "closed",
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** What we could see of Meta's window right after asking for it. "not-seen": the SDK did not open one while we were looking. */
export type WindowState = "opened" | "not-seen";

/** Steps are logged to the browser console so a failing sign-up can be diagnosed. Never log a code, token or number. */
const log = (step: string, info?: Record<string, unknown>) => console.info("[embedded-signup]", step, info ?? {});

interface FacebookSdk {
  init(options: Record<string, unknown>): void;
  login(callback: (response: { authResponse?: { code?: string } | null; status?: string }) => void, options: Record<string, unknown>): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
  }
}

const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";
/** How long to wait for the account ids once Meta has returned the code (or the other way round). */
const SECOND_HALF_MS = 10_000;
/**
 * How long one attempt may take in total. Meta's SDK never calls back when its popup is blocked or never opens, and
 * sends no early message when it does open, so without this the form would wait for ever.
 */
export const ATTEMPT_MS = 5 * 60_000;

let loading: Promise<FacebookSdk> | null = null;

/** Loaded before the button is pressed: a popup opened after waiting for a script would be blocked. */
export function loadFacebookSdk(config: SignupConfig): Promise<FacebookSdk> {
  const ready = (sdk: FacebookSdk) => {
    try {
      sdk.init({ appId: config.appId, autoLogAppEvents: true, xfbml: false, version: config.graphVersion });
    } catch (error) {
      log("FB.init threw", { graphVersion: config.graphVersion, error: error instanceof Error ? error.message : "unknown" });
      throw new SignupError("Meta's sign-up window could not be started. Please contact support.", "sdk-error", "FB.init failed");
    }
    log("FB.init done", { graphVersion: config.graphVersion });
    return sdk;
  };
  if (window.FB) return new Promise<FacebookSdk>((resolve, reject) => { try { resolve(ready(window.FB as FacebookSdk)); } catch (error) { reject(error); } });
  loading ??= new Promise<FacebookSdk>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      loading = null;
      script.remove();
      log("SDK script failed to load");
      reject(new SignupError("Meta's sign-up window could not be loaded. Check your connection or ad blocker and try again.", "sdk-error", "sdk.js blocked or offline"));
    };
    script.src = SDK_URL;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (!window.FB) return fail();
      try {
        resolve(ready(window.FB));
      } catch (error) {
        loading = null;
        reject(error);
      }
    };
    script.onerror = fail;
    document.body.appendChild(script);
  });
  return loading;
}

function fromFacebook(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"));
  } catch {
    return false;
  }
}

interface SignupEvent {
  type?: string;
  event?: string;
  data?: { waba_id?: string; phone_number_id?: string; error_message?: string; error_id?: string };
}

/** Only one attempt listens at a time: an abandoned one must never pick up the next one's account. */
let abandon: (() => void) | null = null;

/** Ends the attempt in progress (the messwala gave up waiting); its promise rejects with a SignupError. */
export function cancelEmbeddedSignup(): void {
  abandon?.();
}

/** Call directly from a click, with the SDK already loaded. */
export function runEmbeddedSignup(sdk: FacebookSdk, config: SignupConfig, onWindow?: (state: WindowState) => void): Promise<SignupResult> {
  return new Promise((resolve, reject) => {
    let code: string | undefined;
    let account: { wabaId: string; phoneNumberId?: string } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void) => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      clearTimeout(overall);
      if (abandon === cancel) abandon = null;
      settle();
    };
    const fail = (message: string, reason: SignupFailure = "closed", detail?: string) => finish(() => reject(new SignupError(message, reason, detail)));
    const cancel = () => fail("You stopped waiting for Meta's window.", "cancelled");
    abandon?.();
    abandon = cancel;
    const overall = setTimeout(
      () => fail("Meta's window did not open or did not finish. Allow pop-ups for this site (in Brave, turn Shields off for it), then try again.", "timeout"),
      ATTEMPT_MS,
    );
    const complete = () => {
      if (code && account) {
        const result = { code, ...account };
        finish(() => resolve(result));
        return;
      }
      clearTimeout(timer);
      log("waiting for the other half", { haveCode: Boolean(code), haveAccount: Boolean(account) });
      timer = setTimeout(() => fail("Meta didn't finish. Please connect again.", "timeout", code ? "account details never arrived" : "code never arrived"), SECOND_HALF_MS);
    };
    // The popup's window is not handed to us by Meta's SDK, so the first accepted message names it and the rest must match.
    let popup: MessageEventSource | null = null;
    function onMessage(event: MessageEvent) {
      if (!fromFacebook(event.origin)) return;
      // Real messages come from another window. One with no source, or one our own page sent to itself, is not from Meta's popup.
      if (!event.source || event.source === window) return;
      if (popup && event.source !== popup) return;
      let message: SignupEvent;
      try {
        message = (typeof event.data === "string" ? JSON.parse(event.data) : event.data) as SignupEvent;
      } catch {
        return; // the SDK's own messages are not JSON
      }
      if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
      popup ??= event.source;
      log("message from Meta", { event: message.event });
      if (message.event === "CANCEL") return fail("The Meta window was closed before you finished.");
      if (message.event === "ERROR") {
        const detail = [message.data?.error_id, message.data?.error_message].filter((part) => typeof part === "string" && part).join(": ").slice(0, 200);
        return fail("Meta did not accept this sign-up. If it keeps happening, the Meta app's setup needs attention: please contact support.", "meta-error", detail || undefined);
      }
      if (message.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
        return fail("A number that is still used in the WhatsApp Business app can't be connected yet. Use a number that isn't on WhatsApp.");
      }
      if (message.event === "FINISH_ONLY_WABA") return fail("No phone number was added. Connect again and add your mess's number.");
      if (message.event !== "FINISH" || !message.data?.waba_id) return;
      account = { wabaId: message.data.waba_id, ...(message.data.phone_number_id ? { phoneNumberId: message.data.phone_number_id } : {}) };
      complete();
    }
    window.addEventListener("message", onMessage);
    // Watch window.open only while FB.login runs, to learn whether Meta's SDK really opened a window (a blocked one returns null).
    const realOpen = window.open;
    let opens = 0;
    let lastOpened: Window | null = null;
    window.open = function (this: unknown, ...args: Parameters<typeof window.open>) {
      opens += 1;
      lastOpened = realOpen.apply(window, args);
      return lastOpened;
    } as typeof window.open;
    log("calling FB.login", { configIdSet: Boolean(config.configId), graphVersion: config.graphVersion });
    try {
      sdk.login(
        (response) => {
          log("FB.login callback", { status: response.status ?? null, hasAuthResponse: Boolean(response.authResponse), hasCode: Boolean(response.authResponse?.code) });
          const returned = response.authResponse?.code;
          if (!returned) return fail("The Meta window was closed before you finished.", "closed", response.status ? `status: ${response.status}` : undefined);
          code = returned;
          complete();
        },
        {
          config_id: config.configId,
          response_type: "code",
          override_default_response_type: true,
          extras: { setup: {}, features: [{ name: "whatsapp_business_app_onboarding", enabled: false }] },
        },
      );
    } catch (error) {
      log("FB.login threw", { error: error instanceof Error ? error.message : "unknown" });
      return fail("Meta's sign-up window could not be started. Please try again or contact support.", "sdk-error", error instanceof Error ? error.message.slice(0, 120) : undefined);
    } finally {
      window.open = realOpen;
    }
    log("FB.login returned", { windowsOpened: opens, blocked: opens > 0 && lastOpened === null });
    if (opens > 0 && lastOpened === null) {
      return fail("Your browser blocked Meta's window. Allow pop-ups for this site (in Brave, turn Shields off for it), then try again.", "popup-blocked");
    }
    onWindow?.(opens > 0 ? "opened" : "not-seen");
  });
}
