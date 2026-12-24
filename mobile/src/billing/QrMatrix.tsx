import { View } from "react-native";

/**
 * Draws the server's QR module matrix (rows of "0"/"1") with plain Views: one View per run of dark modules, a white
 * quiet zone of 4 modules around it. No image, no third-party code, and the UPI link never leaves the server response.
 */
export function runsOf(row: string): { start: number; length: number }[] {
  const runs: { start: number; length: number }[] = [];
  let start = -1;
  for (let x = 0; x <= row.length; x++) {
    const dark = x < row.length && row[x] === "1";
    if (dark && start < 0) start = x;
    if (!dark && start >= 0) {
      runs.push({ start, length: x - start });
      start = -1;
    }
  }
  return runs;
}

export function QrMatrix({ rows, label, size = 240 }: { rows: string[]; label: string; size?: number }) {
  const quiet = 4;
  const total = rows.length + quiet * 2;
  const module = Math.max(1, Math.floor(size / total));
  const px = module * total;
  return (
    <View accessibilityRole="image" accessibilityLabel={label} style={{ width: px, height: px, backgroundColor: "#fff" }}>
      {rows.map((row, y) =>
        runsOf(row).map((r) => (
          <View key={`${y}-${r.start}`} style={{ position: "absolute", left: (r.start + quiet) * module, top: (y + quiet) * module, width: r.length * module, height: module, backgroundColor: "#000" }} />
        )),
      )}
    </View>
  );
}
