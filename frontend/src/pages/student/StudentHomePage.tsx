import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { StudentDashboard } from "../../features/student-dashboard/StudentDashboard";
import { useStudentSignOut } from "../../features/student-access/student-access.queries";
import { useStudentMe } from "../../features/student-auth/student-auth.hooks";
import { describeError } from "../../lib/errors";

/**
 * The student's dashboard. There is no sign-in form: a student arrives through the mess's Kitchen QR (their phone proved
 * by a one-time code) or through the personal link their mess sent on WhatsApp. The session behind this page is bound to
 * ONE membership of ONE mess, chosen by the server; nothing in the address can select another student or mess.
 */
export function StudentHomePage() {
  const me = useStudentMe();
  const signOut = useStudentSignOut();

  if (me.isPending) return <Frame><ListSkeleton label="Loading your account" rows={2} /></Frame>;
  if (me.isError) {
    return (
      <Frame>
        <Alert tone="error" title="Your account could not be loaded">{describeError(me.error).message}</Alert>
        <Button className="mt-3" onClick={() => void me.refetch()}>Try again</Button>
      </Frame>
    );
  }
  const membership = me.data?.memberships[0];
  if (!membership) {
    return (
      <Frame>
        <Alert tone="info" title="Open your dashboard">
          Scan the Kitchen QR at your mess and enter your mobile number, or open the personal link your mess sent you on WhatsApp.
        </Alert>
      </Frame>
    );
  }
  return (
    <Frame onSignOut={() => signOut.mutate(undefined, { onSettled: () => void me.refetch() })} signingOut={signOut.isPending}>
      <StudentDashboard messId={membership.messId} messName={membership.messName} studentName={membership.displayName} />
    </Frame>
  );
}

function Frame({ children, onSignOut, signingOut = false }: { children: React.ReactNode; onSignOut?: () => void; signingOut?: boolean }) {
  return (
    <main className="mx-auto min-h-screen max-w-md space-y-4 px-4 py-6">
      <header className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-semibold text-charcoal">
          <LogoMark className="size-8" /> Aaharvatika
        </span>
        {onSignOut ? (
          <Button size="sm" variant="ghost" loading={signingOut} onClick={onSignOut}>
            Sign out of this phone
          </Button>
        ) : null}
      </header>
      {children}
    </main>
  );
}
