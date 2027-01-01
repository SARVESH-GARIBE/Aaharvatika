import type { KitchenQrView } from "@aaharvatika/shared";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { useToast } from "../../components/ui/Toast";
import { kitchenQrAddress } from "./student-access.api";

/**
 * The Kitchen QR as an image, with its address, for printing or showing at the counter. The code holds only the site
 * address and the mess's QR token: it names the mess and identifies no student. Every student still proves their own phone.
 */
export function KitchenQrPanel({ qr, messName }: { qr: NonNullable<KitchenQrView["qr"]>; messName: string }) {
  const toast = useToast();
  const url = kitchenQrAddress(qr.token, qr.url);
  const [image, setImage] = useState<string | null>(null);

  useEffect(() => {
    setImage(null);
    let live = true;
    void QRCode.toString(url, { type: "svg", margin: 2 }).then((svg) => {
      if (live) setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    });
    return () => {
      live = false;
    };
  }, [url]);

  const download = async () => {
    try {
      const anchor = document.createElement("a");
      anchor.href = await QRCode.toDataURL(url, { width: 1024, margin: 2 });
      anchor.download = `kitchen-qr-${messName.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "mess"}.png`;
      anchor.click();
    } catch {
      toast.show("error", "Could not create the image.");
    }
  };

  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <div className="rounded-xl border border-line bg-white p-2 shadow-card">
        {image ? <img src={image} alt={`Kitchen QR code of ${messName}`} className="size-56" /> : <div className="size-56 animate-pulse rounded bg-slate-100" aria-label="Preparing the QR code" />}
      </div>
      <div className="min-w-0 space-y-2 text-center sm:text-left">
        <p className="break-all text-sm text-slate-600">{url}</p>
        <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
          <Button size="sm" onClick={() => void download()}>
            Download image
          </Button>
          <Button size="sm" onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </div>
    </div>
  );
}
