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

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

/**
 * Google Gemini over its REST API (no SDK). The key stays on the server, is sent only as the
 * `x-goog-api-key` header and is never logged or returned. Errors carry no response body.
 */
export function createGeminiModel(options: { apiKey: string; model: string; timeoutMs?: number }): AssistantModel {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;
  return {
    async generate({ system, messages, image, maxOutputTokens, temperature, json }) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m, i) => ({
            role: m.role,
            parts: [...(image && i === messages.length - 1 ? [{ inlineData: { mimeType: image.mimeType, data: image.data.toString("base64") } }] : []), { text: m.text }],
          })),
          generationConfig: { temperature: temperature ?? 0.2, maxOutputTokens: maxOutputTokens ?? 600, ...(json ? { responseMimeType: "application/json" } : {}) },
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? (image ? 30_000 : 20_000)),
      });
      if (!response.ok) throw new Error(`Gemini request failed with status ${response.status}`);
      const data = (await response.json()) as GeminiResponse;
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
      if (!text) throw new Error(`Gemini returned no text (finishReason ${candidate?.finishReason ?? "none"})`);
      return {
        text,
        inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      };
    },
  };
}
