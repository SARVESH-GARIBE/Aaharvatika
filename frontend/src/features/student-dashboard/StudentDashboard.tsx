import type { ManualPassMealOption, ManualPassResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { formatPaise } from "../billing/money";
import * as api from "./student-dashboard.api";

const key = (messId: string, part: string) => ["student", messId, part] as const;

/**
 * The student's own dashboard: today's meals and the meal pass, the menu, the bill, attendance and the delivery.
 * Everything here is read through the student routes for the ONE membership the session belongs to; no id of a student
 * is ever sent. Each block loads and fails on its own, so one slow answer does not hide the others.
 */
export function StudentDashboard({ messId, messName, studentName }: { messId: string; messName: string; studentName: string }) {
  return (
    <div className="space-y-4">
      <section aria-label="Your mess" className={`${cardClass} p-5`}>
        <p className="text-sm text-stone-600">Namaste{studentName ? `, ${studentName}` : ""}!</p>
        <h1 className="mt-1 text-xl font-semibold">{messName}</h1>
      </section>
      <MealsBlock messId={messId} />
      <MenuBlock messId={messId} />
      <DeliveryBlock messId={messId} />
      <BillBlock messId={messId} />
      <AttendanceBlock messId={messId} />
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`${cardClass} space-y-3 p-5`}>
      <h2 className="text-base font-semibold text-charcoal">{title}</h2>
      {children}
    </section>
  );
}

function Loading<T>({ q, label, children }: { q: { isPending: boolean; isError: boolean; error: unknown; data: T | undefined; refetch: () => unknown }; label: string; children: (data: T) => ReactNode }) {
  if (q.isPending) return <ListSkeleton label={label} rows={1} />;
  if (q.isError || q.data === undefined) {
    return (
      <>
        <Alert tone="error">{describeError(q.error).message}</Alert>
        <Button onClick={() => void q.refetch()}>Try again</Button>
      </>
    );
  }
  return <>{children(q.data)}</>;
}

function PassQr({ token }: { token: string }) {
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toString(token, { type: "svg", margin: 2, errorCorrectionLevel: "M" }).then((svg) => {
      if (live) setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    });
    return () => {
      live = false;
    };
  }, [token]);
  return image ? <img src={image} alt="Your meal pass QR code" className="mx-auto size-56" /> : null;
}

function MealsBlock({ messId }: { messId: string }) {
  const qc = useQueryClient();
  const options = useQuery({ queryKey: key(messId, "passes"), queryFn: ({ signal }) => api.fetchStudentPasses(messId, signal) });
  const [shown, setShown] = useState<ManualPassResponse | null>(null);
  const issue = useMutation({
    mutationFn: (meal: ManualPassMealOption) => api.issueStudentPass(messId, { date: meal.date, mealTypeId: meal.mealTypeId, replace: meal.livePass !== null }),
    onSuccess: (pass) => {
      setShown(pass);
      void qc.invalidateQueries({ queryKey: key(messId, "passes") });
    },
  });
  return (
    <Block title="Today's meals">
      <Loading q={options} label="Loading your meals…">
        {(data) =>
          !data.eligible ? (
            <p className="text-sm text-slate-600">Meals are not available on your account right now. Please ask your mess.</p>
          ) : data.meals.length === 0 ? (
            <p className="text-sm text-slate-600">No meal is open for collection right now.</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.meals.map((m) => (
                <li key={`${m.date}-${m.mealTypeId}`} className="flex flex-wrap items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-charcoal">{m.mealName}</p>
                    <p className="text-sm text-slate-600">{m.collected ? "Collected" : m.livePass ? "Pass ready" : "Not collected yet"}</p>
                  </div>
                  {!m.collected ? (
                    <Button size="sm" variant="primary" loading={issue.isPending && issue.variables?.mealTypeId === m.mealTypeId} onClick={() => issue.mutate(m)}>
                      {m.livePass ? "Show a new pass" : "Show my pass"}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        }
      </Loading>
      {issue.error ? <Alert tone="error">{describeError(issue.error).message}</Alert> : null}
      {shown ? (
        <div className="space-y-2 rounded-xl border border-line p-4 text-center">
          <p className="text-sm font-medium text-charcoal">{shown.mealName}: show this at the counter</p>
          <PassQr token={shown.token} />
          <p className="text-xs text-slate-500">It works once. Do not share it.</p>
        </div>
      ) : null}
    </Block>
  );
}

function MenuBlock({ messId }: { messId: string }) {
  const menu = useQuery({ queryKey: key(messId, "menu"), queryFn: ({ signal }) => api.fetchStudentMenu(messId, signal) });
  return (
    <Block title="Menu">
      <Loading q={menu} label="Loading the menu…">
        {(data) => {
          const today = data.days.find((d) => d.date === data.businessDate);
          if (!today || today.meals.length === 0) return <p className="text-sm text-slate-600">No menu has been published for today.</p>;
          return (
            <ul className="space-y-2">
              {today.meals.map((m) => (
                <li key={m.mealTypeId}>
                  <p className="font-medium text-charcoal">{m.name}</p>
                  <p className="text-sm text-slate-600">{m.items.map((i) => i.name).join(", ") || "—"}</p>
                </li>
              ))}
            </ul>
          );
        }}
      </Loading>
    </Block>
  );
}

const DELIVERY_TEXT: Record<string, string> = {
  NOT_STARTED: "Your delivery has not started yet.",
  ON_THE_WAY: "Your tiffin is on the way.",
  DELIVERED: "Your tiffin has been delivered.",
  CONFIRMED: "You confirmed that you received it.",
  CANCELLED: "Today's delivery was cancelled.",
  ENDED_WITHOUT_DELIVERY: "Today's delivery ended without reaching you.",
};

function DeliveryBlock({ messId }: { messId: string }) {
  const qc = useQueryClient();
  const delivery = useQuery({ queryKey: key(messId, "delivery"), queryFn: ({ signal }) => api.fetchStudentDelivery(messId, signal), refetchInterval: 30_000 });
  const confirm = useMutation({ mutationFn: (stopId: string) => api.confirmStudentDelivery(messId, stopId), onSuccess: () => qc.invalidateQueries({ queryKey: key(messId, "delivery") }) });
  return (
    <Block title="Tiffin delivery">
      <Loading q={delivery} label="Loading your delivery…">
        {(data) =>
          !data.delivery ? (
            <p className="text-sm text-slate-600">No delivery is planned for you today.</p>
          ) : (
            <>
              <p className="text-sm text-charcoal">{DELIVERY_TEXT[data.delivery.status] ?? data.delivery.status}</p>
              {data.delivery.status === "ON_THE_WAY" && data.delivery.eta ? <p className="text-sm text-slate-600">About {data.delivery.eta.minutes} minutes (an estimate).</p> : null}
              {data.delivery.canConfirm ? (
                <Button size="sm" variant="primary" loading={confirm.isPending} onClick={() => confirm.mutate(data.delivery!.stopId)}>
                  I received it
                </Button>
              ) : null}
              {confirm.error ? <Alert tone="error">{describeError(confirm.error).message}</Alert> : null}
            </>
          )
        }
      </Loading>
    </Block>
  );
}

function BillBlock({ messId }: { messId: string }) {
  const bill = useQuery({ queryKey: key(messId, "bill"), queryFn: ({ signal }) => api.fetchStudentBill(messId, signal) });
  return (
    <Block title="Your bill">
      <Loading q={bill} label="Loading your bill…">
        {(data) => (
          <>
            <p className="text-sm text-charcoal">{data.duePaise > 0 ? `Amount due: ${formatPaise(data.duePaise)}` : "Nothing is due."}</p>
            {data.payment ? (
              <a href={data.payment.uri} className="inline-block text-sm font-medium text-brand-700 underline-offset-4 hover:underline">
                Pay with a UPI app
              </a>
            ) : null}
            {data.recentPayments.length > 0 ? (
              <ul className="text-sm text-slate-600">
                {data.recentPayments.slice(0, 3).map((p, i) => (
                  <li key={i}>
                    {p.receivedOn}: {formatPaise(p.amountPaise)} {p.reversed ? "(reversed)" : ""}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Loading>
    </Block>
  );
}

function AttendanceBlock({ messId }: { messId: string }) {
  const attendance = useQuery({ queryKey: key(messId, "attendance"), queryFn: ({ signal }) => api.fetchStudentAttendance(messId, signal) });
  return (
    <Block title="Attendance this month">
      <Loading q={attendance} label="Loading your attendance…">
        {(data) => (
          <p className="text-sm text-charcoal">
            {data.present} present · {data.absent} absent · {data.leave} on leave
          </p>
        )}
      </Loading>
    </Block>
  );
}
