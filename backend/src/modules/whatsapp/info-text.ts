import type { PublishedMenuView } from "@aaharvatika/shared";
import type { Lang } from "./lang.js";

/**
 * The text of a student's WhatsApp answers (Phase 1). Pure: it formats what the readers in student-info.ts fetched.
 * Plain text, English, short; the whole message stays well below WhatsApp's 4096-character limit.
 *
 * What it shows is deliberately small. DUES gives the amount owed (or credit) and the last payment, never ledger
 * entries; PLAN gives plan names and dates, never prices or other students' data.
 */

const MAX_LENGTH = 3500;

const LOCALE: Record<Lang, string> = { en: "en-IN", hi: "hi-IN", mr: "mr-IN" };
const dayLabel = (date: string, lang: Lang = "en") => new Date(`${date}T00:00:00Z`).toLocaleDateString(LOCALE[lang], { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const clock = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const span = (startsAt: string, endsAt: string, timeZone: string) => `${clock(startsAt, timeZone)}–${clock(endsAt, timeZone)}`;

/** ₹1,23,456 or ₹1,234.50 (Indian grouping). `paise` is a whole number. */
export function rupees(paise: number): string {
  const whole = paise % 100 === 0;
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

const cap = (text: string) => (text.length <= MAX_LENGTH ? text : `${text.slice(0, MAX_LENGTH - 1)}…`);

/**
 * The wording of every student reply in English, Hindi and Marathi. Dish, meal and plan names are shown as the mess
 * entered them (they are not translated). The English wording is the reference; Hindi and Marathi say the same.
 */
interface Words {
  today: string;
  tomorrow: string;
  closed: string;
  closedMess: (reason: string) => string;
  menuNotPublished: string;
  menuTba: string;
  menuHead: (mess: string, rel: string, day: string) => string;
  timesHead: (mess: string, rel: string, day: string) => string;
  timesAfterPublish: string;
  billingOff: (mess: string) => string;
  owe: (a: string) => string;
  credit: (a: string) => string;
  nothingDue: string;
  lastPayment: (a: string, day: string) => string;
  noPayment: string;
  payContact: string;
  noPlan: (mess: string) => string;
  planHead: (mess: string) => string;
  planStarts: (day: string) => string;
  planActive: (day: string) => string;
  planUntil: (day: string) => string;
  help: (mess: string) => string[];
  collectedHead: (mess: string) => string;
  collectedAt: (meal: string, time: string) => string;
  notCollected: (meal: string) => string;
  noMealsToday: string;
  closuresHead: (mess: string) => string;
  noClosures: string;
  closedWhole: string;
  closedMealsOnly: (meals: string) => string;
  weekHead: (mess: string) => string;
  weekNone: string;
}

const W: Record<Lang, Words> = {
  en: {
    today: "today",
    tomorrow: "tomorrow",
    closed: "closed",
    closedMess: (r) => `The mess is closed${r}.`,
    menuNotPublished: "The menu has not been published yet.",
    menuTba: "menu to be announced",
    menuHead: (m, rel, d) => `${m}: ${rel}, ${d}`,
    timesHead: (m, rel, d) => `${m}: meal times ${rel}, ${d}`,
    timesAfterPublish: "Times are shown once the day's menu is published.",
    billingOff: (m) => `${m}: payments are not set up here yet. Please ask at the mess.`,
    owe: (a) => `you owe ${a}.`,
    credit: (a) => `you have ${a} credit. Nothing is due.`,
    nothingDue: "nothing is due.",
    lastPayment: (a, d) => `Last payment: ${a} on ${d}.`,
    noPayment: "No payment has been recorded yet.",
    payContact: "To pay or to ask about an amount, please contact the mess.",
    noPlan: (m) => `${m}: you have no meal plan right now. Please ask at the mess.`,
    planHead: (m) => `${m}: your meal plan`,
    planStarts: (d) => `starts ${d}`,
    planActive: (d) => `active since ${d}`,
    planUntil: (d) => `until ${d}`,
    help: (m) => [
      `${m}: you can send`,
      "MENU: today's menu (MENU TOMORROW for tomorrow)",
      "WEEK: menu for the coming days",
      "TIMINGS: meal times",
      "PASS: your meal pass, during meal time",
      "COLLECTED: meals you have collected today",
      "HOLIDAYS: days the mess is closed",
      "DUES: what you owe",
      "PAYMENTS: your payment history",
      "PLAN: your meal plan",
      "STOP: no more messages",
      "हिंदी/मराठी: मेनू, वेळ, बाकी, प्लान, मदत",
    ],
    collectedHead: (m) => `${m}: your meals today`,
    collectedAt: (meal, t) => `${meal}: collected at ${t}`,
    notCollected: (meal) => `${meal}: not collected yet`,
    noMealsToday: "There is no published meal today.",
    closuresHead: (m) => `${m}: closed days coming up`,
    noClosures: "No closed days in the next two weeks.",
    closedWhole: "closed all day",
    closedMealsOnly: (meals) => `${meals} closed`,
    weekHead: (m) => `${m}: menu for the coming days`,
    weekNone: "No menu has been published for the coming days yet.",
  },
  hi: {
    today: "आज",
    tomorrow: "कल",
    closed: "बंद",
    closedMess: (r) => `मेस बंद है${r}।`,
    menuNotPublished: "मेनू अभी प्रकाशित नहीं हुआ है।",
    menuTba: "मेनू बाद में बताया जाएगा",
    menuHead: (m, rel, d) => `${m}: ${rel}, ${d}`,
    timesHead: (m, rel, d) => `${m}: ${rel} के भोजन का समय, ${d}`,
    timesAfterPublish: "दिन का मेनू प्रकाशित होने पर समय दिखाया जाएगा।",
    billingOff: (m) => `${m}: यहाँ भुगतान अभी शुरू नहीं हुआ है। कृपया मेस में पूछें।`,
    owe: (a) => `आपका ${a} बाकी है।`,
    credit: (a) => `आपके ${a} जमा हैं। कुछ बाकी नहीं है।`,
    nothingDue: "कुछ बाकी नहीं है।",
    lastPayment: (a, d) => `पिछला भुगतान: ${a}, ${d} को।`,
    noPayment: "अभी तक कोई भुगतान दर्ज नहीं है।",
    payContact: "भुगतान करने या रकम के बारे में पूछने के लिए कृपया मेस से संपर्क करें।",
    noPlan: (m) => `${m}: अभी आपका कोई भोजन प्लान नहीं है। कृपया मेस में पूछें।`,
    planHead: (m) => `${m}: आपका भोजन प्लान`,
    planStarts: (d) => `${d} से शुरू`,
    planActive: (d) => `${d} से चालू`,
    planUntil: (d) => `${d} तक`,
    help: (m) => [
      `${m}: आप ये भेज सकते हैं`,
      "मेनू: आज का मेनू (कल के लिए: मेनू कल)",
      "हफ्ता: आने वाले दिनों का मेनू",
      "समय: भोजन का समय",
      "PASS: भोजन के समय आपका मील पास",
      "लिया: आज आपने कौन से भोजन लिए",
      "छुट्टी: मेस बंद रहने के दिन",
      "बाकी: आपका कितना बाकी है",
      "PAYMENTS: आपके भुगतान का इतिहास",
      "प्लान: आपका भोजन प्लान",
      "STOP: संदेश बंद करें",
    ],
    collectedHead: (m) => `${m}: आज के आपके भोजन`,
    collectedAt: (meal, t) => `${meal}: ${t} बजे लिया`,
    notCollected: (meal) => `${meal}: अभी नहीं लिया`,
    noMealsToday: "आज कोई भोजन प्रकाशित नहीं है।",
    closuresHead: (m) => `${m}: आने वाली छुट्टियाँ`,
    noClosures: "अगले दो हफ्तों में कोई छुट्टी नहीं है।",
    closedWhole: "पूरे दिन बंद",
    closedMealsOnly: (meals) => `${meals} बंद`,
    weekHead: (m) => `${m}: आने वाले दिनों का मेनू`,
    weekNone: "आने वाले दिनों का मेनू अभी प्रकाशित नहीं हुआ है।",
  },
  mr: {
    today: "आज",
    tomorrow: "उद्या",
    closed: "बंद",
    closedMess: (r) => `मेस बंद आहे${r}.`,
    menuNotPublished: "मेनू अजून प्रसिद्ध झालेला नाही.",
    menuTba: "मेनू नंतर कळवला जाईल",
    menuHead: (m, rel, d) => `${m}: ${rel}, ${d}`,
    timesHead: (m, rel, d) => `${m}: ${rel}च्या जेवणाच्या वेळा, ${d}`,
    timesAfterPublish: "दिवसाचा मेनू प्रसिद्ध झाल्यावर वेळा दिसतील.",
    billingOff: (m) => `${m}: येथे पेमेंट अजून सुरू झालेले नाही. कृपया मेसमध्ये विचारा.`,
    owe: (a) => `तुमचे ${a} बाकी आहेत.`,
    credit: (a) => `तुमच्याकडे ${a} शिल्लक जमा आहेत. काही बाकी नाही.`,
    nothingDue: "काही बाकी नाही.",
    lastPayment: (a, d) => `मागचे पेमेंट: ${a}, ${d} रोजी.`,
    noPayment: "अजून कोणतेही पेमेंट नोंदलेले नाही.",
    payContact: "पैसे भरण्यासाठी किंवा रकमेबद्दल विचारण्यासाठी कृपया मेसशी संपर्क करा.",
    noPlan: (m) => `${m}: सध्या तुमचा कोणताही जेवणाचा प्लॅन नाही. कृपया मेसमध्ये विचारा.`,
    planHead: (m) => `${m}: तुमचा जेवणाचा प्लॅन`,
    planStarts: (d) => `${d} पासून सुरू`,
    planActive: (d) => `${d} पासून चालू`,
    planUntil: (d) => `${d} पर्यंत`,
    help: (m) => [
      `${m}: तुम्ही हे पाठवू शकता`,
      "मेनू: आजचा मेनू (उद्यासाठी: मेनू उद्या)",
      "आठवडा: पुढील दिवसांचा मेनू",
      "वेळ: जेवणाच्या वेळा",
      "PASS: जेवणाच्या वेळी तुमचा मील पास",
      "घेतले: आज तुम्ही कोणती जेवणे घेतली",
      "सुट्टी: मेस बंद असण्याचे दिवस",
      "बाकी: तुमचे किती बाकी आहे",
      "PAYMENTS: तुमच्या भरण्यांचा इतिहास",
      "प्लॅन: तुमचा जेवणाचा प्लॅन",
      "STOP: संदेश बंद करा",
    ],
    collectedHead: (m) => `${m}: आजची तुमची जेवणे`,
    collectedAt: (meal, t) => `${meal}: ${t} वाजता घेतले`,
    notCollected: (meal) => `${meal}: अजून घेतले नाही`,
    noMealsToday: "आज कोणतेही जेवण प्रसिद्ध नाही.",
    closuresHead: (m) => `${m}: येणाऱ्या सुट्ट्या`,
    noClosures: "पुढील दोन आठवड्यांत सुट्टी नाही.",
    closedWhole: "दिवसभर बंद",
    closedMealsOnly: (meals) => `${meals} बंद`,
    weekHead: (m) => `${m}: पुढील दिवसांचा मेनू`,
    weekNone: "पुढील दिवसांचा मेनू अजून प्रसिद्ध झालेला नाही.",
  },
};

/** Which meals of the day a closure covers: all of them, or only these. */
function closedMeals(view: PublishedMenuView): "ALL" | ReadonlySet<string> {
  if (!view.closure) return new Set();
  return view.closure.wholeDay ? "ALL" : new Set(view.closure.mealTypeIds);
}

const reasonOf = (view: PublishedMenuView, lang: Lang) => (view.closure?.reason ? `${lang === "en" ? ": " : ": "}${view.closure.reason}` : "");

export function menuText(messName: string, view: PublishedMenuView, relative: "today" | "tomorrow", lang: Lang = "en"): string {
  const w = W[lang];
  const head = w.menuHead(messName, relative === "today" ? w.today : w.tomorrow, dayLabel(view.date, lang));
  const closed = closedMeals(view);
  if (closed === "ALL") return cap(`${head}\n${w.closedMess(reasonOf(view, lang))}`);
  if (view.meals.length === 0) return cap(`${head}\n${w.menuNotPublished}`);
  const lines = view.meals.map((m) => {
    const state = closed.has(m.mealTypeId) ? ` (${w.closed})` : "";
    const dishes = m.items.length > 0 ? m.items.map((i) => i.name).join(", ") : w.menuTba;
    return `${m.name} ${span(m.service.startsAt, m.service.endsAt, view.timeZone)}${state}\n${dishes}${m.note ? `\n(${m.note})` : ""}`;
  });
  return cap(`${head}\n\n${lines.join("\n\n")}`);
}

export function timingsText(messName: string, view: PublishedMenuView, relative: "today" | "tomorrow", lang: Lang = "en"): string {
  const w = W[lang];
  const head = w.timesHead(messName, relative === "today" ? w.today : w.tomorrow, dayLabel(view.date, lang));
  const closed = closedMeals(view);
  if (closed === "ALL") return cap(`${head}\n${w.closedMess(reasonOf(view, lang))}`);
  if (view.meals.length === 0) return cap(`${head}\n${w.timesAfterPublish}`);
  const lines = view.meals.map((m) => `${m.name}: ${span(m.service.startsAt, m.service.endsAt, view.timeZone)}${closed.has(m.mealTypeId) ? ` (${w.closed})` : ""}`);
  return cap(`${head}\n${lines.join("\n")}`);
}

export interface DuesFacts {
  /** False when the mess has not set up billing: there is nothing to owe or pay on WhatsApp. */
  billingOn: boolean;
  duePaise: number;
  creditPaise: number;
  lastPayment: { amountPaise: number; receivedOn: string } | null;
}

export function duesText(messName: string, f: DuesFacts, lang: Lang = "en"): string {
  const w = W[lang];
  if (!f.billingOn) return w.billingOff(messName);
  const state = f.duePaise > 0 ? w.owe(rupees(f.duePaise)) : f.creditPaise > 0 ? w.credit(rupees(f.creditPaise)) : w.nothingDue;
  const last = f.lastPayment ? w.lastPayment(rupees(f.lastPayment.amountPaise), dayLabel(f.lastPayment.receivedOn, lang)) : w.noPayment;
  return `${messName}: ${state}\n${last}\n${w.payContact}`;
}

export interface PlanFact {
  planName: string;
  status: "UPCOMING" | "ACTIVE";
  startsOn: string;
  endsOn: string | null;
}

export function planText(messName: string, plans: readonly PlanFact[], lang: Lang = "en"): string {
  const w = W[lang];
  if (plans.length === 0) return w.noPlan(messName);
  const lines = plans.map((p) => {
    const from = p.status === "UPCOMING" ? w.planStarts(dayLabel(p.startsOn, lang)) : w.planActive(dayLabel(p.startsOn, lang));
    return `${p.planName}: ${from}${p.endsOn ? `, ${w.planUntil(dayLabel(p.endsOn, lang))}` : ""}`;
  });
  return cap(`${w.planHead(messName)}\n${lines.join("\n")}`);
}

export interface PaymentFact {
  amountPaise: number;
  method: string;
  receivedOn: string;
  reversed: boolean;
  refundedPaise: number;
}

/** Payments in one WhatsApp message; a longer history continues in further messages. */
export const PAYMENTS_PER_MESSAGE = 40;
export const paymentPages = (count: number) => Math.max(1, Math.ceil(count / PAYMENTS_PER_MESSAGE));

const fullDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** The student's whole payment history, newest first: page `page` of it. `payments` must already be sorted. */
export function paymentsText(messName: string, payments: readonly PaymentFact[], page = 1): string {
  if (payments.length === 0) return `${messName}: no payment has been recorded for you yet.`;
  const pages = paymentPages(payments.length);
  const lines = payments.slice((page - 1) * PAYMENTS_PER_MESSAGE, page * PAYMENTS_PER_MESSAGE).map((p) => {
    const note = p.reversed ? ", reversed (not counted)" : p.refundedPaise > 0 ? `, ${rupees(p.refundedPaise)} refunded` : "";
    return `${fullDate(p.receivedOn)}: ${rupees(p.amountPaise)}, ${p.method.replace(/_/g, " ").toLowerCase()}${note}`;
  });
  const total = payments.reduce((sum, p) => sum + (p.reversed ? 0 : p.amountPaise - p.refundedPaise), 0);
  const head = pages > 1 ? `your payments (${page} of ${pages}), newest first` : "your payments, newest first";
  const foot = page === pages ? `\n\nTotal received, after refunds: ${rupees(total)} (${payments.length} ${payments.length === 1 ? "entry" : "entries"})` : "";
  return `${messName}: ${head}\n${lines.join("\n")}${foot}`;
}

/**
 * The only reply to someone who has not opted in yet. It names the mess and says how to join; it holds no mess data.
 * (English for every language: the student wrote to a number that does not know them yet.)
 */
export function joinHelpText(messName: string, why: "JOIN_FAILED" | "PRE_OPT_IN", _lang: Lang = "en"): string {
  const how = "Ask your mess for a new code, then send:\nJOIN <your code>\n(for example JOIN ABCD-EFGH). To stop messages at any time, send STOP.";
  return why === "JOIN_FAILED"
    ? `${messName}: that code did not work. It may be wrong, already used or expired, or made for a different phone number.\n${how}`
    : `${messName}: you have not joined this WhatsApp service yet, so I cannot answer questions or send your meal pass.\n${how}`;
}

export function helpText(messName: string, lang: Lang = "en"): string {
  return W[lang].help(messName).join("\n");
}

/** Today's meals for one student: when each was collected, or that it was not yet. */
export interface CollectedFact {
  mealName: string;
  /** The collection instant (ISO), or null when not collected. */
  collectedAt: string | null;
}

export function collectedText(messName: string, timeZone: string, meals: readonly CollectedFact[], lang: Lang = "en"): string {
  const w = W[lang];
  if (meals.length === 0) return `${w.collectedHead(messName)}\n${w.noMealsToday}`;
  const lines = meals.map((m) => (m.collectedAt ? w.collectedAt(m.mealName, clock(m.collectedAt, timeZone)) : w.notCollected(m.mealName)));
  return cap(`${w.collectedHead(messName)}\n${lines.join("\n")}`);
}

export interface ClosureFact {
  date: string;
  wholeDay: boolean;
  /** Names of the closed meals when only some are closed. */
  mealNames: readonly string[];
  reason: string;
}

export function closuresText(messName: string, closures: readonly ClosureFact[], lang: Lang = "en"): string {
  const w = W[lang];
  if (closures.length === 0) return `${w.closuresHead(messName)}\n${w.noClosures}`;
  const lines = closures.map((c) => {
    const what = c.wholeDay ? w.closedWhole : w.closedMealsOnly(c.mealNames.join(", "));
    return `${dayLabel(c.date, lang)}: ${what}${c.reason ? ` (${c.reason})` : ""}`;
  });
  return cap(`${w.closuresHead(messName)}\n${lines.join("\n")}`);
}

export interface WeekDayFact {
  date: string;
  closedAllDay: boolean;
  meals: readonly { name: string; dishes: readonly string[] }[];
}

export function weekText(messName: string, days: readonly WeekDayFact[], lang: Lang = "en"): string {
  const w = W[lang];
  const shown = days.filter((d) => d.closedAllDay || d.meals.length > 0);
  if (shown.length === 0) return `${w.weekHead(messName)}\n${w.weekNone}`;
  const blocks = shown.map((d) => {
    if (d.closedAllDay) return `${dayLabel(d.date, lang)}: ${w.closedWhole}`;
    return `${dayLabel(d.date, lang)}\n${d.meals.map((m) => `${m.name}: ${m.dishes.slice(0, 4).join(", ") || w.menuTba}`).join("\n")}`;
  });
  return cap(`${w.weekHead(messName)}\n\n${blocks.join("\n\n")}`);
}
