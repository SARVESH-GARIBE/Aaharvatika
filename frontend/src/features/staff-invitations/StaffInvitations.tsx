import { createStaffInvitationSchema } from "@aaharvatika/shared";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { formatDateTime } from "../../lib/format";
import { ErrorNote, FormDialog, Section, TextInput } from "../billing/ui";
import { staffInvitationUrl } from "./staff-invitation.api";
import { useStaffInvitationActions, useStaffInvitations } from "./staff-invitation.queries";

/**
 * Kitchen staff are invited with a one-time link instead of by email: the messwala names the person, shares the link
 * (copy, or straight to their WhatsApp), and the person signs in or creates an account and accepts. The link is shown
 * only here, once; the list below keeps only a masked phone, so a lost link is revoked and made again.
 */
export function InviteKitchenStaffDialog({ messId, onClose, role = "KITCHEN_STAFF" }: { messId: string; onClose: () => void; role?: "KITCHEN_STAFF" | "DELIVERY_PARTNER" }) {
  const partner = role === "DELIVERY_PARTNER";
  const what = partner ? "delivery partner" : "kitchen staff";
  const { create } = useStaffInvitationActions(messId);
  const toast = useToast();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const made = create.data;

  if (made) {
    const url = staffInvitationUrl(made.token);
    const digits = create.variables?.phone.replace(/\D/g, "") ?? "";
    const text = `Hi ${create.variables?.name ?? ""}, you are invited to join our mess as ${what} on Aaharvatika. Open this link, sign in or create an account, and accept: ${url}`;
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast.show("success", "Link copied.");
      } catch {
        toast.show("error", "Could not copy. Select the link and copy it.");
      }
    };
    return (
      <Modal title="Invitation ready" onClose={onClose}>
        <div className="space-y-4 text-sm text-slate-700">
          <p>
            Send this link to <strong>{create.variables?.name}</strong>. It works once and expires on {formatDateTime(made.expiresAt)}. It is shown only now: if you lose it, cancel the invitation and invite again.
          </p>
          <input readOnly aria-label="Invitation link" value={url} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs" />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void copy()}>
              Copy link
            </Button>
            <a href={`https://wa.me/${digits}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-charcoal shadow-sm hover:bg-canvas">
              Send on WhatsApp
            </a>
          </div>
          <p className="text-xs text-slate-600">Anyone who has the link can use it, so send it only to them. {partner ? "Once they accept, they sign in on their phone, in the Aaharvatika app or on this website." : "Once they accept, they open Today and can link their own WhatsApp."}</p>
        </div>
        <div className="mt-6 flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </Modal>
    );
  }

  return (
    <FormDialog
      title={partner ? "Invite delivery partner" : "Invite Kitchen Staff"}
      onClose={onClose}
      pending={create.isPending}
      error={create.error}
      submitLabel="Create invitation"
      onSubmit={() => {
        const parsed = createStaffInvitationSchema.safeParse({ name, phone });
        if (!parsed.success) {
          const next: { name?: string; phone?: string } = {};
          for (const issue of parsed.error.issues) next[issue.path[0] as "name" | "phone"] ??= issue.message;
          return setErrors(next);
        }
        setErrors({});
        create.mutate({ name: parsed.data.name, phone: parsed.data.phone, ...(partner ? { role } : {}) });
      }}
    >
      <p>They get a one-time link. They will need an Aaharvatika account: they can create one when they open it.</p>
      <TextInput label="Name" value={name} onChange={setName} error={errors.name} />
      <TextInput label="WhatsApp number" value={phone} onChange={setPhone} error={errors.phone} inputMode="numeric" hint="10 digits. Used only to label the invitation and to send the link." />
    </FormDialog>
  );
}

/** Invitations still waiting for an answer. */
export function PendingStaffInvitations({ messId }: { messId: string }) {
  const q = useStaffInvitations(messId);
  const { revoke } = useStaffInvitationActions(messId);
  const toast = useToast();
  const [cancelling, setCancelling] = useState<{ id: string; name: string } | null>(null);
  const items = q.data?.items ?? [];
  if (!q.isError && items.length === 0) return null;
  return (
    <Section title="Pending invitations">
      {q.isError ? <ErrorNote error={q.error} /> : null}
      <ul aria-label="Pending invitations" className="divide-y divide-line text-sm">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
            <span className="font-semibold">{i.name}</span>
            <span className="font-mono text-xs text-slate-600">{i.phoneMasked}</span>
            {i.role === "DELIVERY_PARTNER" ? <Badge tone="brand">Delivery partner</Badge> : null}
            <Badge tone={i.status === "PENDING" ? "info" : "neutral"}>{i.status === "PENDING" ? "Waiting" : "Expired"}</Badge>
            <span className="text-xs text-slate-600">{i.status === "PENDING" ? `until ${formatDateTime(i.expiresAt)}` : `ended ${formatDateTime(i.expiresAt)}`}</span>
            <Button size="xs" variant="ghost" className="ml-auto" onClick={() => (revoke.reset(), setCancelling({ id: i.id, name: i.name }))}>
              Cancel
            </Button>
          </li>
        ))}
      </ul>
      {cancelling ? (
        <ConfirmDialog
          title={`Cancel ${cancelling.name}'s invitation?`}
          confirmLabel="Cancel invitation"
          tone="danger"
          pending={revoke.isPending}
          error={revoke.error}
          onCancel={() => setCancelling(null)}
          onConfirm={() =>
            revoke.mutate(cancelling.id, {
              onSuccess: () => {
                setCancelling(null);
                toast.show("success", "Invitation cancelled. Its link no longer works.");
              },
            })
          }
        >
          <p>The link stops working at once. You can invite them again with a new link.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
