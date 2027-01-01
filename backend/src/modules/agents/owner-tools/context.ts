import type { BillingOptions } from "../../billing/billing-tx.js";
import type { ExpenseService } from "../../expenses/expense.service.js";
import type { Logger } from "pino";
import type { UpiCipher } from "../../upi/upi-cipher.js";
import type { DeliveryFlag } from "../../whatsapp/whatsapp.service.js";

/** What the messwala's tools need from the server's settings. Everything may be absent: the tool then says so. */
export interface OwnerToolOptions extends BillingOptions {
  /** Where the web app is served, for links to the signed-in dashboard (APP_BASE_URL). */
  appBaseUrl?: string;
  deliveryEnabled?: DeliveryFlag;
  /** Which approved templates are named in the server's settings. */
  templates?: { announcement: boolean; feeReminder: boolean };
  /** Reads a photographed bill: the expense page's own reader. */
  scanReceipt?: ExpenseService["scan"];
  /** Reads the saved UPI IDs, to show them partly hidden. */
  upiCipher?: UpiCipher;
  logger?: Logger;
}
