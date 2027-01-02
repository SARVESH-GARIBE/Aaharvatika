import { PERMISSIONS, WHATSAPP_CHAT_RETENTION_DAYS, WHATSAPP_REPLY_MAX_LENGTH, type WhatsAppChatMessageView, type WhatsAppChatSummary, type WhatsAppChatThreadResponse } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { textareaClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { useWhatsAppChat, useWhatsAppChats, useWhatsAppReply } from "../../features/whatsapp/whatsapp.queries";
import { describeError } from "../../lib/errors";
import { formatDateTime, formatPhone } from "../../lib/format";
import { useMess } from "../../routes/mess-context";

/** What to show for a message that is not text (the file itself is not kept). */
const KINDS: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice note", document: "Document", sticker: "Sticker", location: "Location", contacts: "Contact" };

function describe(type: string, body: string): string {
  if (type === "text" || type === "button" || type === "interactive") return body;
  const kind = KINDS[type] ?? "Unsupported message";
  return body ? `${kind}: ${body}` : kind;
}

const nameOf = (chat: WhatsAppChatSummary) => chat.name ?? formatPhone(chat.phone);

const STATUS: Record<string, string> = { SENDING: "Sending…", SENT: "Sent", DELIVERED: "Delivered", READ: "Read", FAILED: "Not sent", UNKNOWN: "May not have been sent" };
const REASONS: Record<string, string> = {
  INVALID_RECIPIENT: "WhatsApp cannot send to this number",
  OUTSIDE_SESSION_WINDOW: "more than 24 hours since their last message",
  PROVIDER_AUTH_FAILED: "reconnect your WhatsApp number",
  PROVIDER_RATE_LIMITED: "too many messages, try again shortly",
};
const statusText = (m: WhatsAppChatMessageView) => {
  const label = STATUS[m.status ?? ""];
  const reason = m.status === "FAILED" ? REASONS[m.errorCode ?? ""] : undefined;
  return reason ? `${label}: ${reason}` : label;
};

/** Messwala only: what people sent to the mess's WhatsApp number, and replies to them. */
export function InboxPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_VIEW)) return <Alert tone="info">Your role cannot see WhatsApp messages.</Alert>;
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        WhatsApp is available once this mess is active.
      </Alert>
    );
  }
  return <Inbox messId={membership.messId} />;
}

function Inbox({ messId }: { messId: string }) {
  const [selected, setSelected] = useState<string | null>(null);
  const chats = useWhatsAppChats(messId);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="People" title="Inbox" description={`Messages to your mess's WhatsApp number and everything sent back, including automatic replies. Kept for ${WHATSAPP_CHAT_RETENTION_DAYS} days.`} />
      {chats.isPending ? (
        <ListSkeleton label="Loading messages…" rows={3} />
      ) : !chats.data ? (
        <>
          <Alert tone="error">{describeError(chats.error).message}</Alert>
          <Button onClick={() => void chats.refetch()}>Try again</Button>
        </>
      ) : chats.data.items.length === 0 ? (
        <EmptyState title="No messages yet">What students send to your connected WhatsApp number appears here.</EmptyState>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[20rem_1fr]">
          <ChatList items={chats.data.items} selected={selected} onSelect={setSelected} />
          {selected ? (
            <Conversation messId={messId} messageId={selected} onClose={() => setSelected(null)} />
          ) : (
            <p className="hidden rounded-xl border border-line bg-white px-6 py-8 text-center text-sm text-slate-500 lg:block">Choose a person to read their messages.</p>
          )}
        </div>
      )}
    </div>
  );
}

function ChatList({ items, selected, onSelect }: { items: WhatsAppChatSummary[]; selected: string | null; onSelect: (messageId: string) => void }) {
  // A new message changes a chat's id, so the open one is remembered by its phone number.
  const [openPhone, setOpenPhone] = useState<string | null>(null);
  return (
    <ul aria-label="Chats" className={`divide-y divide-line overflow-hidden rounded-xl border border-line bg-white ${selected ? "hidden lg:block" : ""}`}>
      {items.map((chat) => {
        const open = selected !== null && chat.phone === openPhone;
        return (
          <li key={chat.phone}>
            <button
              type="button"
              aria-current={open}
              onClick={() => {
                setOpenPhone(chat.phone);
                onSelect(chat.id);
              }}
              className={`block w-full px-4 py-3 text-left ${open ? "bg-brand-50" : "hover:bg-cream"}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-charcoal">{nameOf(chat)}</span>
                {chat.studentId ? <Badge tone="success">Student</Badge> : null}
              </span>
              <span className="block truncate text-sm text-slate-600">
                {chat.lastDirection === "OUT" ? "You: " : ""}
                {describe(chat.lastType, chat.lastBody)}
              </span>
              <span className="block text-xs text-slate-500">{formatDateTime(chat.lastAt)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Conversation({ messId, messageId, onClose }: { messId: string; messageId: string; onClose: () => void }) {
  const q = useWhatsAppChat(messId, messageId);
  const { membership } = useMess();
  const back = (
    <Button variant="secondary" className="lg:hidden" onClick={onClose}>
      All chats
    </Button>
  );
  if (q.isPending) return <ListSkeleton label="Loading conversation…" rows={3} />;
  if (!q.data) {
    return (
      <div className="space-y-3">
        <Alert tone="error">{describeError(q.error).message}</Alert>
        {back}
      </div>
    );
  }
  const { chat, messages, reply } = q.data;
  return (
    <Section title={nameOf(chat)} actions={back}>
      {chat.name ? <p className="-mt-2 mb-3 text-sm text-slate-500">{formatPhone(chat.phone)}</p> : null}
      <ol aria-label="Conversation" className="space-y-2">
        {messages.map((m) => (
          <li key={m.id} className={`w-fit max-w-[85%] rounded-lg px-3 py-2 ${m.direction === "OUT" ? "ml-auto bg-brand-50" : "bg-canvas"}`}>
            <p className="text-sm break-words whitespace-pre-wrap">{describe(m.type, m.body)}</p>
            <p className={`mt-0.5 text-xs ${m.status === "FAILED" ? "text-red-700" : "text-slate-500"}`}>
              {formatDateTime(m.receivedAt)}
              {m.direction === "OUT" ? ` · ${statusText(m)}` : ""}
            </p>
          </li>
        ))}
      </ol>
      {can(membership.role, PERMISSIONS.STUDENTS_MANAGE) ? <ReplyBox key={chat.phone} messId={messId} messageId={messageId} reply={reply} /> : null}
    </Section>
  );
}

function ReplyBox({ messId, messageId, reply }: { messId: string; messageId: string; reply: WhatsAppChatThreadResponse["reply"] }) {
  const send = useWhatsAppReply(messId, messageId);
  const [text, setText] = useState("");
  // One id per reply written: trying the same words again after a lost answer cannot send them twice.
  const [clientId, setClientId] = useState(() => crypto.randomUUID());

  if (reply.blocked === "NOT_CONNECTED") return <Alert tone="warning">Connect your WhatsApp number to reply.</Alert>;
  if (reply.blocked === "WINDOW_CLOSED") return <Alert tone="info">WhatsApp allows a reply only within 24 hours of their last message. You can reply when they write again.</Alert>;

  function submit() {
    const words = text.trim();
    if (!words || send.isPending) return;
    send.mutate(
      { clientId, text: words },
      {
        onSuccess: (sent) => {
          setClientId(crypto.randomUUID());
          // A refused reply stays in the box, to correct or send again.
          if (sent.status !== "FAILED") setText("");
        },
      },
    );
  }

  return (
    <form
      className="mt-4 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        aria-label="Reply"
        className={textareaClass}
        rows={2}
        maxLength={WHATSAPP_REPLY_MAX_LENGTH}
        placeholder="Type a reply…"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setClientId(crypto.randomUUID());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {send.isError ? <Alert tone="error">{describeError(send.error).message}</Alert> : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={send.isPending} disabled={!text.trim()}>
          Send
        </Button>
      </div>
    </form>
  );
}
