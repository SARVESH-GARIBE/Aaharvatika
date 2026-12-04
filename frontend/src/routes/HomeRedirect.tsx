import { Navigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { useMe } from "../features/auth/auth.hooks";

/** "/" → the user's first mess (a messwala's before a kitchen role). */
export function HomeRedirect() {
  const memberships = useMe().data?.memberships ?? [];
  const first = memberships.find((m) => m.role === "MESSWALA") ?? memberships[0];
  if (first) return <Navigate to={`/m/${encodeURIComponent(first.messId)}/students`} replace />;
  return (
    <div className="mx-auto max-w-md p-6">
      <Alert tone="info" title="No mess yet">
        You are not a member of any mess. Ask a messwala to add you, or contact the platform operator.
      </Alert>
    </div>
  );
}
