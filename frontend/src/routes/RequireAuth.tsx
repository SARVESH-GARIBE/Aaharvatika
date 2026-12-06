import { Navigate, Outlet, useLocation } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { useMe } from "../features/auth/auth.hooks";
import { describeError } from "../lib/errors";

/** Everything inside needs a signed-in user; others go to the sign-in page and come back after. */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) {
    return (
      <div role="status" className="grid min-h-screen place-items-center text-sm text-slate-600">
        <span className="flex items-center gap-3">
          <span aria-hidden="true" className="size-5 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
          Loading…
        </span>
      </div>
    );
  }
  // Only a first load that failed is an error page. If a later refresh fails the user is still
  // signed in with the memberships already on screen; the switcher says the refresh failed.
  if (me.isError && me.data === undefined) {
    return (
      <div className="mx-auto max-w-md px-6 py-16">
        <Alert tone="error" title="Could not load your account">
          {describeError(me.error).message}
        </Alert>
        <Button className="mt-4" onClick={() => void me.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (me.data === null) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <Outlet />;
}
