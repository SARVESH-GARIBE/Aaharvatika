import type { AssistantChatResponse, AssistantMessage, AssistantStatusResponse } from "@aaharvatika/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpIcon, ChatIcon, CloseIcon } from "../../components/ui/icons";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** "kitchen" uses the kitchen path (no mess id is ever sent); otherwise the messwala's mess id. */
const pathOf = (scope: string) => (scope === "kitchen" ? "/kitchen/assistant" : `/messes/${encodeURIComponent(scope)}/assistant`);
const MAX_HISTORY = 10;

/** Small floating help chat. The conversation lives only here, in memory; the server keeps usage counts only. */
export function AssistantWidget({ scope }: { scope: string }) {
  const status = useQuery({ queryKey: ["assistant", scope], queryFn: () => api<AssistantStatusResponse>(pathOf(scope)), staleTime: Infinity, retry: false });
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const send = useMutation({
    mutationFn: (history: AssistantMessage[]) => api<AssistantChatResponse>(pathOf(scope), { method: "POST", body: { messages: history } }),
    onSuccess: (data) => setMessages((m) => [...m, { role: "model", text: data.reply }]),
  });

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, send.isPending]);

  if (!status.data?.enabled) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const question = text.trim().slice(0, 1000);
    if (!question || send.isPending) return;
    const next = [...messages, { role: "user" as const, text: question }];
    setMessages(next);
    setText("");
    const recent = next.slice(-MAX_HISTORY);
    send.mutate(recent[0]?.role === "model" ? recent.slice(1) : recent);
  };

  return (
    <div className="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2">
      {open ? (
        <section aria-label="Aaharvatika Assistant" className="flex h-[min(28rem,calc(100vh-6rem))] w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-xl">
          <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-semibold">Aaharvatika Assistant</h2>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close assistant" className="ml-auto grid size-8 place-items-center rounded-full text-ink-muted hover:bg-canvas">
              <CloseIcon className="size-4" />
            </button>
          </header>
          <div ref={list} className="flex-1 space-y-2 overflow-y-auto px-3 py-3 text-sm" aria-live="polite">
            {messages.length === 0 ? <p className="text-ink-muted">Ask how to use Aaharvatika, or about meals and running your mess.</p> : null}
            {messages.map((m, i) => (
              <p key={i} className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 ${m.role === "user" ? "ml-auto bg-brand-600 text-white" : "bg-canvas"}`}>
                {m.text}
              </p>
            ))}
            {send.isPending ? <p className="text-ink-muted">Thinking…</p> : null}
            {send.isError ? <p role="alert" className="text-red-700">{describeError(send.error).message}</p> : null}
          </div>
          <form onSubmit={submit} className="flex items-center gap-2 border-t border-line p-2">
            <input
              aria-label="Message"
              value={text}
              maxLength={1000}
              onChange={(e) => setText(e.target.value)}
              placeholder="Type a question"
              className="min-h-10 flex-1 rounded-full border border-line px-4 text-sm outline-none focus:border-brand-500"
            />
            <button type="submit" aria-label="Send" disabled={!text.trim() || send.isPending} className="grid size-10 place-items-center rounded-full bg-brand-600 text-white disabled:opacity-40">
              <ArrowUpIcon className="size-4" />
            </button>
          </form>
        </section>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? "Close assistant" : "Open assistant"}
        aria-expanded={open}
        className="grid size-12 place-items-center rounded-full bg-brand-600 text-white shadow-lg transition-colors hover:bg-brand-700"
      >
        {open ? <CloseIcon className="size-5" /> : <ChatIcon className="size-5" />}
      </button>
    </div>
  );
}
