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
});
