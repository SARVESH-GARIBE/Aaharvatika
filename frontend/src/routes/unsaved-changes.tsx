import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link, NavLink, useNavigate, type LinkProps, type NavLinkProps } from "react-router";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";

/**
 * Guards in-app navigation while a screen holds unsaved edits. The app uses <BrowserRouter>, which has
 * no navigation blocking, so links that leave the screen ask through this guard instead. (Closing or
 * reloading the tab is covered separately with `beforeunload` by the screen itself.)
 */
interface UnsavedChangesApi {
  /** A screen reports whether it currently has unsaved edits. */
  setUnsaved: (unsaved: boolean) => void;
  hasUnsaved: () => boolean;
  /** Runs `proceed` at once when nothing is unsaved; otherwise asks first and runs it only on "Leave". */
  confirmLeave: (proceed: () => void) => void;
}

const UnsavedChangesContext = createContext<UnsavedChangesApi | null>(null);

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const unsaved = useRef(false);
  const [pending, setPending] = useState<(() => void) | null>(null);

  const api = useMemo<UnsavedChangesApi>(
    () => ({
      setUnsaved: (value) => {
        unsaved.current = value;
      },
      hasUnsaved: () => unsaved.current,
      confirmLeave: (proceed) => {
        if (!unsaved.current) proceed();
        else setPending(() => proceed);
      },
    }),
    [],
  );

  return (
    <UnsavedChangesContext.Provider value={api}>
      {children}
      {pending ? (
        <ConfirmDialog
          title="Leave without saving?"
          confirmLabel="Leave"
          tone="danger"
          pending={false}
          error={null}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            unsaved.current = false;
            setPending(null);
            pending();
          }}
        >
          <p>Your unsaved changes on this screen will be lost.</p>
        </ConfirmDialog>
      ) : null}
    </UnsavedChangesContext.Provider>
  );
}

/** For a screen with edits: reports `unsaved` while mounted, and returns the guard for its own links. */
export function useUnsavedChanges(unsavedNow: boolean): (proceed: () => void) => void {
  const api = useContext(UnsavedChangesContext);
  useEffect(() => {
    api?.setUnsaved(unsavedNow);
    return () => api?.setUnsaved(false);
  }, [api, unsavedNow]);
  return useCallback((proceed: () => void) => (api ? api.confirmLeave(proceed) : proceed()), [api]);
}

/** A NavLink that asks before leaving unsaved edits. Opening in a new tab or window is never blocked. */
export function GuardedNavLink({ to, onClick, ...rest }: NavLinkProps & { to: string }) {
  const api = useContext(UnsavedChangesContext);
  const navigate = useNavigate();
  const guard = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || !api?.hasUnsaved()) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    api.confirmLeave(() => void navigate(to));
  };
  return <NavLink to={to} onClick={guard} {...rest} />;
}

/**
 * A plain link with the same guard, for navigation items whose "current" state the caller decides (a sidebar group
 * is current on any of its pages, not only on the one it links to).
 */
export function GuardedLink({ to, onClick, current, ...rest }: LinkProps & { to: string; current: boolean }) {
  const api = useContext(UnsavedChangesContext);
  const navigate = useNavigate();
  const guard = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || !api?.hasUnsaved()) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    api.confirmLeave(() => void navigate(to));
  };
  return <Link to={to} onClick={guard} aria-current={current ? "page" : undefined} {...rest} />;
}
