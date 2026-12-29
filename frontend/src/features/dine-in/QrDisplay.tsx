import QRCode from "qrcode";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { drawPoster } from "./poster";

/**
 * The kitchen QR on screen, with the two things anyone who holds it needs: the printable poster as an image, and a
 * print window (where "Save as PDF" gives the PDF). Used by the messwala and by the kitchen staff, so both print the
 * same page. `children` are extra buttons for the messwala (replace, turn off, notify).
 */
export function QrDisplay({ messName, url, children }: { messName: string; url: string; children?: ReactNode }) {
  const toast = useToast();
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

  const slug = messName.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "mess";
  const download = async () => {
    const png = await drawPoster({ messName, url });
    if (!png) return;
    const a = document.createElement("a");
    a.href = png;
    a.download = `kitchen-qr-${slug}.png`;
    a.click();
  };
  const print = async () => {
    const png = await drawPoster({ messName, url });
    if (!png) return;
    const w = window.open("", "_blank");
    if (!w) {
      toast.show("error", "Your browser blocked the print window. Allow pop-ups for this site, or download the image.");
      return;
    }
    w.document.write(`<!doctype html><title>Kitchen QR</title><style>@page{size:A4;margin:0}html,body{margin:0}img{display:block;width:100%;height:auto}</style><img src="${png}" alt="">`);
    w.document.close();
    w.addEventListener("load", () => w.print());
    setTimeout(() => w.print(), 400);
  };

  return (
    <div className="space-y-4">
      {image ? <img src={image} alt={`Kitchen QR code for ${messName}`} className="size-56 rounded-lg border border-line bg-white" /> : <ListSkeleton label="Drawing the QR code…" rows={1} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void download()}>
          Download image
        </Button>
        <Button onClick={() => void print()}>Print or save as PDF</Button>
        {children}
      </div>
    </div>
  );
}
