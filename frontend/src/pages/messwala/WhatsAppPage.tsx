import { PERMISSIONS, type WhatsAppMessageKind, type WhatsAppMessageStatus, type WhatsAppMessageView, type WhatsAppMessagesResponse } from "@aaharvatika/shared";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { AlertIcon, CheckIcon, ChatIcon, ClockIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { Avatar, BillingHeader, FilterTile, groupHeader, Panel, Pill, SearchPill, Segmented, TileRow, type PillTone } from "../../features/billing/look";
import { useStudentCount } from "../../features/students/students.queries";
import { ConnectionCard } from "../../features/whatsapp/ConnectionCard";
import { KIND, reasonText, STATUS } from "../../features/whatsapp/labels";
import { OwnerLinkCard } from "../../features/whatsapp/OwnerLinkCard";
import { useWhatsAppMessages } from "../../features/whatsapp/whatsapp.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

type Tile = "all" | "ok" | "wait" | "fail";
type KindFilter = "all" | "pass" | "notice" | "reply";

const KIND_GROUPS: Record<Exclude<KindFilter, "all">, WhatsAppMessageKind[]> = {
  pass: ["MEAL_PASS", "PASS_UNAVAILABLE"],
  notice: ["SHORTAGE_NOTICE"],
  reply: ["STUDENT_INFO", "OPT_IN_CONFIRMED", "COLLECTION_CONFIRMED"],
};

const STATUS_PILL: Record<WhatsAppMessageStatus, PillTone> = { QUEUED: "amber", SENDING: "amber", SENT: "stone", DELIVERED: "blue", READ: "blue", FAILED: "due", CANCELLED: "stone" };

/** Messwala only: WhatsApp delivery across the mess (W2). No phone numbers of students, no message text, no passes. */
export function WhatsAppPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_VIEW)) return <Alert tone="info">Your role cannot see WhatsApp delivery.</Alert>;
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        WhatsApp is available once this mess is active.
      </Alert>
    );
  }
  return <Delivery messId={membership.messId} canManage={can(membership.role, PERMISSIONS.STUDENTS_MANAGE)} />;
}

function Delivery({ messId, canManage }: { messId: string; canManage: boolean }) {
  const [tile, setTile] = useState<Tile>("all");
  const [kind, setKind] = useState<KindFilter>("all");
  const [search, setSearch] = useState("");
  // "Delivered or read" is two statuses on the server: read both and merge them.
  const main = useWhatsAppMessages(messId, tile === "all" ? undefined : tile === "wait" ? "QUEUED" : tile === "fail" ? "problems" : "DELIVERED");
  const read = useWhatsAppMessages(messId, "READ", tile === "ok");
  const problems = useWhatsAppMessages(messId, "problems");
  const pick = (t: Tile) => setTile((now) => (now === t && t !== "all" ? "all" : t));

  const messages = useMemo(() => {
    if (!main.data) return [];
    const all = tile === "ok" ? [...main.data.messages, ...(read.data?.messages ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : main.data.messages;
    const q = search.trim().toLowerCase();
    return all.filter((m) => (kind === "all" || KIND_GROUPS[kind].includes(m.kind)) && (!q || m.studentName.toLowerCase().includes(q)));
  }, [main.data, read.data, tile, kind, search]);

  const summary = main.data?.summary;
  const total = summary ? Object.values(summary).reduce((a, b) => a + b, 0) : undefined;
  const titles: Record<Tile, string> = { all: "Messages", ok: "Delivered or read", wait: "Waiting to send", fail: "Failed or not sent" };

  return (
    <div className="space-y-6">
      <BillingHeader title="WhatsApp" description="Meal passes, replies and notices your mess sends to students. Message text and students' numbers stay hidden here." />

      <div className={`grid gap-4 ${canManage ? "lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]" : ""}`}>
        {canManage ? <ConnectionCard messId={messId} /> : null}
        <OwnerLinkCard />
      </div>

      {main.isPending ? (
        <ListSkeleton label="Loading WhatsApp messages…" rows={3} />
      ) : main.isError ? (
        <>
          <Alert tone="error">{describeError(main.error).message}</Alert>
          <Button onClick={() => void main.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          {!main.data.deliveryEnabled ? (
            <Alert tone="warning" title="WhatsApp is not connected">
              No WhatsApp number is connected for this mess, so messages wait in the queue and nothing reaches students.
            </Alert>
          ) : null}

          <TileRow label="Last 7 days">
            <FilterTile label="All messages" value={total} hint="Last 7 days" icon={ChatIcon} tone="stone" picked={tile === "all"} onPick={() => pick("all")} />
            <FilterTile
              label="Delivered or read"
              value={summary ? summary.DELIVERED + summary.READ : undefined}
              hint={summary && total ? `${Math.round(((summary.DELIVERED + summary.READ) / total) * 100)}% of what went out` : "Last 7 days"}
              icon={CheckIcon}
              tone="blue"
              picked={tile === "ok"}
              onPick={() => pick("ok")}
            />
            <FilterTile label="Waiting to send" value={summary?.QUEUED} hint={summary?.SENDING ? `${summary.SENDING} sending now` : "In the queue"} icon={ClockIcon} tone="amber" picked={tile === "wait"} onPick={() => pick("wait")} />
            <FilterTile label="Failed or not sent" value={summary ? summary.FAILED + summary.CANCELLED : undefined} hint="Last 7 days" icon={AlertIcon} tone="brand" picked={tile === "fail"} onPick={() => pick("fail")} />
          </TileRow>

          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(19rem,1fr)]">
            <Panel
              title={titles[tile]}
              bodyClass=""
              actions={
                <Segmented<KindFilter>
                  label="Kind"
                  size="sm"
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: "all", label: "All kinds" },
                    { value: "pass", label: "Meal passes" },
                    { value: "notice", label: "Notices" },
                    { value: "reply", label: "Replies" },
                  ]}
                />
              }
            >
              <div className="px-5 pb-4">
                <SearchPill label="Search student" value={search} onChange={setSearch} placeholder="Search student" />
              </div>
              <MessageDays messages={messages} loadingMore={tile === "ok" && read.isPending} />
            </Panel>

            <aside className="space-y-5">
              <OnWhatsApp messId={messId} />
              {summary ? <ByStatus summary={summary} /> : null}
              <TellInPerson messages={problems.data?.messages ?? []} />
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA");
function dayLabel(key: string) {
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (key === today.toLocaleDateString("en-CA")) return "Today";
  if (key === yesterday.toLocaleDateString("en-CA")) return "Yesterday";
  return new Date(`${key}T12:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

function MessageDays({ messages, loadingMore }: { messages: WhatsAppMessageView[]; loadingMore: boolean }) {
  if (messages.length === 0) return <p className="border-t border-[#f3ece2] px-5 py-10 text-center text-sm text-[#6b6158]">{loadingMore ? "Loading…" : "No WhatsApp messages match."}</p>;
  const days: Array<{ key: string; rows: WhatsAppMessageView[] }> = [];
  for (const m of messages) {
    const key = dayKey(m.createdAt);
    const last = days.at(-1);
    if (last?.key === key) last.rows.push(m);
    else days.push({ key, rows: [m] });
  }
  return (
    <div className="overflow-hidden rounded-b-3xl border-t border-[#f3ece2]">
      {days.map((d) => (
        <div key={d.key}>
          <h3 className={groupHeader}>{dayLabel(d.key)}</h3>
          <ul aria-label={`WhatsApp messages, ${dayLabel(d.key)}`} className="divide-y divide-[#f3ece2]">
            {d.rows.map((m) => (
              <MessageRow key={m.id} m={m} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function MessageRow({ m }: { m: WhatsAppMessageView }) {
  const status = STATUS[m.status];
  const why = reasonText(m.status === "FAILED" ? m.lastError : m.status === "CANCELLED" || m.kind === "PASS_UNAVAILABLE" ? m.detail : null);
  const when = m.readAt ?? m.deliveredAt ?? m.sentAt ?? m.failedAt ?? m.cancelledAt ?? m.createdAt;
  const note = why
    ? m.status === "FAILED"
      ? `Failed: ${why}.`
      : m.kind === "PASS_UNAVAILABLE"
        ? `Reason: ${why}.`
        : `Not sent: ${why}.`
    : m.status === "QUEUED" && m.attempts > 0
      ? `Retrying (${m.attempts} attempt${m.attempts === 1 ? "" : "s"} so far).`
      : null;
  return (
    <li className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-5 py-3 transition-colors hover:bg-cream/60">
      <Avatar id={m.memberId} name={m.studentName} />
      <div className="min-w-0 flex-[1_1_12rem]">
        <p className="truncate text-[0.9375rem] font-semibold text-charcoal">{m.studentName}</p>
        <p className="mt-0.5 text-[0.8125rem] text-[#6b6158]">
          <span className="font-medium text-charcoal">{KIND[m.kind]}</span>
          {m.mealName && m.date ? ` · ${m.mealName}` : ""} · <time dateTime={when}>{timeOf(when)}</time>
        </p>
      </div>
      <div className="flex flex-col items-end gap-1 text-right">
        <Pill tone={STATUS_PILL[m.status]}>{status.label}</Pill>
        {note ? <span className="max-w-72 text-xs text-[#6b6158]">{note}</span> : null}
      </div>
    </li>
  );
}

function OnWhatsApp({ messId }: { messId: string }) {
  const { membership } = useMess();
  const yes = useStudentCount(messId, { status: "active", whatsapp: "confirmed" });
  const no = useStudentCount(messId, { status: "active", whatsapp: "unconfirmed" });
  const all = yes.data !== undefined && no.data !== undefined ? yes.data + no.data : undefined;
  return (
    <Panel title="Students on WhatsApp">
      {all === undefined ? (
        <p className="text-sm text-[#6b6158]">{yes.isError || no.isError ? "Could not load the counts." : "Loading…"}</p>
      ) : (
        <div className="space-y-3.5">
          <p className="text-[0.8125rem] text-[#6b6158]">{`${yes.data} of ${all} active students get messages`}</p>
          {all > 0 ? (
            <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
              {yes.data ? <span className="bg-[#3b4a7a]" style={{ flex: yes.data }} /> : null}
              {no.data ? <span className="bg-[#e6ddd1]" style={{ flex: no.data }} /> : null}
            </div>
          ) : null}
          <ul className="space-y-2 text-sm">
            <li className="flex items-center gap-2.5">
              <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-[#3b4a7a]" />
              <span className="flex-1">Opted in</span>
              <strong className="tabular-nums">{yes.data}</strong>
            </li>
            <li className="flex items-center gap-2.5">
              <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-[#e6ddd1]" />
              <span className="flex-1">Not opted in yet</span>
              <strong className="tabular-nums">{no.data}</strong>
            </li>
          </ul>
          {no.data ? (
            <Link to={`/m/${membership.messId}/students?whatsapp=unconfirmed`} className="inline-block text-[0.8125rem] font-semibold text-brand-700 hover:underline">
              See who isn't opted in →
            </Link>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

const STATUS_ROWS: Array<{ label: string; of: WhatsAppMessageStatus[]; bar: string }> = [
  { label: "Read", of: ["READ"], bar: "bg-[#3b4a7a]" },
  { label: "Delivered", of: ["DELIVERED"], bar: "bg-[#7d89b3]" },
  { label: "Sent, not yet confirmed", of: ["SENT", "SENDING"], bar: "bg-[#5b4636]" },
  { label: "Waiting to send", of: ["QUEUED"], bar: "bg-[#d9a441]" },
  { label: "Failed", of: ["FAILED"], bar: "bg-brand-600" },
  { label: "Not sent", of: ["CANCELLED"], bar: "bg-[#b8ac9e]" },
];

function ByStatus({ summary }: { summary: WhatsAppMessagesResponse["summary"] }) {
  const rows = STATUS_ROWS.map((r) => ({ ...r, n: r.of.reduce((a, s) => a + summary[s], 0) }));
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <Panel title="Last 7 days by status">
      <dl aria-label="Messages by status, last 7 days" className="space-y-3">
        {rows.map((r) => (
          <div key={r.label} className="space-y-1.5">
            <div className="flex justify-between text-sm">
              <dt>{r.label}</dt>
              <dd className="font-semibold tabular-nums">{r.n}</dd>
            </div>
            <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-[#f3ece2]">
              <div className={`h-full rounded-full ${r.bar}`} style={{ width: `${(r.n / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function TellInPerson({ messages }: { messages: WhatsAppMessageView[] }) {
  const names = [...new Set(messages.filter((m) => m.status === "FAILED").map((m) => m.studentName))];
  if (names.length === 0) return null;
  const shown = names.slice(0, 8);
  return (
    <section aria-label="Tell in person" className="space-y-2 rounded-3xl bg-brand-50 px-5 py-5">
      <h2 className="font-display text-xl font-semibold text-brand-700">{`${names.length} ${names.length === 1 ? "student" : "students"} didn't get a message`}</h2>
      <p className="text-sm leading-relaxed text-[#5b524a]">
        {`WhatsApp could not deliver to them. Tell them at the counter: ${shown.join(", ")}${names.length > shown.length ? ` and ${names.length - shown.length} more` : ""}.`}
      </p>
    </section>
  );
}
