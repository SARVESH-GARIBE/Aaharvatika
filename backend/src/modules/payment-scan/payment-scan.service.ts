import type { PaymentScanResponse, ReceiptUploadRequest } from "@aaharvatika/shared";
import { EXPENSE_LIMITS } from "@aaharvatika/shared";
import type { Logger } from "pino";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { assessPhoto, acceptPhoto, forOcr, turned } from "../expenses/receipt-image.js";
import { reliableRead } from "../expenses/receipt-checks.js";
import type { OcrEngine } from "../expenses/receipt-ocr.js";
import { parsePaymentProof } from "./payment-proof-parser.js";

const UNREADABLE = "That picture is too small, blurred or dark to read. Take it again in good light, or enter the payment by hand.";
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
      const failed = (why: string): PaymentScanResponse => ({ status: "FAILED", draft: { amountPaise: null, receivedOn: null, reference: null, method: null }, warnings: [why] });
      if (!(await assessPhoto(photo.data)).readable) return failed(UNREADABLE);

      let read;
      try {
        const image = await forOcr(photo.data);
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
        return failed("The picture could not be read. Try again, or enter the payment by hand.");
      }

      const text = reliableRead(read).text;
      if (text.replace(/\s/g, "").length < 10) return failed(UNREADABLE);
      const clock = deps.clock?.() ?? new Date();
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: mess.timeZone }).format(clock);
      const { draft, warnings } = parsePaymentProof(text, today);
      const found = [draft.amountPaise, draft.receivedOn, draft.reference].filter((v) => v !== null).length;
      if (found === 0) return { status: "FAILED", draft, warnings: ["Nothing that looks like a payment was found in this picture.", ...warnings] };
      return { status: draft.amountPaise !== null && found >= 2 ? "OK" : "PARTIAL", draft, warnings };
    },
  };
}

export type PaymentScanService = ReturnType<typeof createPaymentScanService>;
