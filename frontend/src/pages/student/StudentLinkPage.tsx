import { useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass } from "../../components/ui/styles";
import { useStudentLink } from "../../features/student-auth/student-auth.hooks";
import { ApiError } from "../../lib/api-client";

/** The private link in a "your tiffin has arrived" message: opens that student's page, or explains how to sign in. */
export function StudentLinkPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const open = useStudentLink();
  const started = useRef(false);
  const token = hash.slice(1);

  useEffect(() => {
    if (started.current || !token) return;
    started.current = true;
    // The secret leaves the address bar and the history together with this page.
    open.mutate(token, { onSuccess: ({ messId }) => void navigate(`/student?mess=${encodeURIComponent(messId)}`, { replace: true }) });
  }, [token, open, navigate]);

  const code = open.error instanceof ApiError ? open.error.code : null;
  return (
    <main className="min-h-dvh bg-cream text-charcoal">
      <div className="mx-auto flex w-full max-w-md flex-col gap-6 px-5 py-8">
        <LogoMark className="size-10" />
        {open.isError || !token ? (
          <>
            <Alert tone="warning" title={code === "LINK_EXPIRED" ? "This link has expired" : code === "STUDENT_LINK_NEEDS_CODE" ? "Sign in with a code" : code === "NETWORK_ERROR" ? "No connection" : "This link does not work"}>
              {code === "NETWORK_ERROR" ? "Check your internet and open the link again." : "You can still open your page with a code from your mess on WhatsApp."}
            </Alert>
            <Link to="/student/sign-in" className={`${buttonClass("primary", "md")} justify-center`}>Sign in</Link>
          </>
        ) : (
          <ListSkeleton label="Opening your page" rows={2} />
        )}
      </div>
    </main>
  );
}
