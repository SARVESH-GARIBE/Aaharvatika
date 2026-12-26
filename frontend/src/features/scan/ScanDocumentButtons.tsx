import { useRef, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { describeError } from "../../lib/errors";
import { prepareReceipt } from "../expenses/receipt-image";

const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";

/**
 * The shared "scan or upload a document" control. It only picks and prepares the picture (shrunk and straightened for
 * sending, HEIC passed through for the server) and hands it to `read`; what is done with the answer is the caller's.
 * "Take a photo" opens the camera on a phone and falls back to the file chooser on a computer; "Upload" is the gallery
 * or a file. Nothing is submitted here.
 */
export function ScanDocumentButtons<T>({
  label,
  read,
  onRead,
  disabled,
}: {
  label: string;
  read: (photo: { mimeType: string; data: string }) => Promise<T>;
  onRead: (result: T) => void;
  disabled?: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onRead(await read(await prepareReceipt(file)));
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  }
  const change = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same picture can be chosen again after a failure
    void pick(file);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" loading={busy} disabled={disabled} onClick={() => camera.current?.click()}>
          {busy ? "Reading…" : `Take a photo of ${label}`}
        </Button>
        <Button type="button" variant="secondary" disabled={disabled || busy} onClick={() => gallery.current?.click()}>
          Upload a picture
        </Button>
      </div>
      <input ref={camera} type="file" accept={ACCEPT} capture="environment" aria-label={`Photo of ${label}`} className="sr-only" onChange={change} />
      <input ref={gallery} type="file" accept={ACCEPT} aria-label={`Upload ${label}`} className="sr-only" onChange={change} />
      {error ? <Alert tone="error">{error}</Alert> : null}
    </div>
  );
}
