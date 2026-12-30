import { PERMISSIONS, type JoinApprovedResponse, type JoinRequestItem } from "@aaharvatika/shared";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { joinUrl } from "../../features/join/join.api";
import { useJoinLink, useJoinLinkActions, useJoinRequestActions, useJoinRequests } from "../../features/join/join.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** The mess's joining QR code, and the students waiting for a decision. */
export function StudentJoiningPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_MANAGE)) {
    return (
      <Alert tone="info" title="Student joining">
        Your role cannot manage student joining.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        Students can join once this mess is active.
      </Alert>
    );
  }
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Students" title="Student joining" />
      <Requests messId={membership.messId} />
      <JoinQr messId={membership.messId} messName={membership.messName} />
    </div>
  );
}

const WELCOME: Record<JoinApprovedResponse["welcome"], string> = {
  QUEUED: "The welcome message is on its way.",
  TEMPLATE_REQUIRED: "No welcome message was sent: they last wrote more than 24 hours ago, and WhatsApp only allows an approved template after that. Ask them to send HELP to your number.",
  OPTED_OUT: "No welcome message was sent: they replied STOP.",
  NOT_APPLICABLE: "They registered through the Kitchen QR and eat at the mess, so no WhatsApp message is sent.",
};

function Requests({ messId }: { messId: string }) {
  const requests = useJoinRequests(messId);
  const actions = useJoinRequestActions(messId);
  const toast = useToast();
  const [rejecting, setRejecting] = useState<JoinRequestItem | null>(null);
  const approved = actions.approve.data;

  return (
    <Section title="Waiting for your approval">
      {approved ? (
        <Alert tone={approved.welcome === "QUEUED" ? "success" : "warning"} title="Student added" className="mb-3">
          {WELCOME[approved.welcome]}{" "}
          <Link to={`/m/${messId}/students/${approved.studentId}`} className={linkClass}>
            Open the student
          </Link>
        </Alert>
      ) : null}
      {actions.approve.error ? <Alert tone="error" className="mb-3">{describeError(actions.approve.error).message}</Alert> : null}
      {requests.isPending ? (
        <ListSkeleton label="Loading requests…" rows={2} />
      ) : requests.isError ? (
        <>
          <Alert tone="error">{describeError(requests.error).message}</Alert>
          <Button onClick={() => void requests.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          {requests.data.items.length === 0 ? (
            <p className="text-sm text-slate-600">No requests are waiting.</p>
          ) : (
            <ul className="divide-y divide-line">
              {requests.data.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-charcoal">{r.name}</p>
                    <p className="text-sm text-slate-600">{r.phone} · number confirmed on WhatsApp</p>
                  </div>
                  <Button variant="primary" size="sm" disabled={actions.approve.isPending} loading={actions.approve.isPending && actions.approve.variables === r.id} onClick={() => actions.approve.mutate(r.id)}>
                    Approve
                  </Button>
                  <Button size="sm" onClick={() => (actions.reject.reset(), setRejecting(r))}>
                    Reject…
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {requests.data.unverified > 0 ? <p className="mt-2 text-sm text-slate-500">{requests.data.unverified} not yet confirmed on WhatsApp.</p> : null}
        </>
      )}
      {rejecting ? (
        <ConfirmDialog
          title={`Reject ${rejecting.name}`}
          confirmLabel="Reject request"
          tone="danger"
          pending={actions.reject.isPending}
          error={actions.reject.error}
          onCancel={() => setRejecting(null)}
          onConfirm={() => actions.reject.mutate(rejecting.id, { onSuccess: () => (setRejecting(null), toast.show("success", "Request rejected.")) })}
        >
          They are not added to your mess and no message is sent.
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}

type Dialog = "rotate" | "disable" | null;

function JoinQr({ messId, messName }: { messId: string; messName: string }) {
  const link = useJoinLink(messId);
  const actions = useJoinLinkActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [image, setImage] = useState<string | null>(null);
  const url = link.data?.token ? joinUrl(link.data.token) : null;

  useEffect(() => {
    setImage(null);
    if (!url) return;
    let live = true;
    void QRCode.toString(url, { type: "svg", margin: 2 }).then((svg) => {
      if (live) setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    });
    return () => {
      live = false;
    };
  }, [url]);

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.show("success", "Link copied.");
    } catch {
      toast.show("error", "Could not copy. Select the link and copy it.");
    }
  };

  /** A large PNG, for printing or sharing. */
  const download = async () => {
    if (!url) return;
    try {
      const anchor = document.createElement("a");
      anchor.href = await QRCode.toDataURL(url, { width: 1024, margin: 2 });
      anchor.download = `join-${messName.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "mess"}.png`;
      anchor.click();
    } catch {
      toast.show("error", "Could not create the image.");
    }
  };

  if (link.isPending) return <ListSkeleton label="Loading the QR code…" rows={1} />;
  if (link.isError) {
    return (
      <>
        <Alert tone="error">{describeError(link.error).message}</Alert>
        <Button onClick={() => void link.refetch()}>Try again</Button>
      </>
    );
  }
  return (
    <Section title="Joining QR code">
      <p className="mb-3 text-sm text-slate-600">
        Students scan it, enter their number and confirm it by sending a message to <strong>your own WhatsApp number</strong>. Each mess uses its own number. You approve each student.
      </p>
      {link.data.whatsappNumber === null ? (
        <Alert tone="warning" title="Connect your WhatsApp number first" className="mb-3">
          Students cannot join until it is connected.{" "}
          <Link to={`/m/${messId}/whatsapp`} className={linkClass}>
            Open WhatsApp settings
          </Link>
        </Alert>
      ) : null}
      {!url ? (
        <>
          {actions.rotate.error ? <Alert tone="error" className="mb-3">{describeError(actions.rotate.error).message}</Alert> : null}
          <Button variant="primary" loading={actions.rotate.isPending} onClick={() => actions.rotate.mutate()}>
            Create the QR code
          </Button>
        </>
      ) : (
        <div className="space-y-4">
          {image ? <img src={image} alt={`QR code to join ${messName}`} className="size-56 rounded-lg border border-line bg-white" /> : <ListSkeleton label="Drawing the QR code…" rows={1} />}
          <div>
            <label className={labelClass} htmlFor="join-link">
              Joining link
            </label>
            <input id="join-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`${inputClass} font-mono text-sm`} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void download()}>
              Download QR code
            </Button>
            <Button onClick={() => void copy()}>Copy link</Button>
            <Button onClick={() => (actions.rotate.reset(), setDialog("rotate"))}>Replace…</Button>
            <Button variant="danger" onClick={() => (actions.disable.reset(), setDialog("disable"))}>
              Turn off…
            </Button>
          </div>
        </div>
      )}
      {dialog === "rotate" ? (
        <ConfirmDialog
          title="Replace the joining QR code"
          confirmLabel="Replace QR code"
          pending={actions.rotate.isPending}
          error={actions.rotate.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.rotate.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "New QR code ready.")) })}
        >
          The current QR code and link stop working at once, including printed copies.
        </ConfirmDialog>
      ) : null}
      {dialog === "disable" ? (
        <ConfirmDialog
          title="Turn off student joining"
          confirmLabel="Turn off"
          tone="danger"
          pending={actions.disable.isPending}
          error={actions.disable.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.disable.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "Student joining is off.")) })}
        >
          The QR code and link stop working at once. Requests already waiting stay here.
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
