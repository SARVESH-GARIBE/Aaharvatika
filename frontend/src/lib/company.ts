/**
 * Who runs AaharVatika, for the public policy pages. One place, so a correction is a one-line change.
 *
 * Confirmed by the company (given by the product owner, not read from a registry here): the legal name, the registered
 * address and the contact email. The legal name must always match the Certificate of Incorporation exactly.
 * `TO_CONFIRM` marks everything the company has not confirmed yet; the pages print it in brackets and never invent a
 * value (no telephone, no GSTIN, no licence, no named officer, no court).
 */
export const TO_CONFIRM = "to be confirmed by the company";

export const COMPANY = {
  legalName: "BLUENEURON TECHNOLOGIES PRIVATE LIMITED",
  product: "AaharVatika",
  registeredAddress: "Camp Road, Nar Kasat, Badnera, Amravati, Maharashtra 444701, India",
  contactEmail: "aaharvatika.official@gmail.com",
} as const;

/** Not yet confirmed: shown as a bracketed placeholder. */
export const UNCONFIRMED = {
  effectiveDate: `[effective date: ${TO_CONFIRM}]`,
  grievanceContact: `[name and designation of the person who handles complaints: ${TO_CONFIRM}]`,
  liabilityCap: `[limit of liability, if any: ${TO_CONFIRM}]`,
  jurisdiction: `[city whose courts have jurisdiction: ${TO_CONFIRM}]`,
  deletionTimeline: `[number of days: ${TO_CONFIRM}]`,
  acknowledgementTimeline: `[number of days: ${TO_CONFIRM}]`,
} as const;
