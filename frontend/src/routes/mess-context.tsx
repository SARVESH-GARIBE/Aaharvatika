import type { MembershipSummary } from "@aaharvatika/shared";
import { createContext, useContext } from "react";

export interface MessContextValue {
  /** The mess in the URL, confirmed against the user's own memberships (the server re-confirms). */
  membership: MembershipSummary;
  memberships: MembershipSummary[];
}

export const MessContext = createContext<MessContextValue | null>(null);

export function useMess(): MessContextValue {
  const value = useContext(MessContext);
  if (!value) throw new Error("useMess must be used inside a mess route");
  return value;
}
