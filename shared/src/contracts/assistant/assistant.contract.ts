import { z } from "zod";

/** One chat turn. The conversation lives only in the browser; the server stores usage counts, never text. */
export const assistantMessageSchema = z.object({
  role: z.enum(["user", "model"]),
  text: z.string().trim().min(1).max(1000),
});

export const assistantChatRequestSchema = z.object({
  messages: z
    .array(assistantMessageSchema)
    .min(1)
    .max(10)
    .refine((list) => list.at(-1)?.role === "user", { message: "The last message must be from the user" }),
});

export type AssistantMessage = z.infer<typeof assistantMessageSchema>;
export type AssistantChatRequest = z.infer<typeof assistantChatRequestSchema>;
export interface AssistantChatResponse { reply: string }
export interface AssistantStatusResponse { enabled: boolean }
