import type { StaffRole } from "@aaharvatika/shared";

/**
 * Whether THIS TAB is in Demo Mode. Kept in sessionStorage (per tab, gone when it closes). While it is on, the API
 * client answers every request from fictional in-browser data and nothing is sent to the backend (see demo-server).
 * It grants nothing on the server: there is no demo account, session or tenant there.
 */
const KEY = "aaharvatika.demo";

/** The fictional mess exists only in the browser; this id matches nothing on the server. */
export const MESS_ID = "de000000-0000-4000-8000-000000000001";
export const demoHome = (role: StaffRole) => (role === "MESSWALA" ? `/m/${MESS_ID}/today` : "/kitchen/today");

export function demoRole(): StaffRole | null {
  const value = globalThis.sessionStorage?.getItem(KEY);
  return value === "MESSWALA" || value === "KITCHEN_STAFF" ? value : null;
}
export const isDemo = () => demoRole() !== null;
export const startDemo = (role: StaffRole) => sessionStorage.setItem(KEY, role);
export const stopDemo = () => sessionStorage.removeItem(KEY);
