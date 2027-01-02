import type { DatedClosureKind, MealClosureView, MealTypeResponse, WeeklyOffView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl } from "react-native";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { listMealTypes } from "../notify/notify.api";
import { Body, Button, Card, Chip, ErrorState, Field, MessChips, Pill, SectionTitle, Sheet, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { createClosure, createWeeklyOff, endWeeklyOff, liftClosure, listClosures } from "./closures.api";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const CREDIT = "Students on a plan get the usual closure credit for the closed meals. Extra items or meals ordered for them are not charged.";
const NO_CREDIT = "No closure credit is given to anyone, whether or not they had collected. Extra items or meals that were not delivered are not charged; delivered ones stay charged.";

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Open = { kind: "closure" } | { kind: "weekly" } | { kind: "lift"; closure: MealClosureView } | { kind: "end"; weeklyOff: WeeklyOffView };

export default function ClosuresScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <Closures key={active.messId} messId={active.messId} chips={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}

function Closures({ messId, chips }: { messId: string; chips: React.ReactNode }) {
  const list = useQuery({ queryKey: ["mess", messId, "closures"], queryFn: ({ signal }) => listClosures(messId, signal) });
  const types = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal) });
  const [open, setOpen] = useState<Open | null>(null);

  if (list.isPending) return <Splash />;
  if (!list.data) {
    const e = describeError(list.error);
    return <ErrorState title="Could not load closures" message={e.message} requestId={e.requestId} onRetry={() => void list.refetch()} />;
  }
  const today = list.data.businessDate;
  const upcoming = list.data.closures.filter((c) => c.date >= today);
  const mealTypes = (types.data?.items ?? []).filter((t) => !t.archived);
  const close = () => setOpen(null);

  return (
    <Page refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      {chips}
      <Button label="Close a day or meal" onPress={() => setOpen({ kind: "closure" })} />
      <Button label="Add weekly off" variant="secondary" onPress={() => setOpen({ kind: "weekly" })} />

      <SectionTitle>Upcoming and today</SectionTitle>
      {upcoming.length === 0 ? <Body tone="muted">No closures planned.</Body> : null}
      {upcoming.map((c) => (
        <Card key={c.id} title={`${formatDay(c.date)} · ${c.mealName ?? "Whole day"}`}>
          <Pill text={c.lifted ? "Lifted" : c.kind === "HOLIDAY" ? "Holiday" : "Emergency"} tone={c.lifted ? "neutral" : c.kind === "HOLIDAY" ? "info" : "danger"} />
          <Body>{c.reason}</Body>
          <Body tone="muted">{`By ${c.createdByName}${c.lifted ? ` · lifted by ${c.lifted.byName}: ${c.lifted.reason}` : ""}`}</Body>
          {!c.lifted ? <Button label="Lift closure" variant="secondary" onPress={() => setOpen({ kind: "lift", closure: c })} /> : null}
        </Card>
      ))}

      <SectionTitle>Weekly offs</SectionTitle>
      {list.data.weeklyOffs.length === 0 ? <Body tone="muted">No weekly offs.</Body> : null}
      {list.data.weeklyOffs.map((w) => (
        <Card key={w.id} title={`Every ${WEEKDAYS[w.weekday - 1]} · ${w.mealName ?? "Whole day"}`}>
          <Body tone="muted">{`From ${formatDay(w.effectiveFrom)}${w.effectiveUntil ? ` until ${formatDay(w.effectiveUntil)}` : ""} · ${w.reason}`}</Body>
          {w.effectiveUntil === null ? <Button label="End weekly off" variant="secondary" onPress={() => setOpen({ kind: "end", weeklyOff: w })} /> : <Pill text="Ended" tone="neutral" />}
        </Card>
      ))}

      {open?.kind === "closure" ? <ClosureSheet messId={messId} today={today} mealTypes={mealTypes} onClose={close} /> : null}
      {open?.kind === "weekly" ? <WeeklySheet messId={messId} today={today} mealTypes={mealTypes} onClose={close} /> : null}
      {open?.kind === "lift" ? <LiftSheet messId={messId} closure={open.closure} onClose={close} /> : null}
      {open?.kind === "end" ? <EndSheet messId={messId} today={today} weeklyOff={open.weeklyOff} onClose={close} /> : null}
    </Page>
  );
}

/** A closure changes what is published, served and billed: every cached read of the mess is refreshed. */
function useSave<T>(messId: string, run: (v: T) => Promise<unknown>, done: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      done();
      void qc.invalidateQueries({ queryKey: ["mess", messId] });
    },
  });
}

function MealChoice({ mealTypes, chosen, setChosen }: { mealTypes: MealTypeResponse[]; chosen: string[]; setChosen: (v: string[]) => void }) {
  return (
    <ChipRow>
      <Chip label="Whole day" on={chosen.length === 0} onPress={() => setChosen([])} />
      {mealTypes.map((t) => (
        <Chip key={t.id} label={t.name} on={chosen.includes(t.id)} onPress={() => setChosen(chosen.includes(t.id) ? chosen.filter((id) => id !== t.id) : [...chosen, t.id])} />
      ))}
    </ChipRow>
  );
}

const Problem = ({ text, error }: { text: string | null; error: unknown }) => (text || error ? <Body tone="error">{text ?? describeError(error).message}</Body> : null);
const REASON_NEEDED = "Give a reason (at least 3 characters)";

function ClosureSheet({ messId, today, mealTypes, onClose }: { messId: string; today: string; mealTypes: MealTypeResponse[]; onClose: () => void }) {
  const [kind, setKind] = useState<DatedClosureKind>("HOLIDAY");
  const [date, setDate] = useState(addDays(today, 1));
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave(messId, () => createClosure(messId, { date, kind, wholeDay: chosen.length === 0, mealTypeIds: chosen, reason: reason.trim() }), onClose);
  const pick = (k: DatedClosureKind) => {
    setKind(k);
    setDate(k === "EMERGENCY" ? today : addDays(today, 1));
  };
  function submit() {
    const wrong = !isDate(date) ? "Enter a date as YYYY-MM-DD" : kind === "EMERGENCY" && date > today ? "An emergency closure is for today or an earlier day" : kind === "HOLIDAY" && date < today ? "A past day can only be recorded as an emergency" : reason.trim().length < 3 ? REASON_NEEDED : null;
    setProblem(wrong);
    if (!wrong) save.mutate(undefined);
  }
  return (
    <Sheet title="Close a day or meal" onClose={save.isPending ? () => {} : onClose}>
      <ChipRow>
        <Chip label="Holiday" on={kind === "HOLIDAY"} onPress={() => pick("HOLIDAY")} />
        <Chip label="Emergency" on={kind === "EMERGENCY"} onPress={() => pick("EMERGENCY")} />
      </ChipRow>
      <Field label="Date" hint="YYYY-MM-DD" value={date} onChangeText={setDate} />
      <MealChoice mealTypes={mealTypes} chosen={chosen} setChosen={setChosen} />
      <Field label="Reason" maxLength={300} value={reason} onChangeText={setReason} />
      <Body tone="muted">{kind === "HOLIDAY" ? CREDIT : NO_CREDIT}</Body>
      <Problem text={problem} error={save.error} />
      <Button label="Record closure" onPress={submit} busy={save.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} />
    </Sheet>
  );
}

function WeeklySheet({ messId, today, mealTypes, onClose }: { messId: string; today: string; mealTypes: MealTypeResponse[]; onClose: () => void }) {
  const [weekday, setWeekday] = useState(7);
  const [from, setFrom] = useState(addDays(today, 1));
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave(messId, () => createWeeklyOff(messId, { weekday, effectiveFrom: from, wholeDay: chosen.length === 0, mealTypeIds: chosen, reason: reason.trim() }), onClose);
  function submit() {
    const wrong = !isDate(from) || from <= today ? "Starts tomorrow at the earliest" : reason.trim().length < 3 ? REASON_NEEDED : null;
    setProblem(wrong);
    if (!wrong) save.mutate(undefined);
  }
  return (
    <Sheet title="Add a weekly off" onClose={save.isPending ? () => {} : onClose}>
      <ChipRow>
        {WEEKDAYS.map((d, i) => (
          <Chip key={d} label={d.slice(0, 3)} accessibilityLabel={d} on={weekday === i + 1} onPress={() => setWeekday(i + 1)} />
        ))}
      </ChipRow>
      <Field label="Starting from" hint="YYYY-MM-DD" value={from} onChangeText={setFrom} />
      <MealChoice mealTypes={mealTypes} chosen={chosen} setChosen={setChosen} />
      <Field label="Reason" maxLength={300} value={reason} onChangeText={setReason} />
      <Body tone="muted">{CREDIT}</Body>
      <Problem text={problem} error={save.error} />
      <Button label="Save weekly off" onPress={submit} busy={save.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} />
    </Sheet>
  );
}

function LiftSheet({ messId, closure, onClose }: { messId: string; closure: MealClosureView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave(messId, () => liftClosure(messId, closure.id, reason.trim()), onClose);
  return (
    <Sheet title={`Reopen ${closure.mealName ?? "the whole day"} on ${formatDay(closure.date)}?`} onClose={save.isPending ? () => {} : onClose}>
      <Body>The meal is open again: it can be published and served. The closure stays in the history with your reason.</Body>
      <Field label="Reason" maxLength={300} value={reason} onChangeText={setReason} />
      <Problem text={problem} error={save.error} />
      <Button label="Confirm lift" busy={save.isPending} onPress={() => (reason.trim().length < 3 ? setProblem(REASON_NEEDED) : (setProblem(null), save.mutate(undefined)))} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} />
    </Sheet>
  );
}

function EndSheet({ messId, today, weeklyOff, onClose }: { messId: string; today: string; weeklyOff: WeeklyOffView; onClose: () => void }) {
  const earliest = weeklyOff.effectiveFrom > today ? addDays(weeklyOff.effectiveFrom, -1) : today;
  const [until, setUntil] = useState(earliest);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave(messId, () => endWeeklyOff(messId, weeklyOff.id, until), onClose);
  return (
    <Sheet title={`End the ${WEEKDAYS[weeklyOff.weekday - 1]} weekly off`} onClose={save.isPending ? () => {} : onClose}>
      <Field label="Last day it applies" hint="YYYY-MM-DD" value={until} onChangeText={setUntil} />
      <Body tone="muted">Days up to and including this date stay closed. It cannot be undone; add a new weekly off if needed.</Body>
      <Problem text={problem} error={save.error} />
      <Button label="Confirm end" busy={save.isPending} onPress={() => (!isDate(until) || until < earliest ? setProblem(`Choose ${formatDay(earliest)} or later`) : (setProblem(null), save.mutate(undefined)))} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} />
    </Sheet>
  );
}
