import { AUTO_MESSAGE_KEYS, AUTO_MESSAGE_LABELS, type AutoMessagesResponse, type AutoMessageSettings } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { Section } from "../billing/ui";

const path = (messId: string) => `/messes/${messId}/whatsapp/auto-messages`;

/** One switch for each message that goes to students by itself. All off until the messwala turns them on. */
export function AutoMessagesCard({ messId }: { messId: string }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "whatsapp", "auto-messages"] as const;
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => api<AutoMessagesResponse>(path(messId), { signal }), refetchInterval: 60_000 });
  const set = useMutation({
    mutationFn: (settings: AutoMessageSettings) => api<AutoMessagesResponse>(path(messId), { method: "PUT", body: settings }),
    onSuccess: (data) => qc.setQueryData(key, data),
  });
  const data = q.data;
  return (
    <Section title="Automatic messages">
      {q.isPending ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {q.isError ? (
        <div className="space-y-2">
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : null}
      {data ? (
        <div className="space-y-3 text-sm">
          <p className="text-slate-700">
            {`${data.reachable} of ${data.students} students can be reached now. WhatsApp only lets us message a student for 24 hours after they last wrote to the mess, so the other ${data.students - data.reachable} are skipped until they write again.`}
          </p>
          <ul className="divide-y divide-slate-200">
            {AUTO_MESSAGE_KEYS.map((k) => {
              const on = data.settings[k];
              return (
                <li key={k} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <p className="font-medium">{AUTO_MESSAGE_LABELS[k].label}</p>
                    <p className="text-xs text-slate-600">{AUTO_MESSAGE_LABELS[k].hint}</p>
                  </div>
                  <Button role="switch" aria-checked={on} aria-label={AUTO_MESSAGE_LABELS[k].label} variant={on ? "primary" : "secondary"} disabled={set.isPending} onClick={() => set.mutate({ ...data.settings, [k]: !on })}>
                    {on ? "On" : "Off"}
                  </Button>
                </li>
              );
            })}
          </ul>
          {set.isError ? <p className="text-red-800">{describeError(set.error).message}</p> : null}
        </div>
      ) : null}
    </Section>
  );
}
