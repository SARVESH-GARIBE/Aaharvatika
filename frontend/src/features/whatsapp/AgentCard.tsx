import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { describeError } from "../../lib/errors";
import { Section } from "../billing/ui";
import { useAgentStatus, useSetAgent } from "./agent.queries";

const n = (v: number) => v.toLocaleString("en-IN");

/** The mess's WhatsApp AI switch, its shared limits and today's use. Keyword commands do not depend on it. */
export function AgentCard({ messId, canManage }: { messId: string; canManage: boolean }) {
  const q = useAgentStatus(messId);
  const set = useSetAgent(messId);
  const s = q.data;
  return (
    <Section title="WhatsApp AI replies">
      {q.isPending ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {q.isError ? (
        <div className="space-y-2">
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : null}
      {s ? (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={s.enabled && s.available && s.connected ? "success" : s.enabled ? "warning" : "neutral"}>
              {s.enabled && !s.connected ? "On, but paused" : s.enabled && s.available ? "On" : s.enabled ? "On, but unavailable" : "Off"}
            </Badge>
            {canManage ? (
              <Button role="switch" aria-checked={s.enabled} aria-label="AI replies for this mess" variant={s.enabled ? "secondary" : "primary"} disabled={set.isPending || (!s.enabled && !s.connected)} onClick={() => set.mutate(!s.enabled)}>
                {s.enabled ? "Turn off" : "Turn on"}
              </Button>
            ) : null}
          </div>
          <p className="text-slate-700">
            Lets people ask questions in their own words. The AI only picks which answer to give; the answer itself comes from your records. Keyword
            commands (MENU, DUES, HELP…) work whether this is on or off.
          </p>
          {!s.connected ? (
            <p className="text-amber-800">Connect your WhatsApp Business number above before turning on AI replies. They are sent from that number.</p>
          ) : null}
          {!s.available ? <p className="text-amber-800">AI replies are switched off on the server, so only keyword commands are answered for now.</p> : null}
          {set.isError ? <p className="text-red-800">{describeError(set.error).message}</p> : null}
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-md bg-canvas px-3 py-2">
              <dt className="text-xs text-slate-600">AI messages today</dt>
              <dd className="text-xl font-semibold">{`${n(s.today.messages)} of ${n(s.limits.perMessPerDay)}`}</dd>
            </div>
            <div className="rounded-md bg-canvas px-3 py-2">
              <dt className="text-xs text-slate-600">AI tokens today</dt>
              <dd className="text-xl font-semibold">{`${n(s.today.tokens)} of ${n(s.limits.perMessTokensPerDay)}`}</dd>
            </div>
          </dl>
          <p className="text-xs text-slate-600">
            {`Shared by everyone writing to your mess. One person: ${s.limits.perSenderPerMinute} a minute, ${s.limits.perSenderPerDay} a day. You have your own, larger limit. Over a limit the AI stops and keyword commands keep working. Other messages then get the keyword help (students at most once an hour), and kitchen staff get no reply. Your own AI questions on WhatsApp also count toward your dashboard assistant's daily limit. Counts reset at midnight UTC.`}
          </p>
        </div>
      ) : null}
    </Section>
  );
}
