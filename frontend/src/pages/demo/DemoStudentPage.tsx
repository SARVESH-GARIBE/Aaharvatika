import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router";
import { ArrowUpIcon, LogoMark } from "../../components/ui/icons";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { formatPaise } from "../../features/billing/money";
import { dishes, MEALS, MESS_NAME } from "../../features/demo/demo-data";
import { demoHome, demoRole, isDemo } from "../../features/demo/demo-mode";
import { cancelSkip, currentMeal, demoState, fakeQrRows, issueDemoPass, simulateMessage, skipMeal, studentBalance } from "../../features/demo/demo-server";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { QrCode } from "../../features/meals/QrCode";

/** What the mess's reply shows; "student" messages and short replies are plain text. */
type Card = { kind: "menu"; date: string } | { kind: "pass"; token: string } | { kind: "bill"; balancePaise: number };
interface Bubble {
  from: "student" | "mess";
  at: Date;
  text: string;
  card?: Card;
}

/** Faint dot pattern on the chat's paper colour (CSS only, no image). */
const WALLPAPER = {
  backgroundColor: "#efeae2",
  backgroundImage: "radial-gradient(rgba(120,100,80,0.13) 1px, transparent 1.5px), radial-gradient(rgba(120,100,80,0.09) 1px, transparent 1.5px)",
  backgroundSize: "22px 22px, 22px 22px",
  backgroundPosition: "0 0, 11px 11px",
};
const timeOf = (at: Date) => at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const dayOf = (at: Date) => (at.toDateString() === new Date().toDateString() ? "Today" : at.toLocaleDateString("en-IN", { day: "numeric", month: "short" }));
const initials = (name: string) => name.split(" ").map((p) => p[0]).join("").slice(0, 2);

/** What a student would see on WhatsApp. A SIMULATION: nothing is sent to any phone. */
export function DemoStudentPage() {
  if (!isDemo()) return <Navigate to="/demo" replace />;
  return <Simulator />;
}

function Simulator() {
  const s = demoState();
  const students = s.students.filter((x) => x.status === "ACTIVE" && x.whatsappConfirmed);
  const [studentId, setStudentId] = useState(students[0]!.id);
  const [chat, setChat] = useState<Bubble[]>([]);
  const student = students.find((x) => x.id === studentId)!;
  const meal = currentMeal();
  const mealName = meal.name.toLowerCase();

  // Keep the newest message in view.
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat]);

  const say = (asked: string, reply: string, card?: Card) =>
    setChat((c) => [...c, { from: "student", at: new Date(), text: asked }, { from: "mess", at: new Date(), text: reply, ...(card ? { card } : {}) }]);

  function menu() {
    say("MENU", "Today's menu", { kind: "menu", date: s.today });
  }
  function pass() {
    if (!s.plans[student.planIndex]!.mealIdx.includes(MEALS.indexOf(meal))) return say("PASS", `Your plan does not include ${mealName}.`);
    const token = issueDemoPass(studentId, meal.id);
    simulateMessage(studentId, "MEAL_PASS", meal.name);
    say("PASS", `Your ${mealName} pass (simulated).`, { kind: "pass", token });
  }
  function skip() {
    say(`SKIP ${meal.name.toUpperCase()}`, skipMeal(studentId, meal.id) ? `${meal.name} is skipped for today (simulated).` : `It is too late to skip ${mealName}: the cutoff is 2 hours before it starts.`);
  }
  function unskip() {
    cancelSkip(studentId, meal.id);
    say("CANCEL SKIP", `You are down for ${mealName} again (simulated).`);
  }
  function bill() {
    say("BILL", "Your account", { kind: "bill", balancePaise: studentBalance(studentId) });
  }

  return (
    // The height leaves the body's bottom padding free for the DEMO MODE button.
    <main className="mx-auto flex h-[calc(100dvh-3.5rem)] min-h-[34rem] w-full max-w-md flex-col gap-3 sm:py-4">
      <div className="space-y-2 px-3 pt-3 sm:px-0 sm:pt-0">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="text-base font-semibold text-charcoal sm:text-lg">Student WhatsApp preview</h1>
          <Link to={demoHome(demoRole()!)} className={`${linkClass} shrink-0 text-sm`}>
            Back to the dashboard
          </Link>
        </div>
        <p className="text-xs text-slate-600">Simulation only: no message leaves this page. Students have no app login.</p>
        <div className="flex items-center gap-2">
          <label htmlFor="demo-student" className={`${labelClass} shrink-0`}>
            Fictional student
          </label>
          <select id="demo-student" className={`${inputClass} min-w-0 flex-1`} value={studentId} onChange={(e) => (setStudentId(e.target.value), setChat([]))}>
            {students.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <section aria-label="Simulated WhatsApp chat" className="flex min-h-0 flex-1 flex-col overflow-hidden border-line shadow-raised sm:rounded-2xl sm:border">
        <header className="flex items-center gap-3 bg-[#075e54] px-3 py-2.5 text-white">
          <LogoMark className="size-9 shrink-0 rounded-full ring-2 ring-white/30" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-semibold">Aaharvatika</p>
            <p className="truncate text-xs text-white/80">
              {student.name} · {MESS_NAME}
            </p>
          </div>
          <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-white/20 text-xs font-semibold">
            {initials(student.name)}
          </span>
          <span className="shrink-0 rounded-full bg-warning-700 px-2 py-0.5 text-[0.625rem] font-bold tracking-wide">DEMO</span>
        </header>

        <div ref={log} role="log" aria-label="Simulated chat" tabIndex={0} style={WALLPAPER} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-3">
          <p className="mx-auto w-fit max-w-[90%] rounded-lg bg-[#fdf4c5] px-3 py-1.5 text-center text-xs text-slate-700 shadow-sm">
            This conversation is simulated with fictional data. {chat.length === 0 ? "Choose a quick reply below." : ""}
          </p>
          {chat.map((b, i) => (
            <div key={i} className="space-y-1.5">
              {i === 0 || dayOf(chat[i - 1]!.at) !== dayOf(b.at) ? (
                <p className="mx-auto w-fit rounded-lg bg-white/90 px-3 py-1 text-xs font-medium text-slate-600 shadow-sm">{dayOf(b.at)}</p>
              ) : null}
              <Message bubble={b} />
            </div>
          ))}
        </div>

        <div className="space-y-2 bg-[#f0f2f5] p-2">
          <div role="group" aria-label="Quick replies" className="flex flex-wrap justify-center gap-1 sm:gap-1.5">
            <Reply onClick={menu}>Today's menu</Reply>
            <Reply onClick={pass}>Get meal pass</Reply>
            <Reply onClick={skip}>Skip {mealName}</Reply>
            <Reply onClick={unskip}>Cancel skip</Reply>
            <Reply onClick={bill}>Billing message</Reply>
          </div>
          {/* The composer is for show: students' commands are the quick replies above. */}
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate rounded-full bg-white px-4 py-2 text-sm text-slate-500">Typing is off in this simulation</p>
            <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-[#075e54]/45 text-white">
              <ArrowUpIcon className="size-4 rotate-90" />
            </span>
          </div>
        </div>
      </section>
    </main>
  );
}

function Reply({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="min-h-8 rounded-full border border-[#075e54]/25 bg-white px-2.5 text-xs sm:min-h-9 sm:px-3 sm:text-sm font-medium text-[#075e54] shadow-sm transition-colors hover:bg-[#e7f6f2]">
      {children}
    </button>
  );
}

function Message({ bubble: b }: { bubble: Bubble }) {
  const mine = b.from === "student";
  return (
    <div
      className={`w-fit max-w-[85%] rounded-xl px-2.5 pt-1.5 pb-1 text-sm break-words text-charcoal shadow-sm ${
        mine ? "ml-auto rounded-tr-sm bg-[#d9fdd3]" : "rounded-tl-sm bg-white"
      }`}
    >
      {b.card ? <CardBody card={b.card} title={b.text} /> : <p>{b.text}</p>}
      <p className="mt-0.5 text-right text-[0.6875rem] leading-none text-slate-500">
        {timeOf(b.at)}
        {mine ? (
          <span aria-hidden="true" className="ml-1 text-sky-600">
            ✓✓
          </span>
        ) : null}
      </p>
    </div>
  );
}

function CardBody({ card, title }: { card: Card; title: string }) {
  if (card.kind === "menu") {
    return (
      <div className="w-64 max-w-full">
        <p className="font-semibold">{title}</p>
        <p className="text-xs text-slate-500">{formatMenuDate(card.date)}</p>
        {MEALS.map((m, i) => (
          <div key={m.id} className="mt-2 border-l-2 border-brand-600 pl-2">
            <p className="flex justify-between gap-2 font-medium">
              {m.name}
              <span className="text-xs font-normal text-slate-500">
                {m.starts}–{m.ends}
              </span>
            </p>
            <p className="text-slate-700">{dishes(card.date, i).map((d) => d.name).join(", ")}</p>
          </div>
        ))}
      </div>
    );
  }
  if (card.kind === "pass") {
    return (
      <div className="w-56 max-w-full">
        <p>{title}</p>
        <div className="mt-2 rounded-lg border border-line bg-white p-2 text-center">
          <QrCode rows={fakeQrRows(card.token)} label="Simulated meal pass (not scannable)" className="mx-auto size-40" />
          <p className="mt-1 text-xs font-medium text-slate-600">Sample pass · not scannable</p>
        </div>
        <p className="mt-1.5 text-xs text-slate-500">Code</p>
        <p className="font-mono text-xs break-all">{card.token}</p>
      </div>
    );
  }
  const due = card.balancePaise > 0;
  return (
    <div className="w-56 max-w-full">
      <p className="font-semibold">{title}</p>
      <div className={`mt-1.5 rounded-lg px-3 py-2 ${due ? "bg-brand-50" : "bg-success-50"}`}>
        <p className="text-xs text-slate-600">{due ? "Amount due" : card.balancePaise < 0 ? "Credit balance" : "Settled"}</p>
        <p className={`font-mono text-xl font-semibold tabular-nums ${due ? "text-brand-700" : "text-success-900"}`}>{formatPaise(Math.abs(card.balancePaise))}</p>
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{due ? "Please pay at the mess. " : ""}Fictional amount.</p>
    </div>
  );
}
