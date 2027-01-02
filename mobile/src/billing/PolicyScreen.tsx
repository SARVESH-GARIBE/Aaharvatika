import { billingPolicyRequestSchema, PERMISSIONS, type BillingPolicyView } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, ErrorState, Field, MessChips, Splash } from "../ui/components";
import { Page } from "../ui/layout";
import { useBillingMutation } from "./billing.queries";
import { Choice, FormSheet, useProblem } from "./form";
import * as api from "./setup.api";

const describe = (p: BillingPolicyView) =>
  `Skip credit ${p.skipCreditBps / 100}% · closure credit ${p.closureCreditBps / 100}% · cutoff ${p.skipCutoffMinutes} min before service · uncovered collections ${p.uncoveredCollections === "FLAG" ? "listed for review" : "ignored"}`;

const nextMonthFirst = (date: string) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 1)).toISOString().slice(0, 10);

export default function PolicyScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const messId = active.messId;
  const [editing, setEditing] = useState(false);
  const policy = useQuery({ queryKey: ["mess", messId, "billing", "policy"], queryFn: ({ signal }) => api.getPolicy(messId, signal) });
  if (policy.isPending) return <Splash />;
  if (!policy.data) return <ErrorState title="Could not load the billing policy" message={describeError(policy.error).message} requestId={describeError(policy.error).requestId} onRetry={() => void policy.refetch()} />;
  const p = policy.data;
  return (
    <Page>
      <MessChips messes={messes} activeId={messId} onPick={setActiveId} />
      {p.current ? (
        <Card title="In effect today">
          <Body>{describe(p.current)}</Body>
        </Card>
      ) : (
        <Card title="Billing is not enabled yet">
          <Body>Without a policy no billing month can be opened.</Body>
        </Card>
      )}
      {p.upcoming.map((u) => (
        <Card key={u.id} title={`From ${formatDay(u.effectiveFrom)}`}>
          <Body>{describe(u)}</Body>
        </Card>
      ))}
      {p.history.map((h) => (
        <Body key={h.id} tone="muted">{`From ${formatDay(h.effectiveFrom)}: ${describe(h)} · by ${h.createdByName}`}</Body>
      ))}
      {can(active.role, PERMISSIONS.BILLING_MANAGE) ? <Button label="New policy" onPress={() => setEditing(true)} /> : null}
      {editing ? <PolicySheet messId={messId} defaults={p.current ?? p.defaults} firstMonth={p.current ? nextMonthFirst(p.businessDate) : `${p.businessDate.slice(0, 7)}-01`} onClose={() => setEditing(false)} /> : null}
    </Page>
  );
}

function PolicySheet({ messId, defaults, firstMonth, onClose }: { messId: string; defaults: { skipCreditBps: number; closureCreditBps: number; skipCutoffMinutes: number; uncoveredCollections: "IGNORE" | "FLAG" }; firstMonth: string; onClose: () => void }) {
  const [month, setMonth] = useState(firstMonth.slice(0, 7));
  const [skip, setSkip] = useState(String(defaults.skipCreditBps / 100));
  const [closure, setClosure] = useState(String(defaults.closureCreditBps / 100));
  const [cutoff, setCutoff] = useState(String(defaults.skipCutoffMinutes));
  const [uncovered, setUncovered] = useState(defaults.uncoveredCollections);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, (body: Parameters<typeof api.setPolicy>[1]) => api.setPolicy(messId, body));
  const pct = (v: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : NaN);
  function submit() {
    const r = billingPolicyRequestSchema.safeParse({ effectiveFrom: `${month.trim()}-01`, skipCreditBps: pct(skip), closureCreditBps: pct(closure), skipCutoffMinutes: Number(cutoff), uncoveredCollections: uncovered, feeTiming: "PREPAID" });
    setProblem(r.success ? null : "Percentages are 0–100, the cutoff 0–1440 minutes, and the month a real month.");
    if (r.success) save.mutate(r.data, { onSuccess: onClose });
  }
  return (
    <FormSheet title="New billing policy" onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Save policy" onSubmit={submit}>
      <Field label="Takes effect from (month)" hint="YYYY-MM. Months already open keep their policy." value={month} onChangeText={setMonth} />
      <Field label="Skip credit (% of the meal rate)" keyboardType="decimal-pad" value={skip} onChangeText={setSkip} />
      <Field label="Closure credit (% of the meal rate)" keyboardType="decimal-pad" value={closure} onChangeText={setClosure} />
      <Field label="Skip cutoff (minutes before service)" keyboardType="number-pad" value={cutoff} onChangeText={setCutoff} />
      <Choice label="Collections no plan covers" value={uncovered} onChange={setUncovered} options={[{ value: "FLAG", label: "List for review" }, { value: "IGNORE", label: "Ignore" }]} />
      <Body tone="muted">Fees are prepaid: posted when a month opens.</Body>
    </FormSheet>
  );
}
