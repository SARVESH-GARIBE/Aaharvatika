import type { ModelTool, ToolChoice, ToolModel } from "../../src/modules/assistant/gemini.client.js";

export type Script = (request: { message: string; tools: readonly ModelTool[] }) => Partial<ToolChoice> | Promise<Partial<ToolChoice>>;

/** A model that does exactly what the test says, and keeps every request it was sent. */
export function fakeModel(script: Script) {
  const requests: Parameters<ToolModel["chooseTools"]>[0][] = [];
  const model: ToolModel = {
    async chooseTools(input) {
      requests.push(structuredClone({ ...input, tools: [...input.tools] }));
      return { calls: [], text: "", inputTokens: 10, outputTokens: 5, ...(await script(input)) };
    },
  };
  return { model, requests };
}

export const call = (name: string, args: unknown = {}) => ({ calls: [{ name, args }] });
