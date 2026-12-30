import { parseCommand } from "./domain.js";

/**
 * What a messwala can ask over WhatsApp (Phase 2A questions, Phase 2B requests). Pure: no database, no clock, no network.
 *
 * Like the student parser (intents.ts) only a WHOLE short message is understood: filler words are dropped and what is
 * left must be one topic. Anything else is OTHER and gets the HELP text, never a guess. Parsing writes nothing: a command
 * that changes data only ASKS, and owner.service.ts waits for `YES <code>` (Phase 2B).
 *
 * LINK, UNLINK, MESS and STUDENT take an argument and are matched first, on the whole message. JOIN, STOP and PASS are
 * the students' commands: they are never decided here (the router sends them to the student path).
 */

export type OwnerDay = "TODAY" | "TOMORROW";

export type OwnerCommand =
  | { command: "LINK"; code: string }
  | { command: "UNLINK" }
  | { command: "O_MESS"; choice: string | null }
  | { command: "O_STUDENT"; query: string }
  | { command: "O_TODAY" }
  | { command: "O_ATTEND" }
  | { command: "O_REVENUE" }
  | { command: "O_DUES" }
  | { command: "O_MENU"; day: OwnerDay }
  | { command: "O_STOCK" }
  | { command: "O_SHORTAGES" }
  /** Phase 2B: a change that still needs the messwala's YES. `n` is the number shown in the SHORTAGES list. */
  /** `hint`: words naming the shortage (a dish or meal), used by the model-assisted path when no number is given. */
  | { command: "O_AUTH"; n: number | null; hint?: string | null }
  | { command: "O_DISMISS"; n: number | null; hint?: string | null }
  | { command: "O_USED"; quantity: string; unit: string | null; item: string }
  | { command: "O_YES"; code: string | null }
  | { command: "O_NO" }
  | { command: "O_HELP" }
  | { command: "O_OTHER" };

type Topic = "O_TODAY" | "O_ATTEND" | "O_REVENUE" | "O_DUES" | "O_MENU" | "O_STOCK" | "O_SHORTAGES" | "O_HELP";

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

const TODAY = words("today aaj aj आज आजचा आजची आजचे aajcha ajcha");
const TOMORROW = words("tomorrow tmrw tmr kal udya उद्या कल udyacha");

const FILLER = words(
  [
    "a an the is are what whats s show tell send give me my for of please pls plz status details info report check how many much",
    "breakfast lunch dinner snack snacks nashta dopahar raat",
    "ka ki ke ko kya hai hain bata batao dikhao do dena cha chi che kay ahe dakhva sang sanga kiti kitna kitni kitne",
    "का की के को क्या है हैं बताओ दिखाओ दो चा ची चे काय आहे दाखवा सांगा किती कितना कितनी कितने",
  ].join(" "),
);

const TOPIC_WORDS: Record<Topic, ReadonlySet<string>> = {
  O_TODAY: words("summary overview meals meal plates collected collections collection counts count dashboard सारांश जेवण"),
  O_ATTEND: words("attendance present absent staff hajri hazri उपस्थिति हजेरी हाजिरी"),
  O_REVENUE: words("revenue income earnings earned received sales payments payment kamai collection रेवेन्यू कमाई उत्पन्न"),
  O_DUES: words("dues due pending outstanding baki baaki bakaya unpaid बाकी बकाया थकबाकी"),
  O_MENU: words("menu menus khana khaana मेनू मेन्यू खाना"),
  O_STOCK: words("stock inventory low supplies godown samagri स्टॉक इन्व्हेंटरी"),
  O_SHORTAGES: words("shortage shortages kami"),
  O_HELP: words("help hi hii hello hey namaste commands madad मदत मदद नमस्ते"),
};

const MAX_LENGTH = 60;
const MAX_WORDS = 8;
/** The longest student search text kept (it is stored until the reply is sent). */
export const OWNER_SEARCH_MAX = 40;

function tokens(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * The ambiguous words: "collection" is both a meal collection and money received, and "meals" is about plates.
 * With the bare words "collection(s)" or "collected" the answer is the day's meal summary (TODAY); money needs
 * "revenue", "income", "received", "payments" or "sales". Resolved here by listing them under one topic only.
 */
const MEAL_ONLY = new Set(["collection", "collections", "collected"]);

export function parseOwnerCommand(text: string): OwnerCommand {
  const t = text.trim().replace(/\s+/g, " ");
  const link = /^LINK\s+(.+)$/i.exec(t);
  if (link?.[1]) return { command: "LINK", code: link[1] };
  if (/^(?:UNLINK|DISCONNECT)$/i.test(t)) return { command: "UNLINK" };

  // Phase 2B. These only ASK: nothing changes until the messwala confirms (owner.service.ts).
  const decide = /^(AUTHORI[SZ]E|APPROVE|DISMISS|REJECT)(?:\s+(\d{1,2}))?$/i.exec(t);
  if (decide?.[1]) {
    const n = decide[2] ? Number(decide[2]) : null;
    return /^(?:AUTH|APPR)/i.test(decide[1]) ? { command: "O_AUTH", n } : { command: "O_DISMISS", n };
  }
  const used = /^(?:USED|USE|CONSUMED)\s+(\d{1,7}(?:\.\d{1,3})?)\s*(kg|g|gm|gram|grams|l|ltr|litre|litres|liter|liters|ml|pcs|pc|piece|pieces|packet|packets)?\s+(.{2,40})$/i.exec(t);
  if (used?.[1] && used[3]) {
    const item = used[3].replace(/[^\p{L}\p{M}\p{N}\s.'-]/gu, " ").replace(/\s+/g, " ").trim();
    return item.length >= 2 ? { command: "O_USED", quantity: used[1], unit: used[2]?.toLowerCase() ?? null, item } : { command: "O_OTHER" };
  }
  const yes = /^(?:YES|CONFIRM|Y)(?:\s+([A-Za-z0-9-]{3,9}))?$/i.exec(t);
  if (yes) return { command: "O_YES", code: yes[1] ? yes[1].toUpperCase().replace(/-/g, "") : null };
  if (/^(?:NO|CANCEL|N)$/i.test(t)) return { command: "O_NO" };

  const mess = /^(?:MESS|MESSES|SWITCH|SELECT)(?:\s+(.{1,60}))?$/i.exec(t);
  if (mess) return { command: "O_MESS", choice: mess[1]?.trim() || null };

  const student = /^(?:STUDENT|FIND|SEARCH|LOOKUP)\s+(.+)$/i.exec(t);
  if (student?.[1]) {
    const query = student[1].replace(/[^\p{L}\p{M}\p{N}\s.'-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, OWNER_SEARCH_MAX).trim();
    return query.length >= 2 ? { command: "O_STUDENT", query } : { command: "O_OTHER" };
  }

  if (t.length > MAX_LENGTH) return { command: "O_OTHER" };
  const all = tokens(t);
  if (all.length === 0 || all.length > MAX_WORDS) return { command: "O_OTHER" };

  let today = false;
  let tomorrow = false;
  let topic: Topic | null = null;
  for (const word of all) {
    if (FILLER.has(word)) continue;
    if (TODAY.has(word)) {
      today = true;
      continue;
    }
    if (TOMORROW.has(word)) {
      tomorrow = true;
      continue;
    }
    const found = (Object.keys(TOPIC_WORDS) as Topic[]).find((k) => TOPIC_WORDS[k].has(word) && !(k === "O_REVENUE" && MEAL_ONLY.has(word)));
    const resolved = found ?? (MEAL_ONLY.has(word) ? "O_TODAY" : undefined);
    if (!resolved || (topic !== null && topic !== resolved)) return { command: "O_OTHER" };
    topic = resolved;
  }
  // "today" alone is the day's summary; "tomorrow" alone has no meaning here.
  if (topic === null && today && !tomorrow) topic = "O_TODAY";
  if (topic === null || (today && tomorrow)) return { command: "O_OTHER" };
  if (topic === "O_MENU") return { command: "O_MENU", day: tomorrow ? "TOMORROW" : "TODAY" };
  if (tomorrow) return { command: "O_OTHER" }; // only the menu looks ahead
  return { command: topic };
}

/** JOIN, STOP and PASS in every form a student may send them, decided by the students' own parser so none can drift. */
export const isStudentOnlyCommand = (text: string): boolean => ["JOIN", "STOP", "PASS", "SKIP", "CUSTOMIZE"].includes(parseCommand(text).command);

/** What kitchen staff can ask by keyword. Marking attendance is only ever a keyword, never a model's choice. */
export type StaffCommand = "S_PRESENT" | "S_CHECKOUT" | "S_ATTEND" | "S_HELP" | "S_LOW" | "S_FOOD" | "S_REPORTS" | "S_OTHER";

export interface KeywordReport {
  item: string;
  quantity: number | null;
  unit: string | null;
  urgent: boolean;
}

const UNITS = "kg|g|gm|grams?|l|ltr|litres?|liters?|ml|pcs|pieces?|packets?|servings?|plates?|boxes|bags?";
const MAX_ITEM_WORDS = 5;

/**
 * "Dal 5 kg urgent" → item, amount, unit. null when it is not clearly that: a number without a unit, or a sentence
 * (those are left to the assistant when it is on). Pure and fixed: no model, no guessing.
 */
/** Words that make it a sentence rather than an item name: left to the assistant. */
const SENTENCE = /^(?:on|in|of|at|for)\b|\b(?:we|is|are|was|need|needed|only|left|running|please)\b/i;

export function parseReportBody(body: string): KeywordReport | null {
  let rest = body.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  const urgent = /(?:^| )urgent$/i.test(rest);
  if (urgent) rest = rest.replace(/ ?urgent$/i, "");
  const amount = new RegExp(`^(.*?) (\\d{1,5}(?:\\.\\d{1,3})?) ?(${UNITS})$`, "i").exec(rest);
  const item = (amount ? amount[1]! : rest).trim();
  if (item.length < 2 || item.length > 80 || item.split(" ").length > MAX_ITEM_WORDS || /[\d?,;:]/.test(item) || SENTENCE.test(item)) return null;
  const quantity = amount ? Number(amount[2]) : null;
  if (quantity !== null && quantity <= 0) return null;
  return { item, quantity, unit: amount ? amount[3]!.toLowerCase() : null, urgent };
}

export function parseStaffCommand(text: string): StaffCommand {
  const t = text.trim().replace(/\s+/g, " ").toLowerCase();
  if (/^(?:present|i am present|mark present|check ?in|hajar|हजर|हाजिर)$/u.test(t)) return "S_PRESENT";
  if (/^(?:check ?out)$/u.test(t)) return "S_CHECKOUT";
  if (/^(?:reports|my reports)$/u.test(t)) return "S_REPORTS";
  // "LOW" or "FOOD" alone asks how to use it; with something after it, only a clear form is a command.
  const report = /^(low|food)(?: (.+))?$/u.exec(t);
  if (report) return !report[2] || parseReportBody(report[2]) ? (report[1] === "low" ? "S_LOW" : "S_FOOD") : "S_OTHER";
  if (/^(?:attendance|my attendance|hajri|hazri|हजेरी|हाजिरी|उपस्थिति)$/u.test(t)) return "S_ATTEND";
  if (/^(?:help|hi|hello|namaste|commands|मदत|मदद|नमस्ते)$/u.test(t)) return "S_HELP";
  return "S_OTHER";
}

/**
 * What a delivery partner can say. Keywords only, never a model's choice: each one acts on the partner's OWN trips, and
 * the three that change something (start, delivered, end) name a plain action. A delay needs a reason, found by word.
 */
export type PartnerCommand =
  | { command: "D_TRIPS" }
  | { command: "D_HELP" }
  | { command: "D_START"; n: number | null }
  | { command: "D_DELIVERED"; n: number | null }
  | { command: "D_END" }
  | { command: "D_DELAY"; reason: "TRAFFIC" | "VEHICLE_ISSUE" | "WEATHER" | "KITCHEN_DELAY" | "CANNOT_FIND_ADDRESS" | "STUDENT_UNREACHABLE" | "OTHER"; note: string | null }
  | { command: "D_OTHER" };

const DELAY_WORDS: Array<[RegExp, "TRAFFIC" | "VEHICLE_ISSUE" | "WEATHER" | "KITCHEN_DELAY" | "CANNOT_FIND_ADDRESS" | "STUDENT_UNREACHABLE"]> = [
  [/\b(?:traffic|jam)\b/, "TRAFFIC"],
  [/\b(?:vehicle|bike|scooter|puncture|breakdown|petrol)\b/, "VEHICLE_ISSUE"],
  [/\b(?:weather|rain|storm)\b/, "WEATHER"],
  [/\bkitchen\b/, "KITCHEN_DELAY"],
  [/\b(?:address|location|lost)\b/, "CANNOT_FIND_ADDRESS"],
  [/\b(?:unreachable|not answering|no answer|phone off)\b/, "STUDENT_UNREACHABLE"],
];

export function parsePartnerCommand(text: string): PartnerCommand {
  const t = text.trim().replace(/\s+/g, " ").toLowerCase();
  const number = (v: string | undefined) => (v ? Number(v) : null);
  if (/^(?:trips?|my trips?|deliveries|my deliveries|orders|my orders|डिलीवरी|मेरी डिलीवरी|डिलिव्हरी)$/u.test(t)) return { command: "D_TRIPS" };
  const start = /^start(?: trip)?(?: (\d{1,2}))?$/u.exec(t);
  if (start) return { command: "D_START", n: number(start[1]) };
  const done = /^(?:delivered|done|deliver|डिलीवर हो गया|पहुंचा दिया|पोहोचवले)(?: (\d{1,2}))?$/u.exec(t);
  if (done) return { command: "D_DELIVERED", n: number(done[1]) };
  if (/^(?:end|end trip|finish|finished)$/u.test(t)) return { command: "D_END" };
  const delay = /^(?:delay|delayed|late|running late)(?: (.{1,200}))?$/u.exec(t);
  if (delay) {
    const body = delay[1]?.trim() ?? "";
    const reason = DELAY_WORDS.find(([re]) => re.test(body))?.[1] ?? "OTHER";
    return { command: "D_DELAY", reason, note: body && reason === "OTHER" ? body.slice(0, 200) : null };
  }
  if (/^(?:help|hi|hello|namaste|commands|मदत|मदद|नमस्ते)$/u.test(t)) return { command: "D_HELP" };
  return { command: "D_OTHER" };
}
