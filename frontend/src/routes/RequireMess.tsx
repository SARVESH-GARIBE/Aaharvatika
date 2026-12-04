import { Outlet, useParams } from "react-router";
import { useMe } from "../features/auth/auth.hooks";
import { MessContext } from "./mess-context";
import { NotFound } from "./NotFound";

/**
 * Reads the mess id from the URL and checks it against the signed-in user's memberships.
 * Anything else looks exactly like a missing page. This only keeps the screen tidy: the id
 * is only a request, and the server decides on every call whether the user may see that mess.
 */
export function RequireMess() {
  const { messId } = useParams();
  const me = useMe();
  const memberships = me.data?.memberships ?? [];
  const membership = memberships.find((m) => m.messId === messId);

  if (!membership) return <NotFound message="This mess does not exist, or you are not a member of it." />;
  return (
    <MessContext.Provider value={{ membership, memberships }}>
      <Outlet />
    </MessContext.Provider>
  );
}
