import type { StudentResponse } from "@aaharvatika/shared";
import { Link } from "react-router";
import { CheckIcon, ChevronRightIcon, ClockIcon, UserOffIcon } from "../../components/ui/icons";
import { formatDate, formatPhone } from "../../lib/format";

export type StudentLayout = "cards" | "list";

const AVATARS = [
  "bg-brand-50 text-brand-700",
  "bg-[#ebf6f0] text-[#1f6a49]",
  "bg-[#fdf6e9] text-[#845a15]",
  "bg-[#eef0f7] text-[#3b4a7a]",
  "bg-[#f3ece2] text-[#5b4636]",
];

/** The same student always gets the same colour, whatever page they appear on. */
export function avatarTone(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATARS[hash % AVATARS.length] ?? AVATARS[0]!;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function Avatar({ student, size }: { student: StudentResponse; size: "md" | "sm" }) {
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full font-bold ${size === "md" ? "size-12 text-base" : "size-10 text-sm"} ${avatarTone(student.id)}`}
    >
      {initials(student.name)}
    </span>
  );
}

const PILL = "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold";

/** Active students show their WhatsApp state; others show why they are not eating here. */
function StatePill({ student }: { student: StudentResponse }) {
  if (student.status !== "ACTIVE") {
    return (
      <span className={`${PILL} bg-[#f3ece2] text-[#5b524a]`}>
        <UserOffIcon className="size-3.5" />
        {student.status === "WRONG_NUMBER" ? "Wrong number" : "Deactivated"}
      </span>
    );
  }
  return student.whatsappConfirmed ? (
    <span className={`${PILL} bg-[#ebf6f0] text-[#1f6a49]`}>
      <CheckIcon className="size-3.5" strokeWidth="2.2" />
      WhatsApp confirmed
    </span>
  ) : (
    <span className={`${PILL} bg-[#fdf6e9] text-[#845a15]`}>
      <ClockIcon className="size-3.5" strokeWidth="2.2" />
      Waiting for WhatsApp
    </span>
  );
}

interface Props {
  students: StudentResponse[];
  messId: string;
  layout: StudentLayout;
  /** Letter headings only make sense when the list is in name order. */
  groupByLetter: boolean;
}

export function StudentList({ students, messId, layout, groupByLetter }: Props) {
  const href = (student: StudentResponse) => `/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(student.id)}`;

  if (layout === "cards") {
    return (
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(16.875rem,1fr))] gap-4">
        {students.map((student) => (
          <li
            key={student.id}
            className="flex flex-col gap-3.5 rounded-3xl border border-[#efe6da] bg-white p-[1.125rem] transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_30px_-24px_rgba(37,37,37,0.45)]"
          >
            <div className="flex items-center gap-3">
              <Avatar student={student} size="md" />
              <div className="min-w-0 flex-1">
                <Link to={href(student)} className="block truncate text-base font-bold text-charcoal underline-offset-4 hover:text-brand-700 hover:underline">
                  {student.name}
                </Link>
                <p className="mt-0.5 text-[0.8125rem] text-[#5b524a] tabular-nums">{formatPhone(student.phone)}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <StatePill student={student} />
            </div>
            <div className="mt-auto flex items-center justify-between border-t border-[#f3ece2] pt-3">
              <span className="text-xs text-[#6b6158]">Since {formatDate(student.enrolledAt)}</span>
              <Link
                to={href(student)}
                aria-label={`View ${student.name}`}
                className="inline-flex min-h-8 items-center text-[0.8125rem] font-bold text-brand-700 hover:underline"
              >
                Open profile →
              </Link>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  const groups: { letter: string | null; rows: StudentResponse[] }[] = [];
  for (const student of students) {
    const letter = groupByLetter ? (student.name.trim()[0] ?? "#").toUpperCase() : null;
    const last = groups.at(-1);
    if (last && last.letter === letter) last.rows.push(student);
    else groups.push({ letter, rows: [student] });
  }

  return (
    <div className="overflow-hidden rounded-3xl border border-[#efe6da] bg-white">
      {groups.map((group, index) => (
        <div key={`${group.letter ?? "all"}-${index}`}>
          {group.letter ? (
            <p aria-hidden="true" className={`bg-cream px-[1.375rem] py-2 font-display text-[0.9375rem] font-semibold text-brand-700 ${index > 0 ? "border-t border-[#f3ece2]" : ""}`}>
              {group.letter}
            </p>
          ) : null}
          <ul>
            {group.rows.map((student, row) => (
              <li
                key={student.id}
                className={`flex flex-wrap items-center gap-x-4 gap-y-2.5 px-[1.375rem] py-3.5 transition-colors hover:bg-cream/60 ${group.letter || row > 0 ? "border-t border-[#f3ece2]" : ""}`}
              >
                <Avatar student={student} size="sm" />
                <span className="min-w-0 flex-[1_1_12.5rem]">
                  <Link to={href(student)} className="block truncate text-[0.9375rem] font-semibold text-charcoal underline-offset-4 hover:text-brand-700 hover:underline">
                    {student.name}
                  </Link>
                  <span className="text-[0.8125rem] text-[#5b524a] tabular-nums">{formatPhone(student.phone)}</span>
                </span>
                <StatePill student={student} />
                <span className="w-32 text-[0.8125rem] text-[#6b6158]">Since {formatDate(student.enrolledAt)}</span>
                <Link
                  to={href(student)}
                  aria-label={`View ${student.name}`}
                  className="grid size-9 place-items-center rounded-full text-stone-400 transition-colors hover:bg-[#f3ece2] hover:text-brand-700"
                >
                  <ChevronRightIcon className="size-[1.125rem]" strokeWidth="2" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
