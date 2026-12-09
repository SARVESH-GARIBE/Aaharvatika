/**
 * Draws a QR code from the server's module matrix (rows of "0"/"1") as one SVG path. No image, no HTML string and no
 * third-party code: the token never leaves this page. A 4-module quiet zone keeps it scannable on screen and on paper.
 */
export function QrCode({ rows, label, className = "size-64" }: { rows: string[]; label: string; className?: string }) {
  const size = rows.length;
  const quiet = 4;
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) if (row[x] === "1") d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  });
  const total = size + quiet * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${total} ${total}`} shapeRendering="crispEdges" className={`bg-white ${className}`}>
      <rect width={total} height={total} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
