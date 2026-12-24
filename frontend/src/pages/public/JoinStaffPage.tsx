import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, cardClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { useAcceptStaffInvitation, useStaffInvitation } from "../../features/staff-invitations/staff-invitation.queries";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDateTime } from "../../lib/format";

/** What each way a link can be unusable tells the person. */
const DEAD: Record<number, { title: string; body: string }> = {
  404: { title: "This invitation is not valid", body: "The link may be mistyped or withdrawn. Ask your messwala for a new link." },
  409: { title: "This invitation has already been used", body: "Each link works once. Ask your messwala for a new link." },
  410: { title: "This invitation has expired", body: "Ask your messwala for a new link." },
};

/** Why joining failed, said to the person who is joining (the generic messages speak to a messwala). */
const REFUSED: Record<string, string> = {
  ALREADY_MEMBER: "You are already part of this mess with this account.",
  MEMBER_INACTIVE: "Your access to this mess was ended. Ask your messwala to restore it.",
  KITCHEN_MEMBERSHIP_EXISTS: "This account already works in another kitchen. One account can be kitchen staff of one mess only: ask your messwala to invite a different account.",
  INVITATION_USED: "This invitation has already been used. Ask your messwala for a new link.",
  INVITATION_EXPIRED: "This invitation has expired. Ask your messwala for a new link.",
  FORBIDDEN: "This account cannot join as kitchen staff. Sign in with your own account.",
};
const refusal = (error: unknown): string => (error instanceof ApiError && REFUSED[error.code]) || describeError(error).message;

/**
 * Where an invitation link leads. Reading it needs no account; joining needs a signed-in one, and sends the person
 * there and back (sign-in or sign-up returns to this page). The page can only ever accept THIS invitation: the mess and
 * the role come from the server, not from anything here. Afterwards the person lands on Kitchen Today, where they can
 * create their own WhatsApp link code.
 */
export function JoinStaffPage() {
  const { token = "" } = useParams();
  const here = `/join-staff/${token}`;
  const info = useStaffInvitation(token);
  const me = useMe();
  const accept = useAcceptStaffInvitation(token);
  const navigate = useNavigate();
  const dead = info.error instanceof ApiError ? DEAD[info.error.status] : undefined;
  const signedIn = me.data ?? null;
  const partner = info.data?.role === "DELIVERY_PARTNER";

  return (
    <main className="mx-auto min-h-screen max-w-md space-y-6 px-4 py-6">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">{partner ? "Delivery partner invitation" : "Kitchen staff invitation"}</p>
          <h1 className="truncate text-xl font-semibold text-charcoal">{info.data?.messName ?? "Aaharvatika"}</h1>
        </div>
      </header>

      {info.isPending ? (
        <ListSkeleton label="Loading…" rows={2} />
      ) : info.isError ? (
        dead ? (
          <Alert tone="info" title={dead.title}>
            {dead.body}
          </Alert>
        ) : (
          <div className="space-y-3">
            <Alert tone="error">{describeError(info.error).message}</Alert>
            <Button onClick={() => void info.refetch()}>Try again</Button>
          </div>
        )
      ) : (
        <section className={`${cardClass} space-y-4 p-5`} aria-label="Invitation">
          <h2 className="text-lg font-semibold text-charcoal">Hi {info.data.inviteeName}</h2>
          <p className="text-sm text-slate-700">
            <strong>{info.data.messName}</strong> has invited you to join as <strong>{partner ? "a delivery partner" : "kitchen staff"}</strong>.{" "}
            {partner
              ? "You will see only the trips assigned to you, and each student's address on your own trip. Your phone shares its location only while a trip is on the road. You will not see money, other trips or settings."
              : "You will see what to prepare and report shortages. You will not see money, students' details or settings."}
          </p>
          <p className="text-xs text-slate-600">This link works once, until {formatDateTime(info.data.expiresAt)}.</p>

          {me.isPending ? (
            <ListSkeleton label="Checking your account…" rows={1} />
          ) : signedIn ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-700">
                You are signed in as <strong>{signedIn.user.email ?? signedIn.user.name}</strong>.
              </p>
              {accept.isError ? <Alert tone="error">{refusal(accept.error)}</Alert> : null}
              <Button variant="primary" className="w-full justify-center" loading={accept.isPending} onClick={() => accept.mutate(undefined, { onSuccess: (joined) => void navigate(joined.role === "DELIVERY_PARTNER" ? "/" : "/kitchen/today", { replace: true }) })}>
                Join {info.data.messName}
              </Button>
              <p className="text-xs text-slate-600">Not you? Sign out from the menu and open this link again.</p>
            </div>
          ) : (
            <div className="space-y-2">
              <Link to="/login" state={{ from: here }} className={`${buttonClass("primary", "md")} w-full justify-center`}>
                Sign in to join
              </Link>
              <Link to="/signup" state={{ from: here }} className={`${buttonClass("secondary", "md")} w-full justify-center`}>
                Create an account
              </Link>
              <p className="text-xs text-slate-600">After you sign in or sign up you come back here to accept.</p>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
