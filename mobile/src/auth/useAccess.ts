import { accessFor } from "./gate";
import { useMe } from "./auth.hooks";

export function useAccess() {
  const me = useMe();
  return { loading: me.isPending, error: me.error, me: me.data ?? null, access: accessFor(me.data) };
}
