import { accessFor } from "./gate";
import { useMe } from "./auth.hooks";

/** Who the signed-in person is: Messwala, delivery partner, kitchen staff, or unsupported (students use the website). */
export function useAccess() {
  const me = useMe();
  return { loading: me.isPending, error: me.error, me: me.data ?? null, access: accessFor(me.data) };
}
