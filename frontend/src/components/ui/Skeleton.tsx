/** Placeholder rows while data loads. Screen readers hear one "loading" message instead. */
export function ListSkeleton({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="h-16 animate-pulse rounded-lg bg-slate-200/70" />
      ))}
    </div>
  );
}
