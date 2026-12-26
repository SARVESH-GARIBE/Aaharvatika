import type { PaymentScanFailure, PaymentScanResponse, ReceiptUploadRequest } from "@aaharvatika/shared";
import { EXPENSE_LIMITS } from "@aaharvatika/shared";
import type { Logger } from "pino";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { assessPhoto, acceptPhoto, forOcr, turned } from "../expenses/receipt-image.js";
import type { OcrEngine } from "../expenses/receipt-ocr.js";
import { parsePaymentProof } from "./payment-proof-parser.js";

const UNREADABLE = "No text could be read from this picture. Use the whole screenshot, or a photo in good light, or enter the payment by hand.";
const SERVICE_ERROR = "The reader had a problem just now, which is not a fault of your picture. Try again in a moment, or enter the payment by hand.";
const NO_DETAILS = "The picture was read, but no payment details were found in it. Make sure it is the payment confirmation, or enter the payment by hand.";
const POOR_OCR = 55;

/**
 * Reads a payment proof and returns a SUGGESTION for the payment form. It saves nothing: not the picture, not the text,
 * not a payment. The messwala still checks the values and records the payment through the ordinary payment endpoint
 * (which does its own validation, duplicate check and Idempotency-Key). Nothing from the picture is logged.
 */
export function createPaymentScanService(prisma: PrismaClient, deps: { ocr: OcrEngine; logger?: Logger; clock?: () => Date }) {
  return {
    async scan(tenant: TenantContext, input: ReceiptUploadRequest): Promise<PaymentScanResponse> {
      const uploaded = Buffer.from(input.data, "base64");
      if (uploaded.length > EXPENSE_LIMITS.maxImageBytes) throw new AppError(413, "IMAGE_TOO_LARGE", "The photo is too large");
      const photo = await acceptPhoto(uploaded, input.mimeType); // checked by content, decoded once, HEIC/WebP made JPEG
      const failed = (why: string, reason: PaymentScanFailure): PaymentScanResponse => ({ status: "FAILED", draft: { amountPaise: null, receivedOn: null, reference: null, method: null }, warnings: [why], reason });
      // A screenshot is judged by what is read from it, not by a photo-quality check: that check suits crumpled paper, not a phone screen.
      const looksBad = !(await assessPhoto(photo.data)).readable;

      let image: Buffer;
      let read;
      try {
        image = await forOcr(photo.data);
        read = await deps.ocr.recognize(image);
        // A sideways screenshot reads badly; try the other ways up and keep a clearly better reading.
        if (read.confidence < POOR_OCR) {
          for (const degrees of [90, 270, 180] as const) {
            const next = await deps.ocr.recognize(await turned(image, degrees));
            if (next.confidence > read.confidence + 10) read = next;
            if (read.confidence >= 70) break;
          }
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        deps.logger?.warn({ messId: tenant.messId, bytes: photo.data.length }, "Payment proof OCR failed"); // never the text or the error text
        return failed(SERVICE_ERROR, "SERVICE_ERROR");
      }

      // The text is used whole: the per-word reliability filter made for bills throws away exactly the line that holds a
      // large rupee amount (the rupee sign lowers its confidence). Every value is shown for review anyway.
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: mess.timeZone }).format(deps.clock?.() ?? new Date());
      let { draft, warnings } = parsePaymentProof(read.text, today);

      // Large type is often skipped by the page-layout pass: look again for loose text and fill only what is still missing.
      if (draft.amountPaise === null || draft.reference === null) {
        try {
          const again = parsePaymentProof((await deps.ocr.recognize(image, { pageMode: "sparse" })).text, today);
          const merged = {
            amountPaise: draft.amountPaise ?? again.draft.amountPaise,
            receivedOn: draft.receivedOn ?? again.draft.receivedOn,
            reference: draft.reference ?? again.draft.reference,
            method: draft.method ?? again.draft.method,
          };
          if (JSON.stringify(merged) !== JSON.stringify(draft)) {
            warnings = warnings.filter((w) => !(merged.amountPaise !== null && w.includes("amount")) && !(merged.reference !== null && w.includes("reference")) && !(merged.receivedOn !== null && w.includes("date")));
            draft = merged;
          }
        } catch {
          /* the first reading stands */
        }
      }

      const found = [draft.amountPaise, draft.receivedOn, draft.reference].filter((v) => v !== null).length;
      if (found === 0) {
        const noText = read.text.replace(/\s/g, "").length < 10 || looksBad;
        const out = failed(noText ? UNREADABLE : NO_DETAILS, noText ? "UNREADABLE_IMAGE" : "NO_PAYMENT_DETAILS");
        if (!noText) out.warnings.push(...warnings.filter((w) => /more than one|several/i.test(w))); // e.g. two amounts: say so
        return out;
      }
      return { status: draft.amountPaise !== null && found >= 2 ? "OK" : "PARTIAL", draft, warnings };
    },
  };
}

export type PaymentScanService = ReturnType<typeof createPaymentScanService>;
