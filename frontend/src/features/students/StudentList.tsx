import type { StudentResponse } from "@aaharvatika/shared";
import { Link } from "react-router";
import { buttonClass } from "../../components/ui/styles";
import { formatDate, formatPhone } from "../../lib/format";
import { StudentStatusBadge, WhatsAppBadge } from "./StatusBadge";

const columns = "md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_9rem_11rem_7rem_4.5rem]";

/**
 * One row per student. On a phone each row is a small card with labelled lines; from the
 * medium breakpoint up the same markup becomes a table-like grid under a header row.
 */
export function StudentList({ students, messId }: { students: StudentResponse[]; messId: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-white shadow-card">
      <div aria-hidden="true" className={`hidden gap-4 border-b border-line bg-canvas/70 px-5 py-3 text-xs font-semibold uppercase tracking-wider text-slate-600 md:grid ${columns}`}>
        <span>Name</span>
        <span>Phone</span>
        <span>Status</span>
        <span>WhatsApp</span>
        <span>Enrolled</span>
        <span className="sr-only">Details</span>
      </div>
      <ul className="divide-y divide-line">
        {students.map((student) => {
          const href = `/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(student.id)}`;
          return (
          <li key={student.id} className={`grid gap-1 px-5 py-4 transition-colors hover:bg-canvas/60 md:items-center md:gap-4 ${columns}`}>
            <Link
              to={href}
              className="truncate text-base font-medium text-charcoal underline-offset-4 transition-colors hover:text-brand-700 hover:underline"
            >
              {student.name}
            </Link>
            <span className="text-sm text-slate-700">
              <span className="text-slate-600 md:hidden">Phone: </span>
              {formatPhone(student.phone)}
            </span>
            <span>
              <StudentStatusBadge status={student.status} />
            </span>
            <span>
              <WhatsAppBadge confirmed={student.whatsappConfirmed} />
            </span>
            <span className="text-sm text-slate-600">
              <span className="text-slate-600 md:hidden">Enrolled: </span>
              {formatDate(student.enrolledAt)}
            </span>
            <Link to={href} aria-label={`View ${student.name}`} className={`${buttonClass("secondary", "xs")} mt-1 justify-self-start md:mt-0 md:justify-self-end`}>
              View
            </Link>
          </li>
          );
        })}
      </ul>
    </div>
  );
}
