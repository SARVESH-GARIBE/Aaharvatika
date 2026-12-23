import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiModel } from "../../src/modules/assistant/gemini.client.js";

/** The REST client against a stubbed fetch: never calls Google. */
const KEY = "test-key-0123456789abcdef";
const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
afterEach(() => vi.unstubAllGlobals());
const model = () => createGeminiModel({ apiKey: KEY, model: "gemini-3.5-flash-lite" });
const input = { system: "rules", messages: [{ role: "user" as const, text: "hiee" }] };

describe("Gemini client", () => {
  it("sends the key only as a header, and reads text (skipping thoughts) and token counts", async () => {
    const fetch = reply({ candidates: [{ content: { parts: [{ text: "plan…", thought: true }, { text: "Hello! " }, { text: "How can I help?" }] } }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 } });
    vi.stubGlobal("fetch", fetch);
    expect(await model().generate(input)).toEqual({ text: "Hello! How can I help?", inputTokens: 12, outputTokens: 5 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(JSON.parse(String(init.body)).contents).toEqual([{ role: "user", parts: [{ text: "hiee" }] }]);
  });

  it("fails with the status or finish reason, never the key or body", async () => {
    vi.stubGlobal("fetch", reply({ error: { message: `bad key ${KEY}` } }, 403));
    await expect(model().generate(input)).rejects.toThrow(/^Gemini request failed with status 403$/);
    vi.stubGlobal("fetch", reply({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }));
    await expect(model().generate(input)).rejects.toThrow("Gemini returned no text (finishReason MAX_TOKENS)");
  });

  it("declares functions, returns what was asked for, and sends history as messages and function names only", async () => {
    const fetch = reply({ candidates: [{ content: { parts: [{ functionCall: { name: "my_menu", args: { day: "today" } }, thoughtSignature: "sig" }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 3 } });
    vi.stubGlobal("fetch", fetch);
    const tools = [{ name: "my_menu", description: "Menu.", parameters: { type: "object", properties: { day: { type: "string" } } } }];
    expect(await model().chooseTools({ system: "rules", history: [{ message: "hi", tools: ["reply_greeting"] }], message: "lunch?", tools })).toEqual({ calls: [{ name: "my_menu", args: { day: "today" } }], text: "", inputTokens: 20, outputTokens: 3 });
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.contents).toEqual([
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ text: "(handled with: reply_greeting)" }] },
      { role: "user", parts: [{ text: "lunch?" }] },
    ]);
    expect(body.tools).toEqual([{ functionDeclarations: tools }]);
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY" } });
  });

  it("treats a malformed function call as a failure", async () => {
    vi.stubGlobal("fetch", reply({ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL", content: { parts: [] } }] }));
    await expect(model().chooseTools({ system: "rules", message: "x", tools: [] })).rejects.toThrow("finishReason MALFORMED_FUNCTION_CALL");
  });
});
