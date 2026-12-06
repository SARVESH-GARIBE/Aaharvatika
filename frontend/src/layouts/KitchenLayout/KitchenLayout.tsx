import { Outlet, useNavigate } from "react-router";
import { LogoMark, LogoutIcon } from "../../components/ui/icons";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";

/**
 * The Kitchen Staff Interface frame. Deliberately minimal: no mess switcher, no management navigation and
 * no link to any /m/:messId/… screen. The mess name shown comes from the server's own kitchen reads.
 */
export function KitchenLayout() {
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const toast = useToast();
  const name = me.data?.user.name ?? "";

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-line bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/75">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center gap-3 px-4 py-2 sm:px-6">
          <LogoMark className="size-9" />
          <div className="leading-tight">
            <span className="block text-base font-semibold tracking-tight">Aaharvatika</span>
            <span className="block text-xs text-slate-600">Kitchen</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden text-sm font-medium text-charcoal sm:inline">{name}</span>
            <button
              type="button"
              aria-label="Sign out"
              disabled={logout.isPending}
              aria-busy={logout.isPending || undefined}
              onClick={() =>
                logout.mutate(undefined, {
                  onSettled: () => void navigate("/login", { replace: true }),
                  onError: () => toast.show("error", "Could not reach the server. You may still be signed in on the server."),
                })
              }
              className="inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-charcoal/5 hover:text-charcoal disabled:opacity-55"
            >
              <LogoutIcon className="size-5" />
              <span aria-hidden="true" className="hidden sm:inline">
                Sign out
              </span>
            </button>
          </div>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}
