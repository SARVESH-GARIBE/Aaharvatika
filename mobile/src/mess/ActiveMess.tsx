import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Redirect, type Href } from "expo-router";
import type { MembershipSummary } from "@aaharvatika/shared";

interface ActiveMess {
  /** The Messwala memberships (one per mess the owner runs). Never empty inside the Messwala screens. */
  messes: MembershipSummary[];
  active: MembershipSummary;
  setActiveId: (messId: string) => void;
}

const Ctx = createContext<ActiveMess | null>(null);

/** The mess the owner is looking at. Defaults to the first one; falls back to it if the chosen one disappears. */
export function ActiveMessProvider({ messes, children }: { messes: MembershipSummary[]; children: ReactNode }) {
  const [id, setActiveId] = useState<string | null>(null);
  const value = useMemo(() => {
    const active = messes.find((m) => m.messId === id) ?? messes[0];
    return active ? { messes, active, setActiveId } : null;
  }, [messes, id]);
  if (!value) return null;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActiveMess(): ActiveMess {
  const value = useContext(Ctx);
  if (!value) throw new Error("useActiveMess must be used inside the Messwala screens");
  return value;
}

/**
 * Detail screens are opened for ONE mess (its id travels in the route). Tabs keep their open screens when the owner
 * switches mess from More, so a screen opened for the previous mess must not be shown for the new one: it is sent
 * back to `fallback` (its list). A route without a mess id (a deep link) is taken as the current mess.
 */
export function MessGuard({ routeMessId, fallback, children }: { routeMessId: string | undefined; fallback: Href; children: ReactNode }) {
  const { active } = useActiveMess();
  if (routeMessId && routeMessId !== active.messId) return <Redirect href={fallback} />;
  return <>{children}</>;
}
