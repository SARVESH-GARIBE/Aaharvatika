import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ArrowDownIcon, ArrowUpIcon, CloseIcon } from "../../components/ui/icons";
import { inputClass } from "../../components/ui/styles";
import { ApiError } from "../../lib/api-client";
import { listStudents } from "../students/students.api";
import { FormDialog, Select, TextInput } from "../billing/ui";
import { usePartners, useTripActions } from "./delivery.queries";

const today = () => new Date().toLocaleDateString("en-CA");

/**
 * Plans one run: a partner, a day, and the students in the order they will be visited. The server refuses a student
 * who has not chosen home delivery or has no address, and says which, so that is shown as it is.
 */
export function TripPlanner({ messId, onClose, onCreated }: { messId: string; onClose: () => void; onCreated: (tripId: string) => void }) {
  const partners = usePartners(messId);
  const { create } = useTripActions(messId);
  const [partnerId, setPartnerId] = useState("");
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Array<{ id: string; name: string }>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const students = useQuery({
    queryKey: ["mess", messId, "delivery", "planner-students", search],
    queryFn: ({ signal }) => listStudents(messId, { status: "active", sort: "name", order: "asc", limit: 100, offset: 0, ...(search ? { q: search } : {}) }, signal),
  });
  // The server's reason for refusing a student ("Ravi has not chosen home delivery") names people of this mess and is
  // written for the messwala, so it is shown as it is; any other failure keeps the generic wording.
  const refusal = create.error instanceof ApiError && create.error.code === "BAD_REQUEST" ? create.error : null;
  const active = (partners.data?.items ?? []).filter((p) => p.active);
  const chosen = new Set(picked.map((p) => p.id));
  const move = (index: number, by: -1 | 1) =>
    setPicked((list) => {
      const next = [...list];
      const to = index + by;
      if (to < 0 || to >= next.length) return list;
      [next[index], next[to]] = [next[to]!, next[index]!];
      return next;
    });

  return (
    <FormDialog
      title="Plan a delivery trip"
      onClose={onClose}
      pending={create.isPending}
      error={refusal ? null : create.error}
      submitLabel="Create trip"
      submitDisabled={partners.isPending}
      onSubmit={() => {
        if (!partnerId) return setProblem("Choose a delivery partner.");
        if (picked.length === 0) return setProblem("Add at least one student.");
        setProblem(null);
        create.mutate({ partnerMemberId: partnerId, mealTypeId: null, serviceDate: date, studentIds: picked.map((p) => p.id) }, { onSuccess: (trip) => onCreated(trip.id) });
      }}
    >
      {partners.isError ? <Alert tone="error">Could not load your delivery partners.</Alert> : null}
      {!partners.isPending && !partners.isError && active.length === 0 ? <Alert tone="info">You have no delivery partners yet. Invite one from the Delivery page first.</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Delivery partner" value={partnerId} onChange={setPartnerId} options={[{ value: "", label: "Choose…" }, ...active.map((p) => ({ value: p.memberId, label: p.name ?? p.email ?? "Delivery partner" }))]} />
        <TextInput label="Day" type="date" value={date} onChange={setDate} />
      </div>

      <div>
        <p className="mb-1.5 text-sm font-medium text-charcoal">Stops, in the order of the run</p>
        {picked.length === 0 ? (
          <p className="text-xs text-slate-600">No students added yet.</p>
        ) : (
          <ol aria-label="Stops" className="divide-y divide-line rounded-xl border border-line bg-white">
            {picked.map((p, i) => (
              <li key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="w-6 text-xs font-semibold text-slate-500">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                <Button size="icon" variant="ghost" aria-label={`Move ${p.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUpIcon className="size-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Move ${p.name} down`} disabled={i === picked.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDownIcon className="size-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => setPicked((list) => list.filter((x) => x.id !== p.id))}>
                  <CloseIcon className="size-4" />
                </Button>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div>
        <label htmlFor="planner-search" className="mb-1.5 block text-sm font-medium text-charcoal">
          Add students
        </label>
        <input id="planner-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" className={inputClass} />
        <div className="mt-2 max-h-48 overflow-y-auto rounded-xl border border-line bg-white">
          {students.isPending ? (
            <p className="p-3 text-xs text-slate-600">Loading students…</p>
          ) : students.isError ? (
            <p className="p-3 text-xs text-red-700">Could not load students.</p>
          ) : students.data.items.length === 0 ? (
            <p className="p-3 text-xs text-slate-600">No active students match.</p>
          ) : (
            <ul aria-label="Students to add" className="divide-y divide-line">
              {students.data.items.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="truncate">{s.name}</span>
                  <Button size="xs" disabled={chosen.has(s.id)} onClick={() => setPicked((list) => [...list, { id: s.id, name: s.name }])}>
                    {chosen.has(s.id) ? "Added" : "Add"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="mt-1.5 text-xs text-slate-500">Only students who chose home delivery and have an address can be added to a trip. Set that on the student&apos;s page.</p>
      </div>
      {refusal ? (
        <Alert tone="error" title="This trip cannot be created">
          {refusal.message}
          {refusal.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {refusal.requestId}</span> : null}
        </Alert>
      ) : null}
      {problem ? <p role="alert" className="text-sm text-red-700">{problem}</p> : null}
    </FormDialog>
  );
}
