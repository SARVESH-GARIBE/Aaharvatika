import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { formatDateTime } from "../../lib/format";
import { absoluteUrl } from "./delivery.api";

/**
 * Shows a student link once. The server keeps only its hash, so a lost link is revoked and made again. Sharing is by
 * copy, or through the messwala's own WhatsApp (a wa.me link they tap themselves): nothing is sent from the server.
 */
export function LinkDialog({ title, path, expiresAt, intro, studentName, phone, message, onClose }: { title: string; path: string; expiresAt: string; intro: string; studentName: string; phone?: string | undefined; message: string; onClose: () => void }) {
  const toast = useToast();
  const url = absoluteUrl(path);
  const digits = (phone ?? "").replace(/\D/g, "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.show("success", "Link copied.");
    } catch {
      toast.show("error", "Could not copy. Select the link and copy it.");
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-700">
        <p>
          {intro} <strong>{studentName}</strong>. It works until {formatDateTime(expiresAt)}. It is shown only now: if you lose it, withdraw it and make a new one.
        </p>
        <input readOnly aria-label="Link" value={url} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs" />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => void copy()}>
            Copy link
          </Button>
          {digits ? (
            <a href={`https://wa.me/${digits}?text=${encodeURIComponent(`${message} ${url}`)}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-charcoal shadow-sm hover:bg-canvas">
              Share on WhatsApp
            </a>
          ) : null}
        </div>
        <p className="text-xs text-slate-600">Anyone with the link can open it, so send it only to this student. Opening WhatsApp here only prepares a message in your own app; you press send.</p>
      </div>
      <div className="mt-6 flex justify-end">
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}
