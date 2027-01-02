import { PERMISSIONS } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { AgentCard } from "../../features/whatsapp/AgentCard";
import { AutoMessagesCard } from "../../features/whatsapp/AutoMessagesCard";
import { ConnectionCard } from "../../features/whatsapp/ConnectionCard";
import { STATUS } from "../../features/whatsapp/labels";
import { OwnerLinkCard } from "../../features/whatsapp/OwnerLinkCard";
import { WhatsAppMessageList } from "../../features/whatsapp/WhatsAppMessages";
import { useWhatsAppMessages } from "../../features/whatsapp/whatsapp.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const FILTERS = [
  { value: undefined, label: "All" },
  { value: "problems", label: "Failed or not sent" },
  { value: "QUEUED", label: "Waiting" },
] as const;

/** Messwala only: WhatsApp delivery across the mess (W2). No phone numbers, no message text, no passes (see InboxPage for those). */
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
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["value"]>(undefined);
  const q = useWhatsAppMessages(messId, filter);
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="People"
        title="WhatsApp"
      />
      {canManage ? <ConnectionCard messId={messId} /> : null}
      <OwnerLinkCard />
      <AgentCard messId={messId} canManage={canManage} />
      {canManage ? <AutoMessagesCard messId={messId} /> : null}
      {q.isPending ? (
        <ListSkeleton label="Loading WhatsApp messages…" rows={3} />
      ) : q.isError ? (
        <>
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          {!q.data.deliveryEnabled ? (
            <Alert tone="warning" title="WhatsApp is not connected">
              No WhatsApp number is connected for this mess, so messages wait in the queue and nothing reaches students.
            </Alert>
          ) : null}
          <Section title="Last 7 days">
            <dl aria-label="Messages by status, last 7 days" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(["QUEUED", "SENT", "DELIVERED", "FAILED"] as const).map((s) => (
                <div key={s} className="rounded-md bg-canvas px-3 py-2">
                  <dt className="text-xs text-slate-600">{STATUS[s].label}</dt>
                  <dd className="text-xl font-semibold">{s === "DELIVERED" ? q.data.summary.DELIVERED + q.data.summary.READ : q.data.summary[s]}</dd>
                </div>
              ))}
            </dl>
          </Section>
          <Section
            title="Sent messages"
            actions={FILTERS.map((f) => (
              <Button key={f.label} variant={filter === f.value ? "primary" : "secondary"} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
                {f.label}
              </Button>
            ))}
          >
            <WhatsAppMessageList messages={q.data.messages} label="WhatsApp messages" showStudent />
          </Section>
        </>
      )}
    </div>
  );
}
