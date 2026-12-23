import type { AssistantMessage } from "@aaharvatika/shared";

export interface ModelReply { text: string; inputTokens: number; outputTokens: number }

export interface ModelRequest {
  system: string;
  messages: readonly AssistantMessage[];
  /** A picture sent with the last message. */
  image?: { mimeType: string; data: Buffer };
  maxOutputTokens?: number;
  temperature?: number;
  /** Ask for a JSON reply. */
  json?: boolean;
}

/** The language model behind the assistant. Injected, so tests use a fake and never call Google. */
export interface AssistantModel {
  generate(input: ModelRequest): Promise<ModelReply>;
}

/** A function the model may ask for. `parameters` is a small JSON-schema object; omitted for no arguments. */
export interface ModelTool {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface ToolChoice {
  /** What the model asked for. Untrusted: the caller checks the names and arguments. */
  calls: { name: string; args: unknown }[];
  /** What it said in words instead. Untrusted. */
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * One request, one answer. There is deliberately no way to send a function's result back: what the tools return
 * never leaves this server.
 */
export interface ToolModel {
  chooseTools(input: { system: string; history?: readonly PastExchange[]; message: string; tools: readonly ModelTool[] }): Promise<ToolChoice>;
}

/** An earlier message from the same person and the functions chosen for it. Never what those functions returned. */
export interface PastExchange {
  message: string;
  tools: readonly string[];
}

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean; functionCall?: { name?: unknown; args?: unknown } }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

/**
 * Google Gemini over its REST API (no SDK). The key stays on the server, is sent only as the
 * `x-goog-api-key` header and is never logged or returned. Errors carry no response body.
 */
export function createGeminiModel(options: { apiKey: string; model: string; timeoutMs?: number }): AssistantModel & ToolModel {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;

  async function call(body: Record<string, unknown>, timeoutMs?: number) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? timeoutMs ?? 20_000),
    });
    if (!response.ok) throw new Error(`Gemini request failed with status ${response.status}`);
    const data = (await response.json()) as GeminiResponse;
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    return {
      parts,
      finishReason: candidate?.finishReason ?? "none",
      text: parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim(),
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }

  return {
    async generate({ system, messages, image, maxOutputTokens, temperature, json }) {
      const { text, finishReason, inputTokens, outputTokens } = await call(
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m, i) => ({
            role: m.role,
            parts: [...(image && i === messages.length - 1 ? [{ inlineData: { mimeType: image.mimeType, data: image.data.toString("base64") } }] : []), { text: m.text }],
          })),
          generationConfig: { temperature: temperature ?? 0.2, maxOutputTokens: maxOutputTokens ?? 600, ...(json ? { responseMimeType: "application/json" } : {}) },
        },
        image ? 30_000 : 20_000,
      );
      if (!text) throw new Error(`Gemini returned no text (finishReason ${finishReason})`);
      return { text, inputTokens, outputTokens };
    },

    async chooseTools({ system, history = [], message, tools }) {
      const { parts, text, finishReason, inputTokens, outputTokens } = await call({
        systemInstruction: { parts: [{ text: system }] },
        contents: [
          ...history.flatMap((h) => [
            { role: "user", parts: [{ text: h.message }] },
            { role: "model", parts: [{ text: `(handled with: ${h.tools.join(", ") || "none"})` }] },
          ]),
          { role: "user", parts: [{ text: message }] },
        ],
        ...(tools.length > 0 ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: "ANY" } } } : {}),
        generationConfig: { temperature: 0.2, maxOutputTokens: 600 },
      });
      const calls = parts.flatMap((p) => (typeof p.functionCall?.name === "string" ? [{ name: p.functionCall.name, args: p.functionCall.args }] : []));
      if (calls.length === 0 && !text) throw new Error(`Gemini returned nothing usable (finishReason ${finishReason})`);
      return { calls, text, inputTokens, outputTokens };
    },
  };
}
