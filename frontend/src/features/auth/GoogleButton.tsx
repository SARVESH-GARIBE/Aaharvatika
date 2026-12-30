import { useEffect, useRef } from "react";
import { GOOGLE_CLIENT_ID } from "./auth.hooks";

interface GoogleId {
  initialize(config: { client_id: string; callback: (response: { credential?: string }) => void; cancel_on_tap_outside?: boolean }): void;
  renderButton(element: HTMLElement, options: { theme: string; size: string; text: string; shape: string; width?: number; logo_alignment?: string }): void;
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

const SCRIPT = "https://accounts.google.com/gsi/client";
let loading: Promise<void> | null = null;
function loadGoogleScript(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = SCRIPT;
    tag.async = true;
    tag.onload = () => resolve();
    tag.onerror = () => { loading = null; reject(new Error("Google sign-in could not load")); };
    document.head.appendChild(tag);
  });
  return loading;
}

/**
 * Google's own sign-in button. It hands back an ID token; the server verifies it. No email or name from this page is
 * ever trusted. If the script cannot load (blocked, offline) nothing is shown and password sign-in is unaffected.
 */
export function GoogleButton({ onCredential, text = "continue_with" }: { onCredential: (idToken: string) => void; text?: "continue_with" | "signin_with" }) {
  const box = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  callback.current = onCredential;
  useEffect(() => {
    const clientId = GOOGLE_CLIENT_ID;
    if (!clientId) return;
    let live = true;
    loadGoogleScript()
      .then(() => {
        if (!live || !box.current || !window.google) return;
        window.google.accounts.id.initialize({ client_id: clientId, callback: (r) => { if (r.credential) callback.current(r.credential); }, cancel_on_tap_outside: true });
        window.google.accounts.id.renderButton(box.current, { theme: "outline", size: "large", text, shape: "pill", width: 320 });
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [text]);
  return <div ref={box} className="flex min-h-10 justify-center" data-testid="google-button" />;
}
