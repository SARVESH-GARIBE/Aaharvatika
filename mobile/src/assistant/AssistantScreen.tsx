import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { AssistantChatResponse, AssistantMessage, AssistantStatusResponse } from "@aaharvatika/shared";
import { api } from "../api/client";
import { describeError } from "../lib/errors";
import { Body, Button, Field } from "../ui/components";
import { Page } from "../ui/layout";
import { colors, space } from "../ui/theme";

const MAX_HISTORY = 10;

/** Help chat. The conversation lives only here, in memory. `scope` is the mess id, or "kitchen". */
export function Assistant({ scope }: { scope: string }) {
  const path = scope === "kitchen" ? "/kitchen/assistant" : `/messes/${encodeURIComponent(scope)}/assistant`;
  const status = useQuery({ queryKey: ["assistant", scope], queryFn: () => api<AssistantStatusResponse>(path), retry: false });
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (history: AssistantMessage[]) => api<AssistantChatResponse>(path, { method: "POST", body: { messages: history }, timeoutMs: 60_000 }),
    onSuccess: (data) => setMessages((m) => [...m, { role: "model", text: data.reply }]),
  });

  function submit() {
    const question = text.trim().slice(0, 1000);
    if (!question || send.isPending) return;
    const next = [...messages, { role: "user" as const, text: question }];
    setMessages(next);
    setText("");
    const recent = next.slice(-MAX_HISTORY);
    send.mutate(recent[0]?.role === "model" ? recent.slice(1) : recent);
  }

  if (status.data && !status.data.enabled) {
    return (
      <Page>
        <Body tone="muted">The assistant is not switched on for this server.</Body>
      </Page>
    );
  }
  return (
    <Page>
      {status.isError ? <Body tone="error">{describeError(status.error).message}</Body> : null}
      {messages.length === 0 ? <Body tone="muted">Ask how to use Aaharvatika, or about meals and running your mess.</Body> : null}
      {messages.map((m, i) => (
        <View key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%", backgroundColor: m.role === "user" ? colors.brand600 : colors.surface, borderRadius: 14, padding: space.md }}>
          <Text selectable style={{ color: m.role === "user" ? "#fff" : colors.charcoal }}>{m.text}</Text>
        </View>
      ))}
      {send.isPending ? <Body tone="muted">Thinking…</Body> : null}
      {send.isError ? <Body tone="error">{describeError(send.error).message}</Body> : null}
      <Field label="Message" value={text} onChangeText={setText} maxLength={1000} multiline />
      <Button label="Send" onPress={submit} disabled={!text.trim()} busy={send.isPending} />
    </Page>
  );
}
