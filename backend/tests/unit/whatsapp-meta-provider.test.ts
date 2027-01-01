import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCommand } from "../../src/modules/whatsapp/domain.js";
import { createMetaProvider, mapMetaError, passCaption, sessionText, type MetaProviderConfig } from "../../src/modules/whatsapp/meta-provider.js";
import { WhatsAppSendError, type OutboundMessage } from "../../src/modules/whatsapp/provider.js";
import { accepted as acceptedFor, fakeFetch, json, metaError, text, type FetchCall } from "../helpers/fake-fetch.js";

/**
 * The Meta WhatsApp Cloud API provider (W5) against a fake `fetch`: nothing leaves the process, and the token,
 * numbers and ids below are made up. Covers what is sent (URL, headers, payloads, templates, the QR image), how every
 * kind of failure is classified for the queue's retry rules, timeouts, and that no error carries a secret or a number.
 */

const TOKEN = "EAAG-test-access-token-0123456789abcdef";
const PHONE_ID = "1234567890";
const TO = "+919876500001";
const TO_DIGITS = "919876500001";
const accepted = (id = "wamid.ACCEPTED-1") => acceptedFor(id, TO_DIGITS);

type Call = FetchCall;

const provider = (fetch: typeof globalThis.fetch, over: Partial<MetaProviderConfig> = {}) =>
  createMetaProvider({ accessToken: TOKEN, phoneNumberId: PHONE_ID, apiVersion: "v23.0", templateLanguage: "en", templates: {}, fetch, ...over });

const bodyOf = (call: Call) => JSON.parse(String(call.init.body)) as Record<string, unknown>;
const headersOf = (call: Call) => call.init.headers as Record<string, string>;

const OPT_IN: OutboundMessage = { kind: "OPT_IN_CONFIRMED", to: TO, messName: "Annapurna Mess" };
const PASS: Extract<OutboundMessage, { kind: "MEAL_PASS" }> = {
  kind: "MEAL_PASS",
  to: TO,
  messName: "Annapurna Mess",
  mealName: "Lunch",
  date: "2027-01-10",
  token: "PASS-TOKEN-abcdef0123456789",
  validFrom: new Date("2027-01-10T06:00:00.000Z"),
  validUntil: new Date("2027-01-10T09:00:00.000Z"),
  timeZone: "Asia/Kolkata",
};
const COLLECTED: OutboundMessage = { kind: "COLLECTION_CONFIRMED", to: TO, messName: "Annapurna Mess", mealName: "Lunch", date: "2027-01-10", collectedAt: new Date("2027-01-10T06:45:00.000Z"), timeZone: "Asia/Kolkata" };
const SHORTAGE: OutboundMessage = { kind: "SHORTAGE_NOTICE", to: TO, messName: "Annapurna Mess", mealName: "Dinner", date: "2027-01-10", itemNames: ["Dal", "Rice"] };

const failureOf = async (p: Promise<unknown>): Promise<WhatsAppSendError> => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(WhatsAppSendError);
  return err as WhatsAppSendError;
};

const consoleSpies = () => (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
let spies: ReturnType<typeof consoleSpies>;
beforeEach(() => {
  spies = consoleSpies();
});
afterEach(() => vi.restoreAllMocks());

describe("what is sent for a text message", () => {
  it("posts JSON to the phone number's messages endpoint with the token only in the Authorization header", async () => {
    const f = fakeFetch(accepted("wamid.TEXT-1"));
    const p = provider(f.fetch);
    expect(p.name).toBe("meta");
    expect(p.enabled).toBe(true);

    await expect(p.send(OPT_IN, "key-1")).resolves.toEqual({ providerMessageId: "wamid.TEXT-1" });
    expect(f.calls).toHaveLength(1);
    const [call] = f.calls as [Call];
    expect(call.url).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/messages`);
    expect(call.init.method).toBe("POST");
    expect(headersOf(call)).toEqual({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" });
    expect(bodyOf(call)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: TO_DIGITS, // no "+"
      type: "text",
      text: { body: sessionText(OPT_IN as Exclude<OutboundMessage, { kind: "MEAL_PASS" }>), preview_url: false },
    });
    expect(call.url).not.toContain(TOKEN);
    expect(String(call.init.body)).not.toContain(TOKEN);
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the configured Graph API version and base URL", async () => {
    const f = fakeFetch(accepted());
    await provider(f.fetch, { apiVersion: "v25.1", baseUrl: "http://127.0.0.1:9999" }).send(OPT_IN, "k");
    expect(f.calls[0]!.url).toBe(`http://127.0.0.1:9999/v25.1/${PHONE_ID}/messages`);
  });

  it("strips a leading + only, and sends a reply to a student's question verbatim", async () => {
    const f = fakeFetch(accepted());
    await provider(f.fetch).send({ kind: "STUDENT_INFO", to: "+919876500002", messName: "A", text: "A: your meal plan\nFull tiffin: active since Tue, 1 Dec" }, "k");
    expect(bodyOf(f.calls[0]!)).toMatchObject({ to: "919876500002", type: "text", text: { body: "A: your meal plan\nFull tiffin: active since Tue, 1 Dec", preview_url: false } });
  });

  it("does not use templates for session replies, even when templates are configured", async () => {
    const f = fakeFetch(accepted());
    await provider(f.fetch, { templates: { COLLECTION_CONFIRMED: "collected_v1", SHORTAGE_NOTICE: "shortage_v1" } }).send(OPT_IN, "k");
    expect(bodyOf(f.calls[0]!)["type"]).toBe("text");
  });
});

describe("buttons and lists for the messwala", () => {
  const info = (over: object): OutboundMessage => ({ kind: "OWNER_INFO", to: TO, text: "Which meal?", ...over });
  const interactive = (call: Call) => bodyOf(call)["interactive"] as { type: string; action: { buttons?: { reply: { id: string; title: string } }[]; sections?: { rows: { id: string; title: string }[] }[] } };

  it("offers Confirm and Cancel, which stand for the typed answers", async () => {
    const f = fakeFetch(accepted());
    await provider(f.fetch).send(info({ confirm: "AB12" }), "k");
    expect(interactive(f.calls[0]!).action.buttons!.map((b) => b.reply)).toEqual([{ id: "say:YES AB12", title: "Confirm" }, { id: "say:NO", title: "Cancel" }]);
  });

  it("uses buttons up to three choices and a list up to ten; more stay plain text", async () => {
    const f = fakeFetch(accepted(), accepted(), accepted());
    const p = provider(f.fetch);
    await p.send(info({ choices: ["Lunch", "Dinner"] }), "k1");
    await p.send(info({ choices: ["Breakfast", "Lunch", "Snacks", "Dinner"] }), "k2");
    await p.send(info({ choices: Array.from({ length: 11 }, (_, i) => `Meal ${i}`) }), "k3");
    expect(interactive(f.calls[0]!).type).toBe("button");
    expect(interactive(f.calls[1]!).action.sections![0]!.rows).toHaveLength(4);
    expect(bodyOf(f.calls[2]!)["type"]).toBe("text");
  });

  it("sends the same words as plain text when WhatsApp refuses the buttons, and never twice when unsure", async () => {
    const f = fakeFetch(metaError(100), accepted("wamid.PLAIN"));
    expect(await provider(f.fetch).send(info({ confirm: "AB12" }), "k")).toMatchObject({ providerMessageId: "wamid.PLAIN" });
    expect(bodyOf(f.calls[1]!)["type"]).toBe("text");
    const unsure = fakeFetch(metaError(2, 503));
    await failureOf(provider(unsure.fetch).send(info({ confirm: "AB12" }), "k"));
    expect(unsure.calls).toHaveLength(1);
  });
});

describe("pictures the messwala sends", () => {
  it("are fetched only from Meta's own hosts", async () => {
    const good = fakeFetch(json({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg" }), () => new Response(Buffer.from([1, 2, 3]), { status: 200 }));
    expect(await provider(good.fetch).media!("123")).toMatchObject({ mimeType: "image/jpeg", data: Buffer.from([1, 2, 3]) });
    const bad = fakeFetch(json({ url: "https://evil.example/fbsbx.com", mime_type: "image/jpeg" }));
    await failureOf(provider(bad.fetch).media!("123"));
    expect(bad.calls).toHaveLength(1);
  });
});

describe("collection confirmations and shortage notices", () => {
  const templates = { COLLECTION_CONFIRMED: "collection_confirmed_v1", SHORTAGE_NOTICE: "shortage_notice_v1" };

  it("use the approved template, with the documented parameters in order", async () => {
    const f = fakeFetch(accepted());
    const p = provider(f.fetch, { templates, templateLanguage: "en_US" });
    await p.send(COLLECTED, "k");
    await p.send(SHORTAGE, "k");
    expect(bodyOf(f.calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: TO_DIGITS,
      type: "template",
      template: {
        name: "collection_confirmed_v1",
        language: { code: "en_US" },
        components: [{ type: "body", parameters: ["Annapurna Mess", "Lunch", "Sun, 10 Jan", "12:15"].map((t) => ({ type: "text", text: t })) }],
      },
    });
    expect(bodyOf(f.calls[1]!)).toMatchObject({
      type: "template",
      template: { name: "shortage_notice_v1", components: [{ type: "body", parameters: ["Annapurna Mess", "Dinner", "Sun, 10 Jan", "Dal, Rice"].map((t) => ({ type: "text", text: t })) }] },
    });
  });

  it("flatten line breaks, tabs and long spacing, which Meta refuses inside a parameter", async () => {
    const f = fakeFetch(accepted());
    await provider(f.fetch, { templates: { ANNOUNCEMENT: "announcement_v1" } }).send({ kind: "ANNOUNCEMENT", to: TO, messName: "Annapurna Mess", text: "Dal has run out.\n\nRajma\tinstead.     Sorry." } as OutboundMessage, "k");
    const sent = bodyOf(f.calls[0]!)["template"] as { components: { parameters: { text: string }[] }[] };
    expect(sent.components[0]!.parameters.map((x) => x.text)).toEqual(["Annapurna Mess", "Dal has run out. Rajma instead. Sorry."]);
  });

  it("name 'some dishes' when no item is given, and cap every parameter at 1,000 characters", async () => {
    const f = fakeFetch(accepted());
    const p = provider(f.fetch, { templates });
    await p.send({ ...SHORTAGE, itemNames: [] } as OutboundMessage, "k");
    await p.send({ ...COLLECTED, messName: "M".repeat(5_000) } as OutboundMessage, "k");
    const params = (i: number) => ((bodyOf(f.calls[i]!)["template"] as { components: { parameters: { text: string }[] }[] }).components[0]!.parameters).map((x) => x.text);
    expect(params(0)[3]).toBe("some dishes");
    expect(params(1)[0]).toHaveLength(1_000);
  });

  it("fall back to session text when no template is configured for that kind", async () => {
    const f = fakeFetch(accepted());
    const p = provider(f.fetch, { templates: { COLLECTION_CONFIRMED: "collection_confirmed_v1" } });
    await p.send(SHORTAGE, "k"); // no shortage template
    expect(bodyOf(f.calls[0]!)).toMatchObject({ type: "text", text: { body: expect.stringContaining("has run short (Dal, Rice)") } });
    await provider(f.fetch).send(COLLECTED, "k"); // no templates at all
    expect(bodyOf(f.calls[1]!)).toMatchObject({ type: "text", text: { body: "Annapurna Mess: your Lunch for Sun, 10 Jan was collected at 12:15." } });
  });
});

describe("a meal pass", () => {
  it("uploads the QR code as a PNG, then sends it as an image whose caption names the meal and the window", async () => {
    const f = fakeFetch(json({ id: "media-777" }), accepted("wamid.PASS-1"));
    await expect(provider(f.fetch).send(PASS, "k")).resolves.toEqual({ providerMessageId: "wamid.PASS-1" });
    expect(f.calls).toHaveLength(2);
    const [upload, message] = f.calls as [Call, Call];

    expect(upload.url).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/media`);
    expect(upload.init.method).toBe("POST");
    expect(headersOf(upload)).toEqual({ Authorization: `Bearer ${TOKEN}` }); // no Content-Type: fetch adds the multipart boundary
    const form = upload.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("messaging_product")).toBe("whatsapp");
    expect(form.get("type")).toBe("image/png");
    const file = form.get("file") as File;
    expect(file.name).toBe("meal-pass.png");
    expect(file.type).toBe("image/png");
    const png = Buffer.from(await file.arrayBuffer());
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // a real PNG
    expect(png.readUInt32BE(16)).toBe(512); // width in the IHDR

    expect(message.url).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/messages`);
    expect(bodyOf(message)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: TO_DIGITS,
      type: "image",
      image: { id: "media-777", caption: passCaption(PASS) },
    });
    expect(passCaption(PASS)).toBe(
      "Annapurna Mess · Lunch · Sun, 10 Jan\nShow this QR code at the counter between 11:30 and 14:30. It works once. Do not share it.\nCode: PASS-TOKEN-abcdef0123456789",
    );
  });

  it("makes a different image for a different token, and never uses a template", async () => {
    const f = fakeFetch(json({ id: "m1" }), accepted(), json({ id: "m2" }), accepted());
    const p = provider(f.fetch, { templates: { COLLECTION_CONFIRMED: "x_v1", SHORTAGE_NOTICE: "y_v1" } });
    await p.send(PASS, "k");
    await p.send({ ...PASS, token: "ANOTHER-TOKEN-9876543210" }, "k");
    const image = async (call: Call) => Buffer.from(await ((call.init.body as FormData).get("file") as File).arrayBuffer());
    expect((await image(f.calls[0]!)).equals(await image(f.calls[2]!))).toBe(false);
    expect(bodyOf(f.calls[1]!)["type"]).toBe("image");
    expect(bodyOf(f.calls[3]!)["type"]).toBe("image");
  });

  it("puts the pass token only in the QR image and its caption: never in a URL, a header or the token-free calls", async () => {
    const f = fakeFetch(json({ id: "m1" }), accepted());
    await provider(f.fetch).send(PASS, "k");
    for (const call of f.calls) {
      expect(call.url).not.toContain(PASS.token);
      expect(JSON.stringify(call.init.headers)).not.toContain(PASS.token);
    }
    expect(String(f.calls[1]!.init.body)).toContain(PASS.token); // the caption, by design (to type if a scan fails)
  });

  it("stops after a failed upload: no message is sent, and the failure is classified", async () => {
    const f = fakeFetch(metaError(190, 401));
    const err = await failureOf(provider(f.fetch).send(PASS, "k"));
    expect(err.code).toBe("PROVIDER_AUTH_FAILED");
    expect(f.calls).toHaveLength(1);
  });

  it.each([
    ["no id", {}],
    ["a numeric id", { id: 12345 }],
    ["an empty body object", { error: "x" }],
  ])("stops when the upload answers 200 with %s", async (_label, body) => {
    const f = fakeFetch(json(body));
    const err = await failureOf(provider(f.fetch).send(PASS, "k"));
    expect(err).toMatchObject({ code: "PROVIDER_BAD_RESPONSE", retryable: true });
    expect(f.calls).toHaveLength(1);
  });

  it("classifies a failure of the message call after a good upload", async () => {
    const f = fakeFetch(json({ id: "m1" }), metaError(131047));
    expect(await failureOf(provider(f.fetch).send(PASS, "k"))).toMatchObject({ code: "OUTSIDE_SESSION_WINDOW", retryable: false });
    expect(f.calls).toHaveLength(2);
  });
});

describe("mapMetaError: which failures the queue retries", () => {
  it.each([
    // [http status, Meta error code, our code, retry?]
    [429, undefined, "PROVIDER_RATE_LIMITED", true],
    [400, 4, "PROVIDER_RATE_LIMITED", true],
    [400, 80007, "PROVIDER_RATE_LIMITED", true],
    [400, 130429, "PROVIDER_RATE_LIMITED", true],
    [400, 131048, "PROVIDER_RATE_LIMITED", true],
    [400, 131056, "PROVIDER_RATE_LIMITED", true],
    [429, 131026, "PROVIDER_RATE_LIMITED", true], // the status wins
    [400, 131026, "INVALID_RECIPIENT", false],
    [400, 131030, "INVALID_RECIPIENT", false],
    [400, 131021, "INVALID_RECIPIENT", false],
    [400, 1013, "INVALID_RECIPIENT", false],
    [400, 131047, "OUTSIDE_SESSION_WINDOW", false],
    [400, 132000, "TEMPLATE_ERROR", false],
    [400, 132012, "TEMPLATE_ERROR", false],
    [400, 132999, "TEMPLATE_ERROR", false],
    [400, 133000, "PROVIDER_REJECTED", false], // just outside the template range
    [400, 131999, "PROVIDER_REJECTED", false],
    [401, undefined, "PROVIDER_AUTH_FAILED", true], // fixable configuration: keep trying
    [400, 190, "PROVIDER_AUTH_FAILED", true],
    [500, undefined, "PROVIDER_UNAVAILABLE", false],
    [502, undefined, "PROVIDER_UNAVAILABLE", false],
    [500, 1, "PROVIDER_UNAVAILABLE", false], // a server error is uncertain whatever Meta code it carries
    [503, 80007, "PROVIDER_RATE_LIMITED", true],
    [400, 1, "PROVIDER_UNAVAILABLE", true],
    [400, 2, "PROVIDER_UNAVAILABLE", true],
    [400, 131000, "PROVIDER_UNAVAILABLE", true],
    [400, 131016, "PROVIDER_UNAVAILABLE", true],
    [400, undefined, "PROVIDER_REJECTED", false],
    [403, 10, "PROVIDER_REJECTED", false],
    [404, 100, "PROVIDER_REJECTED", false],
    [500, 131026, "INVALID_RECIPIENT", false], // the Meta code wins over a 5xx
    [302, undefined, "PROVIDER_UNAVAILABLE", false], // anything unexpected is uncertain, never resent
  ])("HTTP %s with Meta code %s is %s (retry: %s)", (status, code, expected, retry) => {
    const err = mapMetaError(status, code);
    expect(err).toBeInstanceOf(WhatsAppSendError);
    expect(err.code).toBe(expected);
    expect(err.retryable).toBe(retry);
    // Uncertain exactly when we cannot know: a server error or an answer we do not understand.
    expect(err.uncertain).toBe(expected === "PROVIDER_UNAVAILABLE" && !retry);
  });
});

describe("failures from the API, end to end", () => {
  it.each([
    ["a bad recipient", metaError(131026), "INVALID_RECIPIENT", false],
    ["a rate limit", json({ error: { code: 80007 } }, 429), "PROVIDER_RATE_LIMITED", true],
    ["an expired token", metaError(190, 401), "PROVIDER_AUTH_FAILED", true],
    ["a template that is not approved", metaError(132001), "TEMPLATE_UNAVAILABLE", false],
    ["an outage with an HTML body", text("<html>Bad gateway</html>", 502), "PROVIDER_UNAVAILABLE", false],
    ["an empty 500", text("", 500), "PROVIDER_UNAVAILABLE", false],
    ["an error body without a code", json({ error: { message: "nope" } }, 400), "PROVIDER_REJECTED", false],
    ["an error body that is not an object", json("error", 400), "PROVIDER_REJECTED", false],
    ["an error code that is a string", json({ error: { code: "131026" } }, 400), "PROVIDER_REJECTED", false],
  ])("%s becomes %s", async (_label, responder, code, retryable) => {
    const f = fakeFetch(responder);
    expect(await failureOf(provider(f.fetch).send(OPT_IN, "k"))).toMatchObject({ code, retryable });
  });

  it.each([
    ["no messages", {}],
    ["an empty messages list", { messages: [] }],
    ["a message without an id", { messages: [{}] }],
    ["an empty id", { messages: [{ id: "" }] }],
    ["a numeric id", { messages: [{ id: 5 }] }],
    ["an id over 128 characters", { messages: [{ id: "w".repeat(129) }] }],
  ])("a 200 answer with %s is an uncertain bad response, never a success and never resent", async (_label, body) => {
    const f = fakeFetch(json(body));
    expect(await failureOf(provider(f.fetch).send(OPT_IN, "k"))).toMatchObject({ code: "PROVIDER_BAD_RESPONSE", retryable: false, uncertain: true });
  });

  it("treats a 200 with an unreadable body as a bad response", async () => {
    const f = fakeFetch(text("OK", 200));
    expect(await failureOf(provider(f.fetch).send(OPT_IN, "k"))).toMatchObject({ code: "PROVIDER_BAD_RESPONSE", retryable: false, uncertain: true });
  });

  it("accepts an id of exactly 128 characters", async () => {
    const f = fakeFetch(accepted("w".repeat(128)));
    await expect(provider(f.fetch).send(OPT_IN, "k")).resolves.toEqual({ providerMessageId: "w".repeat(128) });
  });
});

describe("network failures and timeouts", () => {
  it("a failed picture upload sent nothing, so it stays retryable", async () => {
    for (const responder of [text("down", 502), () => Promise.reject(new TypeError("fetch failed"))]) {
      const f = fakeFetch(responder as never);
      expect(await failureOf(provider(f.fetch).send(PASS, "k"))).toMatchObject({ retryable: true, uncertain: false });
      expect(f.calls).toHaveLength(1);
    }
  });

  it("a network error on a message is uncertain and carries no detail", async () => {
    const f = fakeFetch(() => {
      throw new TypeError(`fetch failed: ECONNRESET talking to graph.facebook.com with Bearer ${TOKEN} for ${TO}`);
    });
    const err = await failureOf(provider(f.fetch).send(OPT_IN, "k"));
    expect(err).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: false, uncertain: true });
    expect(err.message).toBe("WhatsApp send failed: PROVIDER_UNAVAILABLE");
    expect((err as { cause?: unknown }).cause).toBeUndefined();
    expect(`${err.message}${err.stack ?? ""}${JSON.stringify(err)}`).not.toMatch(new RegExp(`${TOKEN}|${TO_DIGITS}|ECONNRESET`));
  });

  it("gives up on a call that never answers, when the timeout fires, and says delivery is uncertain", async () => {
    let signal: AbortSignal | undefined;
    const f = fakeFetch((call) => {
      signal = call.init.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      });
    });
    const started = Date.now();
    const err = await failureOf(provider(f.fetch, { timeoutMs: 30 }).send(OPT_IN, "k"));
    expect(err).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: false, uncertain: true });
    expect(signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives the upload and the message call of a pass a timeout each, so a slow upload cannot eat the second call's time", async () => {
    const signals: AbortSignal[] = [];
    let uploadSignalLiveWhenMessageSent: boolean | undefined;
    const f = fakeFetch(
      (call) => {
        signals.push(call.init.signal as AbortSignal);
        return json({ id: "m1" })(call);
      },
      (call) => {
        signals.push(call.init.signal as AbortSignal);
        uploadSignalLiveWhenMessageSent = !signals[0]!.aborted;
        return new Promise<Response>((_resolve, reject) => (call.init.signal as AbortSignal).addEventListener("abort", () => reject((call.init.signal as AbortSignal).reason), { once: true }));
      },
    );
    const err = await failureOf(provider(f.fetch, { timeoutMs: 200 }).send(PASS, "k"));
    expect(err.code).toBe("PROVIDER_UNAVAILABLE");
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(uploadSignalLiveWhenMessageSent).toBe(true); // the upload finished well inside its own timeout
    expect(signals[1]!.aborted).toBe(true); // the message call is the one that timed out
  });

  it("uses a 15-second timeout by default", async () => {
    const f = fakeFetch(accepted());
    const spy = vi.spyOn(AbortSignal, "timeout");
    await provider(f.fetch).send(OPT_IN, "k");
    expect(spy).toHaveBeenCalledWith(15_000);
  });
});

describe("secrets and numbers never leave through an error, a log or a request", () => {
  const leaky = [
    metaError(131030, 400, `(#131030) Recipient phone number not in allowed list: ${TO_DIGITS}`),
    metaError(190, 401, `Invalid OAuth access token ${TOKEN}`),
    text(`gateway error for ${TO} using ${TOKEN}`, 502),
  ];

  it.each(leaky.map((r, i) => [i, r] as const))("an API answer that echoes them (case %s) is reduced to a code", async (_i, responder) => {
    const f = fakeFetch(responder);
    const err = await failureOf(provider(f.fetch).send(OPT_IN, "k"));
    expect(err.message).toMatch(/^WhatsApp send failed: [A-Z_]+$/);
    expect(`${err.message}${err.stack ?? ""}${JSON.stringify(err)}`).not.toMatch(new RegExp(`${TOKEN}|${TO_DIGITS}|OAuth`));
  });

  it("writes nothing to the console, on success or on failure", async () => {
    await provider(fakeFetch(accepted()).fetch).send(OPT_IN, "k");
    await provider(fakeFetch(json({ id: "m" }), accepted()).fetch).send(PASS, "k");
    for (const responder of leaky) await provider(fakeFetch(responder).fetch).send(OPT_IN, "k").catch(() => undefined);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("sends the token only as a Bearer header, never in a URL or a body", async () => {
    const f = fakeFetch(json({ id: "m1" }), accepted(), accepted(), accepted());
    const p = provider(f.fetch, { templates: { COLLECTION_CONFIRMED: "c_v1" } });
    await p.send(PASS, "k");
    await p.send(COLLECTED, "k");
    await p.send(OPT_IN, "k");
    for (const call of f.calls) {
      expect(call.url).not.toContain(TOKEN);
      expect(call.init.body instanceof FormData ? [...call.init.body.keys()].join() : String(call.init.body)).not.toContain(TOKEN);
      expect(headersOf(call)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    }
  });
});

describe("the message texts", () => {
  it.each([
    [{ kind: "PASS_UNAVAILABLE", to: TO, messName: "A", reason: "WINDOW_OVER" }, "A: no meal pass right now, because collection time is over. Ask at the mess if you need help."],
    [{ kind: "PASS_UNAVAILABLE", to: TO, messName: "A", reason: "NO_MEAL_OPEN" }, "A: no meal pass right now, because no meal is open for collection right now. Ask at the mess if you need help."],
    [{ kind: "PASS_UNAVAILABLE", to: TO, messName: "A", reason: "SOMETHING_NEW" }, "A: no meal pass right now, because a pass cannot be issued. Ask at the mess if you need help."],
    [{ kind: "COLLECTION_CONFIRMED", to: TO, messName: "A", mealName: "Lunch", date: "2027-01-10", collectedAt: new Date("2027-01-10T06:45:00.000Z"), timeZone: "Asia/Kolkata" }, "A: your Lunch for Sun, 10 Jan was collected at 12:15."],
    [{ kind: "SHORTAGE_NOTICE", to: TO, messName: "A", mealName: "Dinner", date: "2027-01-10", itemNames: ["Dal"] }, "A: Dinner on Sun, 10 Jan has run short (Dal). If you have not collected your meal yet, please check with the mess."],
    [{ kind: "SHORTAGE_NOTICE", to: TO, messName: "A", mealName: "Dinner", date: "2027-01-10", itemNames: [] }, "A: Dinner on Sun, 10 Jan has run short (some dishes). If you have not collected your meal yet, please check with the mess."],
    [{ kind: "STUDENT_INFO", to: TO, messName: "A", text: "exactly this" }, "exactly this"],
  ] as const)("session text for %j", (message, expected) => {
    expect(sessionText(message as Exclude<OutboundMessage, { kind: "MEAL_PASS" }>)).toBe(expected);
  });

  const welcome = () => sessionText({ kind: "OPT_IN_CONFIRMED", to: TO, messName: "Annapurna Mess" });

  it("the opt-in confirmation greets the student, lists the commands and explains how to stop", () => {
    expect(welcome()).toBe(
      [
        "Hi! 👋 Welcome to Annapurna Mess. Your WhatsApp is now connected.",
        "",
        "Send any of these:",
        "MENU - see the menu",
        "DUES - check your dues",
        "PASS - get your meal pass (during meal time)",
        "TIMINGS - see meal timings",
        "HELP - see what else you can ask",
        "",
        "Send STOP to stop messages. Meals never depend on WhatsApp.",
      ].join("\n"),
    );
  });

  it("every command the welcome advertises is one the assistant understands", () => {
    const advertised = [...welcome().matchAll(/^([A-Z]+) - /gm)].map((m) => m[1]!);
    expect(advertised).toEqual(["MENU", "DUES", "PASS", "TIMINGS", "HELP"]);
    for (const word of [...advertised, "STOP"]) expect(parseCommand(word).command).toBe(word);
  });

  it("an opt-in confirmation names the mess only: no student, no amount, no history", () => {
    expect(sessionText(OPT_IN as Exclude<OutboundMessage, { kind: "MEAL_PASS" }>)).not.toMatch(/₹|\d|\bowe|balance|your dues (are|is)/i);
  });
});

describe("your tiffin has arrived", () => {
  const LINK = "https://app.example.test/student/open#secret";
  const ARRIVED: OutboundMessage = { kind: "TIFFIN_ARRIVED", to: TO, messName: "Annapurna Mess", mealName: "Lunch", link: LINK };
  it("goes as the approved template with the mess, the meal and the private link", async () => {
    const f = fakeFetch(accepted());
    const p = provider(f.fetch, { templates: { TIFFIN_ARRIVED: "tiffin_arrived_v1" } });
    expect(p.needsOpenWindow?.(ARRIVED)).toBe(false);
    await p.send(ARRIVED, "k");
    expect(JSON.stringify(bodyOf(f.calls[0]!))).toContain(JSON.stringify(["Annapurna Mess", "Lunch", LINK].map((t) => ({ type: "text", text: t }))));
  });
  it("needs an open chat without the template or the link, and says it plainly as text", async () => {
    expect(provider(fakeFetch(accepted()).fetch).needsOpenWindow?.(ARRIVED)).toBe(true);
    expect(provider(fakeFetch(accepted()).fetch, { templates: { TIFFIN_ARRIVED: "t" } }).needsOpenWindow?.({ ...ARRIVED, link: null })).toBe(true);
    expect(sessionText(ARRIVED)).toMatch(/your tiffin has arrived[\s\S]*secret[\s\S]*do not forward/);
    expect(sessionText({ ...ARRIVED, link: null, mealName: null })).toBe("Annapurna Mess: your tiffin has arrived! 🍱");
  });
});
