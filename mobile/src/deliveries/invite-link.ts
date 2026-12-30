/**
 * The web page where an invited delivery partner accepts. Accepting happens on the website, not in the app.
 *  - EXPO_PUBLIC_WEB_BASE_URL wins when set (the website is hosted somewhere other than the API).
 *  - Otherwise an https API address shares its host with the website (the production setup: /api is rewritten there).
 *  - Otherwise this is local development: the website runs on the developer's own computer, port 5173.
 */
export function resolveWebBase(env: string | undefined, apiBase: string): string {
  const set = env?.trim().replace(/\/+$/, "");
  if (set) return set;
  const hosted = /^(https:\/\/[^/]+)/i.exec(apiBase);
  return hosted ? hosted[1]! : "http://localhost:5173";
}

export const invitationUrl = (webBase: string, token: string) => `${webBase}/join-staff/${token}`;
