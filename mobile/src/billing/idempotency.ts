import { useCallback, useRef } from "react";

/** 8–128 chars of [A-Za-z0-9_.:-] is what the server accepts. Uniqueness, not secrecy, is what matters here. */
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `mob-${Date.now().toString(36)}-${hex}`;
}

/**
 * One key per form. It stays the same while the request stays the same, so a retry after a lost response (or a
 * double tap) can never record the money twice: the server replays the original. Any change to the request makes a
 * new key; so does reset() after a success.
 */
export function useIdempotencyKey() {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);
  const keyFor = useCallback((request: unknown) => {
    const fingerprint = JSON.stringify(request);
    if (!current.current || current.current.fingerprint !== fingerprint) current.current = { fingerprint, key: newIdempotencyKey() };
    return current.current.key;
  }, []);
  const reset = useCallback(() => {
    current.current = null;
  }, []);
  return { keyFor, reset };
}
