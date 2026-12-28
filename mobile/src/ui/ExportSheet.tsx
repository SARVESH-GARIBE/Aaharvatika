import { useState } from "react";
import { View } from "react-native";
import { describeError } from "../lib/errors";
import { downloadAndShare, EXPORT_FORMATS, type ExportFormat } from "../lib/files";
import { Body, Button, Chip, Sheet } from "./components";

/**
 * Choose CSV, Excel or PDF, then the file is fetched from the server and handed to Android's share sheet (save it to
 * Drive or Files, send it on WhatsApp or by email). `describe` says in words what the file will hold, so nobody exports
 * something other than what they are looking at.
 */
export function ExportSheet({ title, describe, path, query, baseName, onClose }: { title: string; describe: string; path: string; query: Record<string, string | undefined>; baseName: string; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>("pdf");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const { name, result } = await downloadAndShare(path, { ...query, format }, `${baseName}.${format}`, title);
      setDone(result === "shared" ? `${name} is ready. Choose where to save or send it.` : `${name} was made, but this phone cannot share files.`);
    } catch (err) {
      setProblem(describeError(err).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={title} onClose={busy ? () => undefined : onClose}>
      <Body tone="muted">{describe}</Body>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {EXPORT_FORMATS.map((f) => (
          <Chip key={f.format} label={f.label} on={format === f.format} accessibilityLabel={`Export as ${f.label}`} onPress={() => setFormat(f.format)} />
        ))}
      </View>
      <Body tone="muted">{EXPORT_FORMATS.find((f) => f.format === format)?.hint ?? ""}</Body>
      {problem ? <Body tone="error">{problem}</Body> : null}
      {done ? <Body>{done}</Body> : null}
      <Button label={done ? "Export again" : "Export"} onPress={() => void run()} busy={busy} />
      <Button label="Close" variant="secondary" onPress={onClose} disabled={busy} />
    </Sheet>
  );
}
