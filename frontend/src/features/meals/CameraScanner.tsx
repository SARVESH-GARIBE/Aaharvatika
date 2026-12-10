import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";

/** How often a video frame is decoded. */
const FRAME_MS = 200;
/** A code that stays in view is read once; it counts again only after it was out of view this long. */
const AWAY_MS = 2_500;

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };

/** The browser's own QR detector (Chrome on Android) when it has one; otherwise the small jsQR decoder (D8: iOS). */
async function createDecoder(): Promise<(video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | null>> {
  const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats?.())?.includes("qr_code")) {
    const detector = new Native({ formats: ["qr_code"] });
    return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import("jsqr"); // loaded only when the camera is opened
  return async (video, canvas) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

function cameraProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera access was refused. Allow the camera for this site in the browser settings, or type the code.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this device. Use a scanner or type the code.";
  if (name === "NotReadableError") return "The camera is being used by another app. Close it and try again.";
  return "The camera could not be started. Use a scanner or type the code.";
}

/**
 * Reads meal-pass QR codes with the device camera (kitchen phones and tablets without a hardware scanner). Each code
 * read is handed to `onCode`, exactly like a scanner typing it; the page's own checks (pass format, repeat scans, one
 * request at a time) still apply. Nothing is decoded while `paused` (a scan is being checked). The camera stops when
 * closed or when the page is left.
 */
export function CameraScanner({ onCode, paused }: { onCode: (code: string) => void; paused: boolean }) {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const pausedRef = useRef(paused);
  const onCodeRef = useRef(onCode);
  pausedRef.current = paused;
  onCodeRef.current = onCode;
  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const seen = { text: "", at: 0 };

    void (async () => {
      try {
        const granted = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        // Closed (or the page left) while the browser was still granting the camera: release it at once.
        if (stopped || !video.current) {
          granted.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = granted;
        video.current.srcObject = stream;
        await video.current.play();
        const decode = await createDecoder();
        const tick = async () => {
          if (stopped || !video.current) return;
          // While a scan is being checked the code is not decoded, but it still counts as in view: a slow answer
          // must not make the same pass look new and send it again.
          if (pausedRef.current) {
            if (seen.text) seen.at = Date.now();
          } else {
            const text = await decode(video.current, canvas).catch(() => null);
            const now = Date.now();
            if (text) {
              const fresh = text !== seen.text || now - seen.at > AWAY_MS;
              seen.text = text;
              seen.at = now;
              if (fresh && !stopped) onCodeRef.current(text);
            }
          }
          timer = setTimeout(() => void tick(), FRAME_MS);
        };
        void tick();
      } catch (error) {
        if (!stopped) {
          setProblem(cameraProblem(error));
          setOpen(false);
        }
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open]);

  if (!supported) return null;
  return (
    <div className="space-y-3">
      <Button
        onClick={() => {
          setProblem(null);
          setOpen((o) => !o);
        }}
        aria-pressed={open}
      >
        {open ? "Stop camera" : "Scan with camera"}
      </Button>
      {problem ? <p className="text-sm text-red-800">{problem}</p> : null}
      {open ? (
        <div className="overflow-hidden rounded-lg border border-line bg-black">
          <video ref={video} muted playsInline aria-label="Camera view" className="mx-auto max-h-80 w-full object-contain" />
        </div>
      ) : null}
    </div>
  );
}
