import { Navigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { useMe } from "../features/auth/auth.hooks";

/** "/" → a messwala's first mess; otherwise kitchen staff go to the Kitchen Staff Interface. */
export function HomeRedirect() {
  const memberships = useMe().data?.memberships ?? [];
  const messwala = memberships.find((m) => m.role === "MESSWALA");
  if (messwala) return <Navigate to={`/m/${encodeURIComponent(messwala.messId)}/students`} replace />;
  if (memberships.some((m) => m.role === "KITCHEN_STAFF")) return <Navigate to="/kitchen/menu" replace />;
  return (
    <div className="mx-auto max-w-md p-6">
      <Alert tone="info" title="No mess yet">
        You are not a member of any mess. Ask a messwala to add you, or contact the platform operator.
      </Alert>
    </div>
  );
}
