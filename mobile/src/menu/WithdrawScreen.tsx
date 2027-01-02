import { useState } from "react";
import { PERMISSIONS } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { FormSheet, isDate, useProblem } from "../billing/form";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { localDate } from "../lib/id";
import { useMessMutation } from "../lib/useMessMutation";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Field, MessChips } from "../ui/components";
import { Page } from "../ui/layout";
import * as api from "./publications.api";

export default function WithdrawScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.MENUS_MANAGE) && active.messStatus === "ACTIVE";
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {allowed ? <Withdraw key={active.messId} messId={active.messId} /> : <Body tone="muted">Withdrawing needs an active mess that you manage.</Body>}
    </Page>
  );
}

function Withdraw({ messId }: { messId: string }) {
  const [from, setFrom] = useState(localDate());
  const [to, setTo] = useState(localDate(6));
  const [note, setNote] = useState("");
  const [problem, setProblem] = useProblem();
  const [confirming, setConfirming] = useState(false);
  const run = useMessMutation(messId, () => api.withdrawMenus(messId, { from: from.trim(), to: to.trim(), changeNote: note.trim() || null }));
  const result = run.data;

  function ask() {
    if (!isDate(from) || !isDate(to)) return setProblem("Use dates like 2026-03-31.");
    if (to.trim() < from.trim()) return setProblem("The end date is before the start date.");
    setProblem(null);
    run.reset();
    setConfirming(true);
  }

  return (
    <>
      <Card title="Withdraw published menus">
        <Body tone="muted">Meals already final (30 minutes before service) are never changed.</Body>
        <Field label="From" hint="YYYY-MM-DD" value={from} onChangeText={setFrom} />
        <Field label="To" hint="YYYY-MM-DD" value={to} onChangeText={setTo} />
        <Field label="Change note (optional)" value={note} onChangeText={setNote} />
        {problem ? <Body tone="error">{problem}</Body> : null}
        <Button label="Withdraw menus" variant="danger" onPress={ask} />
      </Card>
      {result ? (
        <Card title={result.withdrawn.length ? `Withdrew ${result.withdrawn.length} meal${result.withdrawn.length === 1 ? "" : "s"}` : "Nothing was withdrawn"}>
          {result.skipped.some((s) => s.reason === "LOCKED") ? <Body tone="muted">{`${result.skipped.filter((s) => s.reason === "LOCKED").length} already final, so they stay published.`}</Body> : null}
          {result.skipped.some((s) => s.reason === "NOT_PUBLISHED") ? <Body tone="muted">{`${result.skipped.filter((s) => s.reason === "NOT_PUBLISHED").length} had nothing published.`}</Body> : null}
        </Card>
      ) : null}
      {confirming ? (
        <FormSheet title="Withdraw these menus?" onClose={() => setConfirming(false)} pending={run.isPending} submit="Withdraw" danger onSubmit={() => run.mutate(undefined, { onSuccess: () => setConfirming(false) })}>
          <Body>{`${formatDay(from.trim())} to ${formatDay(to.trim())}. Students and kitchen staff stop seeing every published meal that is not yet final. This cannot be undone, but you can publish again.`}</Body>
          {run.error ? <Body tone="error">{describeError(run.error).message}</Body> : null}
        </FormSheet>
      ) : null}
    </>
  );
}
