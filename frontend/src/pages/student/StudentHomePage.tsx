import type { StudentMembershipView } from "@aaharvatika/shared";
import { Navigate, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useLogout } from "../../features/auth/auth.hooks";
import { useStudentMe } from "../../features/student-auth/student-auth.hooks";
import { StudentMeals } from "../../features/student-page/StudentMeals";
import { describeError } from "../../lib/errors";

/**
 * The signed-in student's landing page. Which mess it shows is chosen ONLY from the memberships the server returned for
 * this session: an id in the address that is not among them is ignored. The QR code on a mess's wall names that mess.
 */
export function StudentHomePage() {
  const me = useStudentMe();
  const logout = useLogout();
  const [params, setParams] = useSearchParams();

  if (me.isPending) return <Frame><ListSkeleton label="Loading your account" rows={2} /></Frame>;
  if (me.isError) {
    return (
      <Frame>
        <Alert tone="error" title="Your account could not be loaded">{describeError(me.error).message}</Alert>
        <Button className="mt-3" onClick={() => void me.refetch()}>Try again</Button>
      </Frame>
    );
  }
  const scanned = params.get("mess");
  if (!me.data) return <Navigate to={`/student/sign-in${scanned ? `?mess=${encodeURIComponent(scanned)}` : ""}`} replace />;

  const memberships = me.data.memberships;
  const asked = params.get("m");
  const wall = scanned ? memberships.find((m) => m.messId === scanned) : undefined;
  const chosen: StudentMembershipView | undefined = wall ?? (memberships.length === 1 ? memberships[0] : memberships.find((m) => m.membershipId === asked));

  return (
    <Frame onSignOut={() => logout.mutate()} signingOut={logout.isPending}>
      {memberships.length === 0 ? (
        <Alert tone="info" title="No active mess">You are not an active student of any mess right now. Ask your mess to check your number.</Alert>
      ) : chosen ? (
        <>
        {scanned && !wall ? <Alert tone="warning" title="Not your mess">You scanned the QR code of a mess where you are not an active student. This is your page at {chosen.messName}.</Alert> : null}
        <section aria-label="Your mess">
          <p className="text-sm text-stone-600">Namaste{chosen.displayName ? `, ${chosen.displayName}` : ""}!</p>
          <h1 className="mt-1 text-xl font-semibold">Welcome to {chosen.messName}</h1>
          {memberships.length > 1 ? (
            <button type="button" className="mt-2 text-sm font-medium text-brand-700 underline-offset-4 hover:underline" onClick={() => setParams({}, { replace: true })}>Switch mess</button>
          ) : null}
        </section>
        <StudentMeals key={chosen.membershipId} messId={chosen.messId} />
        </>
      ) : (
        <section aria-label="Choose your mess" className="space-y-3">
          <h1 className="text-xl font-semibold">Choose your mess</h1>
          <ul className="space-y-2">
            {memberships.map((m) => (
              <li key={m.membershipId}>
                <button type="button" onClick={() => setParams({ m: m.membershipId }, { replace: true })} className="w-full rounded-xl border border-[#efe6da] bg-white p-4 text-left shadow-card hover:border-brand-600">
                  <span className="block font-semibold">{m.messName}</span>
                  {m.displayName ? <span className="block text-sm text-stone-600">{m.displayName}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Frame>
  );
}

function Frame({ children, onSignOut, signingOut = false }: { children: React.ReactNode; onSignOut?: () => void; signingOut?: boolean }) {
  return (
    <main className="min-h-dvh bg-cream text-charcoal">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-6 px-5 py-6">
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <LogoMark className="size-9" />
            <span className="font-display text-lg font-semibold text-brand-700">Aaharvatika</span>
          </div>
          {onSignOut ? <Button size="sm" loading={signingOut} onClick={onSignOut}>Sign out</Button> : null}
        </header>
        {children}
      </div>
    </main>
  );
}
