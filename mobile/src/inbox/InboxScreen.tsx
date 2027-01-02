import { PERMISSIONS, WHATSAPP_CHAT_RETENTION_DAYS, WHATSAPP_REPLY_MAX_LENGTH, type WhatsAppChatThreadResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState, type ComponentRef } from "react";
import { BackHandler, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { newClientId } from "../lib/id";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, ErrorState, ListRow, MessChips, Pill, Splash } from "../ui/components";
import { useKeyboardOverlap } from "../ui/keyboard";
import { colors, space } from "../ui/theme";
import { getChat, listChats, sendReply } from "./inbox.api";
import { chatName, describeMessage, messageTime, statusText } from "./view";

/** New messages arrive on their own while the screen is open. */
const REFRESH_MS = 15_000;

export default function InboxScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  // Which chat is open, for which mess (changing mess closes it).
  const [open, setOpen] = useState<{ messId: string; messageId: string } | null>(null);
  const [focused, setFocused] = useState(false);
  const messageId = open?.messId === active.messId ? open.messageId : null;

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  // The phone's Back button returns to the list first.
  useFocusEffect(
    useCallback(() => {
      if (!messageId) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        setOpen(null);
        return true;
      });
      return () => sub.remove();
    }, [messageId]),
  );

  const chats = useQuery({ queryKey: ["mess", active.messId, "whatsapp", "chats"], queryFn: ({ signal }) => listChats(active.messId, signal), refetchInterval: focused ? REFRESH_MS : false });

  if (messageId) return <Conversation key={messageId} messageId={messageId} focused={focused} onClose={() => setOpen(null)} />;
  if (chats.isPending) return <Splash />;
  if (!chats.data) {
    const e = describeError(chats.error);
    return <ErrorState title="Could not load messages" message={e.message} requestId={e.requestId} onRetry={() => void chats.refetch()} />;
  }
  return (
    <ScrollView style={s.page} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={chats.isRefetching} onRefresh={() => void chats.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {chats.data.items.length === 0 ? (
        <EmptyState title="No messages yet" text="What students send to your connected WhatsApp number appears here." />
      ) : (
        <>
          {chats.data.items.map((chat) => (
            <ListRow
              key={chat.phone}
              title={chatName(chat)}
              subtitle={`${chat.lastDirection === "OUT" ? "You: " : ""}${describeMessage(chat.lastType, chat.lastBody)}\n${messageTime(chat.lastAt)}`}
              trailing={chat.studentId ? <Pill text="Student" tone="success" /> : undefined}
              accessibilityLabel={`Open chat with ${chatName(chat)}`}
              onPress={() => setOpen({ messId: active.messId, messageId: chat.id })}
            />
          ))}
          <Body tone="muted">{`Messages are kept for ${WHATSAPP_CHAT_RETENTION_DAYS} days.`}</Body>
        </>
      )}
    </ScrollView>
  );
}

function Conversation({ messageId, focused, onClose }: { messageId: string; focused: boolean; onClose: () => void }) {
  const { active } = useActiveMess();
  const q = useQuery({ queryKey: ["mess", active.messId, "whatsapp", "chats", messageId], queryFn: ({ signal }) => getChat(active.messId, messageId, signal), refetchInterval: focused ? REFRESH_MS : false });
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Keep the reply box above the keyboard: pad by however far the keyboard reaches into this view.
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [bottom, setBottom] = useState(0);
  const { overlap, windowHeight } = useKeyboardOverlap();
  const lift = overlap > 0 ? Math.max(0, bottom - (windowHeight - overlap)) : 0;

  const back = <Button label="All chats" variant="secondary" onPress={onClose} />;
  if (q.isPending) return <Splash />;
  if (!q.data) {
    const e = describeError(q.error);
    return (
      <View style={[s.page, s.content]}>
        <ErrorState title="Could not load this chat" message={e.message} requestId={e.requestId} onRetry={() => void q.refetch()} />
        {back}
      </View>
    );
  }
  const { chat, messages, reply } = q.data;
  return (
    <View ref={frame} style={[s.page, { paddingBottom: lift }]} onLayout={() => frame.current?.measureInWindow?.((_x, y, _w, h) => setBottom(y + h))}>
      <View style={s.header}>
        <View style={{ flex: 1 }}>
          <Text style={s.name} accessibilityRole="header">{chatName(chat)}</Text>
          {chat.name ? <Body tone="muted">{chat.phone}</Body> : null}
        </View>
        {back}
      </View>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={s.content} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {messages.map((m) => (
          <View key={m.id} style={[s.bubble, m.direction === "OUT" ? s.out : s.in]}>
            <Text style={s.text}>{describeMessage(m.type, m.body)}</Text>
            <Text style={[s.meta, m.status === "FAILED" && { color: colors.danger }]}>
              {messageTime(m.receivedAt)}
              {m.direction === "OUT" ? ` · ${statusText(m)}` : ""}
            </Text>
          </View>
        ))}
      </ScrollView>
      {can(active.role, PERMISSIONS.STUDENTS_MANAGE) ? <ReplyBox messId={active.messId} messageId={messageId} reply={reply} /> : null}
    </View>
  );
}

function ReplyBox({ messId, messageId, reply }: { messId: string; messageId: string; reply: WhatsAppChatThreadResponse["reply"] }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  // One id per reply written: trying the same words again after a lost answer cannot send them twice.
  const clientId = useRef(newClientId());
  const send = useMutation({
    mutationFn: (words: string) => sendReply(messId, messageId, { clientId: clientId.current, text: words }),
    onSuccess: (sent) => {
      clientId.current = newClientId();
      // A refused reply stays in the box, to correct or send again.
      if (sent.status !== "FAILED") setText("");
    },
    // Refreshed after a failure too: the reply may have been saved even though the answer was lost.
    onSettled: () => qc.invalidateQueries({ queryKey: ["mess", messId, "whatsapp", "chats"] }),
  });

  if (reply.blocked === "NOT_CONNECTED") return <Card><Body>Connect your WhatsApp number from the website to reply.</Body></Card>;
  if (reply.blocked === "WINDOW_CLOSED") return <Card><Body>WhatsApp allows a reply only within 24 hours of their last message. You can reply when they write again.</Body></Card>;

  return (
    <View style={s.composer}>
      {send.isError ? <Body tone="error">{describeError(send.error).message}</Body> : null}
      <TextInput
        accessibilityLabel="Reply"
        style={s.input}
        multiline
        maxLength={WHATSAPP_REPLY_MAX_LENGTH}
        placeholder="Type a reply…"
        placeholderTextColor={colors.muted}
        value={text}
        onChangeText={(value) => {
          setText(value);
          clientId.current = newClientId();
        }}
      />
      <Button label="Send" onPress={() => send.mutate(text.trim())} busy={send.isPending} disabled={!text.trim()} />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.sm },
  header: { flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.line },
  name: { fontSize: 17, fontWeight: "700", color: colors.charcoal },
  bubble: { maxWidth: "85%", borderRadius: 12, paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1 },
  in: { alignSelf: "flex-start", backgroundColor: colors.surface, borderColor: colors.line },
  out: { alignSelf: "flex-end", backgroundColor: colors.brand50, borderColor: colors.brand100 },
  text: { color: colors.charcoal, fontSize: 15 },
  meta: { color: colors.muted, fontSize: 12, marginTop: 2 },
  composer: { padding: space.md, gap: space.sm, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.line },
  input: { minHeight: 48, maxHeight: 120, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: space.md, paddingVertical: space.sm, color: colors.charcoal, textAlignVertical: "top" },
});
