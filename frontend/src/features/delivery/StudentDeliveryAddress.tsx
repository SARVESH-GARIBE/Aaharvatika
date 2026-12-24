import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Modal } from "../../components/ui/Modal";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { ErrorNote, Section } from "../billing/ui";
import { AddressForm } from "./AddressForm";
import { useAddressActions, useStudentAddress } from "./delivery.queries";
import { LinkDialog } from "./LinkDialog";

/**
 * A student's delivery address, on their page: the messwala can set it for them, or send the student their own link
 * to fill in (which also lets the student pin their location). A link is shown once; withdrawing it ends it at once.
 */
export function StudentDeliveryAddress({ messId, studentId, studentName, phone }: { messId: string; studentId: string; studentName: string; phone: string }) {
  const q = useStudentAddress(messId, studentId);
  const { save, issueLink, revokeLink } = useAddressActions(messId, studentId);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const a = q.data;

  return (
    <Section
      title="Delivery"
      actions={
        a ? (
          <>
            <Button size="sm" onClick={() => (save.reset(), setEditing(true))}>
              {a.saved ? "Edit address" : "Set address"}
            </Button>
            <Button size="sm" loading={issueLink.isPending} onClick={() => issueLink.mutate()}>
              Send address link
            </Button>
            <Button size="sm" variant="ghost" onClick={() => (revokeLink.reset(), setWithdrawing(true))}>
              Withdraw link
            </Button>
          </>
        ) : null
      }
    >
      {q.isPending ? (
        <ListSkeleton label="Loading delivery address…" rows={1} />
      ) : q.isError ? (
        // Quiet on purpose: delivery is optional, so a failed read must not look like the student's page failed.
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <span>Delivery details could not be loaded.</span>
          <Button size="xs" onClick={() => void q.refetch()}>
            Try again
          </Button>
        </div>
      ) : a ? (
        <div className="space-y-2 text-sm">
          <Badge tone={a.preference === "HOME_DELIVERY" ? "brand" : "neutral"}>{a.preference === "HOME_DELIVERY" ? "Home delivery" : "Collects from the mess"}</Badge>
          {a.preference === "HOME_DELIVERY" ? (
            <>
              <p className="text-charcoal">{[a.line1, a.area, a.landmark, a.city, a.pinCode].filter(Boolean).join(", ")}</p>
              {a.instructions ? <p className="text-slate-600">Note: {a.instructions}</p> : null}
              <p className="text-xs text-slate-600">{a.latitude !== null ? "Map location set: arrival times can be estimated." : "No map location: no arrival time can be shown to this student."}</p>
            </>
          ) : !a.saved ? (
            <p className="text-xs text-slate-600">No address saved yet.</p>
          ) : null}
        </div>
      ) : null}
      <ErrorNote error={issueLink.error} />

      {editing && a ? (
        <Modal title={`Delivery address: ${studentName}`} onClose={() => setEditing(false)} busy={save.isPending}>
          <AddressForm
            initial={a}
            pending={save.isPending}
            error={save.error}
            onSubmit={(value) =>
              save.mutate(value, {
                onSuccess: () => {
                  setEditing(false);
                  toast.show("success", "Delivery address saved. Trips already planned keep their old address.");
                },
              })
            }
          />
        </Modal>
      ) : null}

      {issueLink.data ? (
        <LinkDialog
          title="Address link"
          path={issueLink.data.path}
          expiresAt={issueLink.data.expiresAt}
          intro="Send this link so the student can set their own delivery address:"
          studentName={studentName}
          phone={phone}
          message={`Hi ${studentName.split(" ")[0] ?? ""}, please set your delivery address for our mess here:`}
          onClose={() => issueLink.reset()}
        />
      ) : null}

      {withdrawing ? (
        <ConfirmDialog
          title="Withdraw the address link?"
          confirmLabel="Withdraw link"
          tone="danger"
          pending={revokeLink.isPending}
          error={revokeLink.error}
          onCancel={() => setWithdrawing(false)}
          onConfirm={() =>
            revokeLink.mutate(undefined, {
              onSuccess: () => {
                setWithdrawing(false);
                toast.show("success", "Link withdrawn. It no longer works.");
              },
            })
          }
        >
          <p>The link stops working at once. You can send a new one later.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
