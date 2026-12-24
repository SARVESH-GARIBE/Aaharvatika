import type { FeeReminderBlock, FeeReminderDelivery, FeeReminderItem, FeeReminderQuery, FeeReminderStatus } from "@aaharvatika/shared";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Modal } from "../../components/ui/Modal";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, inputClass, labelClass } from "../../components/ui/styles";
import { formatPaise } from "../../features/billing/money";
import { BillingGate, Failed } from "../../features/billing/ui";
import { useI18n, useT, type MessageKey } from "../../i18n";
import { useFeeReminders, useReminderStatus, useSendFeeReminders } from "../../features/fee-reminders/fee-reminders.queries";

const STATUS_LABEL: Record<FeeReminderStatus, [MessageKey, BadgeTone]> = { UNPAID: ["fees.unpaid", "danger"], PARTIALLY_PAID: ["fees.partlyPaid", "warning"], OVERDUE: ["fees.overdue", "danger"] };
const DELIVERY_LABEL: Record<FeeReminderDelivery, [MessageKey, BadgeTone]> = {
  QUEUED: ["fees.delivery.QUEUED", "neutral"],
  SENDING: ["fees.delivery.SENDING", "neutral"],
  SENT: ["fees.delivery.SENT", "info"],
  DELIVERED: ["fees.delivery.DELIVERED", "success"],
  READ: ["fees.delivery.READ", "success"],
  FAILED: ["fees.delivery.FAILED", "danger"],
  UNSUPPORTED: ["fees.delivery.UNSUPPORTED", "warning"],
};
const BLOCK_KEY: Record<FeeReminderBlock, MessageKey> = {
  NOT_CONNECTED: "fees.block.NOT_CONNECTED",
  NO_PHONE: "fees.block.NO_PHONE",
  NO_CONSENT: "fees.block.NO_CONSENT",
  OPTED_OUT: "fees.block.OPTED_OUT",
  INACTIVE: "fees.block.INACTIVE",
};
const LOCALE = { en: "en-IN", mr: "mr-IN", hi: "hi-IN" } as const;
const monthName = (m: string, lang: keyof typeof LOCALE) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(LOCALE[lang], { timeZone: "UTC", month: "long", year: "numeric" });
const dayLabel = (d: string, lang: keyof typeof LOCALE) => new Date(`${d}T00:00:00Z`).toLocaleDateString(LOCALE[lang], { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

export function FeesPage() {
  return <BillingGate>{({ messId, mayManage }) => <Fees messId={messId} mayManage={mayManage} />}</BillingGate>;
}

function Fees({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const t = useT();
  const { language } = useI18n();
  const [params, setParams] = useSearchParams();
  const [minRupees, setMinRupees] = useState("");
  const query: FeeReminderQuery = {
    ...(params.get("month") ? { month: params.get("month") as string } : {}),
    ...(params.get("status") ? { status: params.get("status") as FeeReminderStatus } : {}),
    ...(params.get("memberId") ? { memberId: params.get("memberId") as string } : {}),
    ...(/^\d+$/.test(minRupees) && Number(minRupees) > 0 ? { minOutstandingPaise: Number(minRupees) * 100 } : {}),
  };
  const fees = useFeeReminders(messId, query);
  const [one, setOne] = useState<FeeReminderItem | null>(null);
  const [bulk, setBulk] = useState(false);
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const data = fees.data;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={t("nav.billing")}
        title={t("fees.title")}
        description={t("fees.description")}
        actions={
          mayManage ? (
            <Button variant="primary" disabled={!data || data.totals.sendable === 0} onClick={() => setBulk(true)}>
              {t("fees.notifyAll")}
            </Button>
          ) : null
        }
      />

      <section aria-label={t("fees.filters")} className={`${cardClass} grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4`}>
        <div>
          <label className={labelClass} htmlFor="fee-month">{t("fees.month")}</label>
          <input id="fee-month" type="month" className={inputClass} value={params.get("month") ?? data?.month ?? ""} onChange={(e) => set("month", e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="fee-status">{t("fees.status")}</label>
          <select id="fee-status" className={inputClass} value={params.get("status") ?? ""} onChange={(e) => set("status", e.target.value)}>
            <option value="">{t("fees.allPending")}</option>
            <option value="UNPAID">{t("fees.unpaid")}</option>
            <option value="PARTIALLY_PAID">{t("fees.partlyPaid")}</option>
            <option value="OVERDUE">{t("fees.overdue")}</option>
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="fee-student">{t("fees.student")}</label>
          <select id="fee-student" className={inputClass} value={params.get("memberId") ?? ""} onChange={(e) => set("memberId", e.target.value)}>
            <option value="">{t("fees.allStudents")}</option>
            {params.get("memberId") && data && !data.items.some((i) => i.memberId === params.get("memberId")) ? <option value={params.get("memberId") as string}>{t("fees.selectedStudent")}</option> : null}
            {data?.items.map((i) => (
              <option key={i.memberId} value={i.memberId}>{i.studentName}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="fee-min">{t("fees.minAmount")}</label>
          <input id="fee-min" inputMode="numeric" className={inputClass} value={minRupees} onChange={(e) => setMinRupees(e.target.value.replace(/\D/g, "").slice(0, 7))} placeholder="0" />
        </div>
      </section>

      {fees.isPending ? <ListSkeleton label={t("fees.loading")} rows={4} /> : null}
      {fees.isError ? <Failed title={t("fees.loadFailed")} error={fees.error} retry={() => void fees.refetch()} /> : null}

      {data ? (
        <>
          {!data.whatsapp.connected ? (
            <Alert tone="warning" title={t("fees.notConnectedTitle")}>
              {t("fees.notConnectedText")}
            </Alert>
          ) : !data.whatsapp.templateConfigured ? (
            <Alert tone="info" title={t("fees.noTemplateTitle")}>
              {t("fees.noTemplateText")}
            </Alert>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3" aria-label={t("fees.totals")}>
            <Stat label={t("fees.statStudents")} value={String(data.totals.students)} />
            <Stat label={t("fees.statToCollect")} value={formatPaise(data.totals.outstandingPaise)} />
            <Stat label={t("fees.statOverdue")} value={String(data.totals.overdueStudents)} />
          </div>
          {data.items.length === 0 ? (
            <EmptyState title={t("fees.emptyTitle")}>{t("fees.emptyText")}</EmptyState>
          ) : (
            <ul className="space-y-3" aria-label={t("fees.listLabel")}>
              {data.items.map((i) => (
                <li key={i.memberId} className={`${cardClass} space-y-3 p-4`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-charcoal">{i.studentName || t("fees.noName")}</p>
                      <p className="text-sm text-slate-600">{data.messName} · {monthName(i.month, language)}</p>
                      <p className="text-sm text-slate-600">{i.phone ?? t("fees.noNumber")}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={STATUS_LABEL[i.status][1]}>{t(STATUS_LABEL[i.status][0])}</Badge>
                      {i.lastReminder ? <Badge tone={DELIVERY_LABEL[i.lastReminder.status][1]}>{t("fees.reminder", { state: t(DELIVERY_LABEL[i.lastReminder.status][0]) })}</Badge> : null}
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                    <Fact label={t("fees.totalFee")} value={i.totalFeePaise === null ? "—" : formatPaise(i.totalFeePaise)} />
                    <Fact label={t("fees.paid")} value={formatPaise(i.paidPaise)} />
                    <Fact label={t("fees.outstanding")} value={formatPaise(i.outstandingPaise)} strong />
                    <Fact label={t("fees.lastPayment")} value={i.lastPaymentDate ? dayLabel(i.lastPaymentDate, language) : t("fees.nonePaid")} />
                    <Fact label={t("fees.dueDate")} value={t("common.notSet")} />
                    {i.carriedOverPaise > 0 ? <Fact label={t("fees.earlier")} value={formatPaise(i.carriedOverPaise)} /> : null}
                  </dl>
                  {mayManage ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button variant="primary" size="sm" disabled={!i.canSend} onClick={() => setOne(i)}>
                        {t("fees.notifyStudent")}
                      </Button>
                      {!i.canSend && i.blockedBy ? <span className="text-sm text-slate-600">{t(BLOCK_KEY[i.blockedBy])}</span> : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}

      {one && data ? <SendDialog messId={messId} month={data.month} items={[one]} onClose={() => setOne(null)} /> : null}
      {bulk && data ? <SendDialog messId={messId} month={data.month} items={data.items.filter((i) => i.canSend)} bulk onClose={() => setBulk(false)} /> : null}
    </div>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className={`${cardClass} p-4`}>
    <p className="text-xs text-slate-500">{label}</p>
    <p className="text-xl font-semibold text-charcoal">{value}</p>
  </div>
);
const Fact = ({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) => (
  <div>
    <dt className="text-xs text-slate-500">{label}</dt>
    <dd className={strong ? "font-semibold text-brand-700" : ""}>{value}</dd>
  </div>
);

/** Confirmation for one student (shows the exact message) or for all (shows the list); then the real status of each. */
function SendDialog({ messId, month, items, bulk = false, onClose }: { messId: string; month: string; items: FeeReminderItem[]; bulk?: boolean; onClose: () => void }) {
  const t = useT();
  const send = useSendFeeReminders(messId);
  const results = send.data?.results ?? [];
  const messageIds = results.map((r) => r.messageId).filter((m): m is string => m !== null);
  const status = useReminderStatus(messId, messageIds);
  const stateOf = new Map(status.data?.items.map((s) => [s.messageId, s]));
  const total = items.reduce((s, i) => s + i.outstandingPaise, 0);
  const sent = send.isSuccess;

  return (
    <Modal title={bulk ? t("fees.dialogAll") : t("fees.dialogOne")} onClose={onClose} busy={send.isPending}>
      <div className="space-y-4">
        {!sent ? (
          bulk ? (
            <>
              <p className="text-sm">{items.length === 1 ? t("fees.bulkIntroOne", { total: formatPaise(total) }) : t("fees.bulkIntroMany", { count: items.length, total: formatPaise(total) })}</p>
              <ul className="max-h-64 divide-y divide-line overflow-auto rounded-lg border border-line text-sm" aria-label={t("fees.bulkListLabel")}>
                {items.map((i) => (
                  <li key={i.memberId} className="flex justify-between gap-3 px-3 py-2">
                    <span>{i.studentName}</span>
                    <span className="font-medium">{formatPaise(i.outstandingPaise)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-slate-600">{t("fees.bulkNote")}</p>
            </>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <Fact label={t("fees.student")} value={items[0]!.studentName} />
                <Fact label={t("fees.registeredMobile")} value={items[0]!.phone ?? "—"} />
                <Fact label={t("fees.outstanding")} value={formatPaise(items[0]!.outstandingPaise)} strong />
              </dl>
              <div>
                <p className="mb-1 text-sm font-medium">{t("fees.exactMessage")}</p>
                <blockquote className="rounded-lg border border-line bg-cream p-3 text-sm" aria-label={t("fees.message")}>{items[0]!.message}</blockquote>
              </div>
            </>
          )
        ) : (
          <>
            <p className="text-sm font-medium" role="status">
              {t("fees.result", { queued: send.data.totals.queued, already: send.data.totals.alreadySent, notSent: send.data.totals.unsupported + send.data.totals.notDue })}
            </p>
            <p className="text-xs text-slate-600">{t("fees.resultNote")}</p>
            <ul className="max-h-72 divide-y divide-line overflow-auto rounded-lg border border-line text-sm" aria-label={t("fees.statusLabel")}>
              {results.map((r) => {
                const live = r.messageId ? stateOf.get(r.messageId) : undefined;
                const label: [string, BadgeTone] = live
                  ? [t(DELIVERY_LABEL[live.status][0]), DELIVERY_LABEL[live.status][1]]
                  : r.outcome === "QUEUED"
                    ? [t(DELIVERY_LABEL.QUEUED[0]), DELIVERY_LABEL.QUEUED[1]]
                    : r.outcome === "ALREADY_SENT_TODAY"
                      ? [t("fees.alreadySentToday"), "neutral"]
                      : r.outcome === "NOT_DUE"
                        ? [t("fees.nothingOwed"), "neutral"]
                        : [t("fees.delivery.UNSUPPORTED"), "warning"];
                return (
                  <li key={r.memberId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span>{r.studentName}</span>
                    <span className="flex items-center gap-2">
                      {r.reason ? <span className="text-xs text-slate-600">{t(BLOCK_KEY[r.reason])}</span> : null}
                      {live?.status === "FAILED" && live.error ? <span className="text-xs text-slate-600">{live.error === "OUTSIDE_SESSION_WINDOW" ? t("fees.windowError") : live.error.toLowerCase().replace(/_/g, " ")}</span> : null}
                      <Badge tone={label[1]}>{label[0]}</Badge>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {send.isError ? <Alert tone="error">{t("fees.sendFailed")}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          {!sent ? (
            <>
              <Button onClick={onClose} disabled={send.isPending}>{t("common.cancel")}</Button>
              <Button variant="primary" loading={send.isPending} onClick={() => send.mutate({ month, memberIds: items.map((i) => i.memberId) })}>
                {bulk ? (items.length === 1 ? t("fees.sendOneOf") : t("fees.sendMany", { count: items.length })) : t("fees.sendOne")}
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={onClose}>{t("common.done")}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
