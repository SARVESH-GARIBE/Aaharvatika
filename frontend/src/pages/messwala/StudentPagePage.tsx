import { FEEDBACK_PERIODS, PERMISSIONS } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { formatDay, Section } from "../../features/billing/ui";
import { getMealFeedback, getStudentPageInfo, studentPageUrl } from "../../features/student-page/student-page.api";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** The QR code for the wall that opens each student's own page, and what students said about the food. */
export function StudentPagePage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Student page">Your role cannot manage the student page.</Alert>;
  if (membership.messStatus !== "ACTIVE") return <Alert tone="warning" title="This mess is not active">Students can use their page once this mess is active.</Alert>;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Students" title="Student page" description="Students see today's meal, customize it and give feedback." />
      <WallQr messId={membership.messId} messName={membership.messName} />
      <Feedback messId={membership.messId} />
    </div>
  );
}

function WallQr({ messId, messName }: { messId: string; messName: string }) {
  const toast = useToast();
  const url = studentPageUrl(messId);
  const info = useQuery({ queryKey: ["mess", messId, "student-page-info"], queryFn: ({ signal }) => getStudentPageInfo(messId, signal) });
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toString(url, { type: "svg", margin: 2 }).then((svg) => {
      if (live) setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    });
    return () => {
      live = false;
    };
  }, [url]);

  const download = async () => {
    try {
      const anchor = document.createElement("a");
      anchor.href = await QRCode.toDataURL(url, { width: 1024, margin: 2 });
      anchor.download = `student-page-${messName.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "mess"}.png`;
      anchor.click();
    } catch {
      toast.show("error", "Could not create the image.");
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.show("success", "Link copied.");
    } catch {
      toast.show("error", "Could not copy. Select the link and copy it.");
    }
  };

  return (
    <Section title="QR code for the wall">
      <p className="mb-3 text-sm text-slate-600">Print it and put it up where students eat. It is the same for everyone. A student signs in once with a WhatsApp code, then it opens their own page.</p>
      {info.data && info.data.whatsappNumber === null ? (
        <Alert tone="warning" title="Connect your WhatsApp number first" className="mb-3">
          Students get their sign-in code from it.{" "}
          <Link to={`/m/${messId}/whatsapp`} className={linkClass}>Open WhatsApp settings</Link>
        </Alert>
      ) : null}
      {image ? <img src={image} alt={`QR code of the student page of ${messName}`} className="size-56 rounded-lg border border-line bg-white" /> : <ListSkeleton label="Drawing the QR code…" rows={1} />}
      <div className="mt-4">
        <label className={labelClass} htmlFor="student-page-link">Student page link</label>
        <input id="student-page-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`${inputClass} font-mono text-sm`} />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void download()}>Download QR code</Button>
        <Button onClick={() => void copy()}>Copy link</Button>
      </div>
      <p className="mt-4 text-sm text-slate-600">
        Set what students can choose: free swaps in <Link className={linkClass} to={`/m/${messId}/meal-requests`}>Meal requests</Link>, extras and their prices in <Link className={linkClass} to={`/m/${messId}/billing/items`}>Billing items</Link> (portion items).
      </p>
    </Section>
  );
}

function Feedback({ messId }: { messId: string }) {
  const [days, setDays] = useState<number>(7);
  const feedback = useQuery({ queryKey: ["mess", messId, "meal-feedback", days], queryFn: ({ signal }) => getMealFeedback(messId, days, signal) });
  return (
    <Section title="Food feedback">
      <label className={`${labelClass} mb-4 max-w-48`}>
        Period
        <select className={inputClass} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {FEEDBACK_PERIODS.map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </select>
      </label>
      {feedback.isPending ? (
        <ListSkeleton label="Loading feedback…" rows={2} />
      ) : feedback.isError ? (
        <>
          <Alert tone="error">{describeError(feedback.error).message}</Alert>
          <Button className="mt-3" onClick={() => void feedback.refetch()}>Try again</Button>
        </>
      ) : feedback.data.count === 0 ? (
        <p className="text-sm text-slate-600">No student has rated a meal in this period.</p>
      ) : (
        <>
          <p className="text-charcoal"><strong className="text-2xl tabular-nums">{feedback.data.average}</strong> of 5 from {feedback.data.count} {feedback.data.count === 1 ? "rating" : "ratings"}</p>
          <p className="text-sm text-slate-600">{feedback.data.meals.map((m) => `${m.mealName} ${m.average} (${m.count})`).join(" · ")}</p>
          <ul aria-label="Ratings" className="mt-4 divide-y divide-line">
            {feedback.data.items.map((f) => (
              <li key={f.id} className="flex gap-3 py-3">
                <span aria-label={`${f.rating} of 5`} className={`font-semibold tabular-nums ${f.rating <= 2 ? "text-red-700" : "text-charcoal"}`}>{f.rating}/5</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-600">{f.studentName} · {f.mealName}, {formatDay(f.date)}</p>
                  {f.comment ? <p className="break-words text-charcoal">{f.comment}</p> : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
