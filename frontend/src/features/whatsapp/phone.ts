import { phoneSchema } from "@aaharvatika/shared";

/** Countries offered next to the number box; India first because it is the default. */
export const COUNTRIES = [
  { code: "+91", label: "India (+91)" },
  { code: "+1", label: "United States / Canada (+1)" },
  { code: "+44", label: "United Kingdom (+44)" },
  { code: "+971", label: "United Arab Emirates (+971)" },
  { code: "+966", label: "Saudi Arabia (+966)" },
  { code: "+65", label: "Singapore (+65)" },
  { code: "+61", label: "Australia (+61)" },
  { code: "+977", label: "Nepal (+977)" },
  { code: "+880", label: "Bangladesh (+880)" },
  { code: "+94", label: "Sri Lanka (+94)" },
] as const;

/** The number in international form, or the reason it cannot be used. Spaces, dashes and a leading 0 are forgiven. */
export function buildPhone(countryCode: string, national: string): { ok: true; phone: string } | { ok: false; message: string } {
  const digits = national.replace(/\D/g, "").replace(/^0+/, "");
  if (!digits) return { ok: false, message: "Enter your WhatsApp Business number." };
  const parsed = phoneSchema.safeParse(`${countryCode}${digits}`);
  if (!parsed.success) return { ok: false, message: countryCode === "+91" ? "Enter a valid 10-digit Indian mobile number." : "Enter a valid phone number for the country you chose." };
  return { ok: true, phone: parsed.data };
}
