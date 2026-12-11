/** Placeholder rows while data loads. Screen readers hear one "loading" message instead. */
export function ListSkeleton({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex h-14 items-center gap-4 rounded-xl border border-line bg-white px-4 shadow-card">
          <div className="size-8 animate-pulse rounded-full bg-line" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-1/3 animate-pulse rounded-full bg-line" />
            <div className="h-2.5 w-1/2 animate-pulse rounded-full bg-line/70" />
          </div>
        </div>
      ))}
    </div>
  );
}
