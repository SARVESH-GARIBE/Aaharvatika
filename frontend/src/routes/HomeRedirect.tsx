import { Link, Navigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { buttonClass } from "../components/ui/styles";
import { useMe } from "../features/auth/auth.hooks";

/**
 * "/" → a messwala's first mess (its dashboard); kitchen staff go to the Kitchen Staff
 * Interface; an account with no mess yet can create one.
 */
export function HomeRedirect() {
  const memberships = useMe().data?.memberships ?? [];
  const messwala = memberships.find((m) => m.role === "MESSWALA");
  if (messwala) return <Navigate to={`/m/${encodeURIComponent(messwala.messId)}/${messwala.messStatus === "PENDING" ? "setup" : "students"}`} replace />;
  if (memberships.some((m) => m.role === "KITCHEN_STAFF")) return <Navigate to="/kitchen/menu" replace />;
  if (memberships.some((m) => m.role === "DELIVERY_PARTNER")) {
    return (
      <div className="mx-auto max-w-md p-6">
        <Alert tone="info" title="You are a delivery partner">
          <p>Your trips and live location sharing are in the Aaharvatika delivery app on your phone. Sign in there with this account. Your messwala plans your trips from this website.</p>
        </Alert>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-md p-6">
      <Alert tone="info" title="No mess yet">
        <p>You are not a member of any mess yet.</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Running a mess? Create it now and start managing it straight away.</li>
          <li>Kitchen staff? Ask your messwala to add you with this account&apos;s email.</li>
        </ul>
      </Alert>
      <Link to="/new-mess" className={`${buttonClass("primary")} mt-4`}>
        Create your mess
      </Link>
    </div>
  );
}
