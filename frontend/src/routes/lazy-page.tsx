import { lazy, type ComponentType } from "react";

const RELOADED = "aaharvatika:chunk-reload";

/**
 * A route screen loaded on first visit. If its file cannot be fetched — typically a tab left open across a new
 * release, whose old file names no longer exist — the page reloads once to pick up the new release; a second failure
 * is shown as a normal error.
 */
export function lazyPage<M extends Record<string, unknown>, K extends keyof M & string>(load: () => Promise<M>, name: K) {
  return lazy(async () => {
    try {
      const module = await load();
      sessionStorage.removeItem(RELOADED);
      return { default: module[name] as ComponentType };
    } catch (err) {
      if (!sessionStorage.getItem(RELOADED)) {
        sessionStorage.setItem(RELOADED, "1");
        window.location.reload();
        return new Promise<never>(() => undefined);
      }
      throw err;
    }
  });
}

/** Shown in place of a screen while its file loads (usually a moment). The surrounding frame stays. */
export function RouteFallback() {
  return (
    <div role="status" aria-live="polite" className="grid min-h-40 place-items-center text-sm text-slate-500">
      Loading…
    </div>
  );
}
