import type { ManualPassMealOption, ManualPassResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { describeError } from "../../lib/errors";
import { formatDay } from "../billing/ui";
import { getManualPassOptions, issueManualPass } from "./manual-pass.api";
import { QrCode } from "./QrCode";

/** "12:40" in the mess's time zone. */
const timeIn = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const CHANNEL = { WHATSAPP: "over WhatsApp", MESSWALA: "on screen", DEV: "for testing" } as const;

/**
 * The manual meal pass (fallback for a student without WhatsApp, or without their phone): the SAME pass the kitchen
 * scans, issued by the server with every meal rule. WhatsApp is not needed. A pass that still works is never
 * replaced without an explicit confirmation. The token lives only in this component's memory and leaves with it.
 */
export function ManualPassPanel({ messId, studentId, studentName }: { messId: string; studentId: string; studentName: string }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "manual-pass", studentId] as const;
  const options = useQuery({ queryKey: key, queryFn: ({ signal }) => getManualPassOptions(messId, studentId, signal), refetchInterval: 60_000 });
  const issue = useMutation({
    mutationFn: (v: { meal: ManualPassMealOption; replace: boolean }) => issueManualPass(messId, studentId, { date: v.meal.date, mealTypeId: v.meal.mealTypeId, replace: v.replace }),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const [confirmReplace, setConfirmReplace] = useState<ManualPassMealOption | null>(null);
  const pass = issue.data;
  const tz = options.data?.timeZone ?? "UTC";

  return (
    <section aria-labelledby="meal-pass-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
      <h2 id="meal-pass-heading" className="mb-1 text-base font-semibold">
        Meal pass
      </h2>
      <p className="mb-3 text-sm text-slate-600">For a student without WhatsApp or without their phone. Show the QR code to the kitchen or print it. WhatsApp is not needed.</p>

      {options.isPending ? <p className="text-sm text-slate-600">Loading open meals…</p> : null}
      {options.isError ? (
        <div className="text-sm text-red-800">
          <p>Could not load open meals. {describeError(options.error).message}</p>
          <Button className="mt-2" onClick={() => void options.refetch()}>
            Reload meals
          </Button>
        </div>
      ) : null}

      {options.data && !options.data.eligible ? <p className="text-sm text-slate-700">This student is deactivated or has a wrong number, so no meal pass can be issued.</p> : null}
      {options.data?.eligible && options.data.meals.length === 0 ? (
        <p className="text-sm text-slate-700">No meal is open for collection right now. Passes can be issued from 30 minutes before service until it ends.</p>
      ) : null}

      {options.data?.eligible && options.data.meals.length > 0 ? (
        <ul aria-label="Open meals" className="divide-y divide-line">
          {options.data.meals.map((m) => (
            <li key={`${m.date}:${m.mealTypeId}`} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium text-charcoal">{`${m.mealName} · ${formatDay(m.date, "short")}`}</p>
                <p className="text-slate-600">
                  {m.collected
                    ? "Already collected."
                    : m.livePass
                      ? `A pass issued ${CHANNEL[m.livePass.channel]} at ${timeIn(m.livePass.issuedAt, tz)} still works.`
                      : `Collection until ${timeIn(m.endsAt, tz)}.`}
                </p>
              </div>
              {m.collected ? (
                <Badge tone="success">Collected</Badge>
              ) : m.livePass ? (
                <Button disabled={issue.isPending} onClick={() => setConfirmReplace(m)}>
                  Replace pass
                </Button>
              ) : (
                <Button variant="primary" loading={issue.isPending && issue.variables?.meal === m} onClick={() => issue.mutate({ meal: m, replace: false })}>
                  Show pass
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {issue.isError && !confirmReplace ? <p className="mt-3 text-sm text-red-800">{describeError(issue.error).message}</p> : null}

      {pass ? <PassCard pass={pass} timeZone={tz} onDone={() => issue.reset()} /> : null}

      {confirmReplace ? (
        <ConfirmDialog
          title={`Replace ${studentName}'s ${confirmReplace.mealName} pass?`}
          confirmLabel="Replace pass"
          tone="danger"
          pending={issue.isPending}
          error={issue.error}
          onCancel={() => {
            setConfirmReplace(null);
            issue.reset();
          }}
          onConfirm={() => issue.mutate({ meal: confirmReplace, replace: true }, { onSuccess: () => setConfirmReplace(null) })}
        >
          <p>Use this only if the earlier pass is lost. The earlier pass stops working immediately, including one sent on WhatsApp.</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function PassCard({ pass, timeZone, onDone }: { pass: ManualPassResponse; timeZone: string; onDone: () => void }) {
  return (
    <div role="region" aria-label="Meal pass to show" className="print-pass mt-4 rounded-lg border border-brand-200 bg-brand-50 p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-lg font-semibold text-charcoal">{pass.studentName}</p>
        <p className="text-sm text-slate-700">{`${pass.mealName} · ${formatDay(pass.date)}`}</p>
        <QrCode rows={pass.qr.rows} label={`Meal pass QR code for ${pass.studentName}`} />
        <p className="text-sm text-slate-700">{`Valid ${timeIn(pass.validFrom, timeZone)} – ${timeIn(pass.validUntil, timeZone)}. Works once.`}</p>
        <p className="max-w-full break-all font-mono text-xs text-slate-600" aria-label="Pass code for typing">
          {pass.token}
        </p>
        {pass.replaced > 0 ? <p className="text-sm text-amber-900">The earlier pass no longer works.</p> : null}
      </div>
      <div className="no-print mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
        <Button variant="primary" onClick={() => window.print()}>
          Print
        </Button>
        <Button onClick={onDone}>Hide pass</Button>
      </div>
      <p className="no-print mt-2 text-center text-xs text-slate-600">Shown once: hiding it does not cancel it. If it is lost, replace it.</p>
    </div>
  );
}
