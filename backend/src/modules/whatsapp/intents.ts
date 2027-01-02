/**
 * Student questions (Phase 1): MENU, TIMINGS, DUES, PAYMENTS, PLAN, HELP, in English, romanized Hindi/Marathi and common
 * Devanagari words. Pure: no database, no clock, no network.
 *
 * Only a WHOLE short message is understood: filler words are dropped, then what is left must be one topic (plus an
 * optional "today"/"tomorrow" for MENU and TIMINGS). Anything ambiguous or longer is "not understood" (null), never
 * guessed: the caller then answers with the HELP text. JOIN, STOP and PASS are parsed before this (domain.ts) and are
 * never decided here.
 *
 * Known limits: "kal" is yesterday or tomorrow in Hindi; it is read as tomorrow. A named meal ("dinner menu") shows the
 * whole day. Replies are in English.
 */

export type InfoDay = "TODAY" | "TOMORROW";

export type InfoCommand =
  | { command: "MENU"; day: InfoDay }
  | { command: "TIMINGS"; day: InfoDay }
  | { command: "DUES" }
  | { command: "PAYMENTS" }
  | { command: "PLAN" }
  /** Did I collect my meal(s) today? */
  | { command: "COLLECTED" }
  /** Holidays and closed days coming up. */
  | { command: "CLOSURES" }
  /** The menu for the coming days. */
  | { command: "WEEK" }
  | { command: "HELP" }
  /** Web sign-in: the reply carries a one-time code. */
  | { command: "LOGIN" };

type Topic = InfoCommand["command"];

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

const TODAY = words("today todays aaj aj आज आजचा आजची आजचे आजचं aajcha ajcha");
const TOMORROW = words("tomorrow tomorrows tmrw tmr kal udya उद्या उद्याचा उद्याची उद्याचे कल udyacha");

/** Dropped before matching: grammar words and meal names (a meal question is answered for the whole day). */
const FILLER = words(
  [
    // English
    "a an the in on of is are mess did i have has was were do does am what whats s show tell send give me my for of please pls plz status details detail info information check meal meals",
    "breakfast lunch dinner snack snacks",
    // romanized Hindi / Marathi
    "ka ki ke ko mera meri mere kya hai hain bata batao dikhao bhej bhejo do dena cha chi che maza majha mazi mala mujhe kay ahe dakhva sang sanga kiti kitna kitni kitne",
    "nashta nasta naashta dopahar raat subah",
    // Devanagari
    "का की के को मेरा मेरी मेरे मुझे क्या है हैं बताओ बताइए दिखाओ भेजो दो चा ची चे माझा माझी माझे मला काय आहे दाखवा सांगा किती कितना कितनी कितने",
    "नाश्ता दुपारचे रात्रीचे",
  ].join(" "),
);

const TOPIC_WORDS: Record<Topic, ReadonlySet<string>> = {
  MENU: words("menu menus khana khaana jevan jevan जेवण खाना मेनू मेन्यू मेनु"),
  TIMINGS: words("timing timings time times timetable schedule waqt vel vele वेळ वेळा समय टाइमिंग टायमिंग"),
  DUES: words("dues due balance bill payment pay paid pending baki baaki bakaya बाकी बकाया बिल पेमेंट भुगतान शिल्लक बैलेंस बॅलन्स हिशोब"),
  PAYMENTS: words("payments transaction transactions"),
  PLAN: words("plan plans subscription subscriptions scheme yojana योजना प्लान प्लॅन सब्सक्रिप्शन"),
  LOGIN: words("login signin sign log otp code"),
  COLLECTED: words("collected collect collection taken eaten ate liya liye khaya khalla jevle jevlo ghetle ghetla ली लिया लिए खाया जेवले घेतले घेतला जेवलो"),
  CLOSURES: words("holiday holidays closed closure closures leave off chhutti chutti suttee sutti suttya band chhutti छुट्टी छुट्टियां छुट्टियाँ सुट्टी सुट्ट्या बंद"),
  WEEK: words("week weekly hafta hafte aathvada athvada aathvadyacha हफ्ता हफ़्ता हफ्ते आठवडा आठवड्याचा आठवड्याची सप्ताह"),
  HELP: words("help hi hii hello helo hey namaste namaskar madad madat मदत मदद सहायता नमस्ते नमस्कार"),
};

/** "payment history" asks for the list of payments; "payment" alone still asks what is owed. */
const HISTORY = words("history record records list statement itihas इतिहास हिस्ट्री रेकॉर्ड रिकॉर्ड");
const PAYMENT_WORDS = words("payment payments paid transaction transactions पेमेंट भुगतान");
/** Ignored only when the rest is about the payment list, so other questions are read as before. */
const PAYMENT_FILLER = words("all complete full entire past old previous can could i see view want need mujhe sab saare sagle सारे सब सगळे पूर्ण");

const MAX_LENGTH = 60;
const MAX_WORDS = 8;

/** Lower-case, Unicode-normalized, punctuation turned into spaces (letters, marks and digits are kept). */
function tokens(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The question in a short message, or null when it is not one of ours (or is ambiguous). */
export function parseInfoIntent(text: string): InfoCommand | null {
  if (text.length > MAX_LENGTH) return null;
  const all = tokens(text);
  if (all.length === 0 || all.length > MAX_WORDS) return null;

  let today = false;
  let tomorrow = false;
  let topic: Topic | null = null;
  let history = false;
  let extra = false;
  const about = all.some((w) => PAYMENT_WORDS.has(w));
  for (const word of all) {
    if (about && HISTORY.has(word)) {
      history = true;
      continue;
    }
    if (about && PAYMENT_FILLER.has(word)) {
      extra = true;
      continue;
    }
    if (FILLER.has(word)) continue;
    if (TODAY.has(word)) {
      today = true;
      continue;
    }
    if (TOMORROW.has(word)) {
      tomorrow = true;
      continue;
    }
    let found = (Object.keys(TOPIC_WORDS) as Topic[]).find((t) => TOPIC_WORDS[t].has(word));
    // "payments due", "pending payments" ask what is owed; the list is only meant when nothing says otherwise.
    if (found === "PAYMENTS" && all.some((w) => TOPIC_WORDS.DUES.has(w) && !PAYMENT_WORDS.has(w))) found = "DUES";
    if (!found) return null; // an unknown word
    // A greeting before a question ("hey, what is the menu") is not a second topic.
    if (found === "HELP" && topic) continue;
    if (topic === "HELP") topic = null;
    // "week menu" is the week's menu: WEEK wins over MENU. Any other pair of topics is ambiguous.
    if (topic !== null && topic !== found) {
      const pair = new Set([topic, found]);
      if (!(pair.size === 2 && pair.has("MENU") && pair.has("WEEK"))) return null;
      topic = "WEEK";
      continue;
    }
    topic = found;
  }
  if (history) {
    // Only words about payments may be asked for as a history.
    if ((topic !== null && topic !== "PAYMENTS" && topic !== "DUES") || all.some((w) => TOPIC_WORDS.DUES.has(w) && !PAYMENT_WORDS.has(w))) return null;
    topic = "PAYMENTS";
  }
  if (extra && topic !== "PAYMENTS") return null;
  if (topic === null || (today && tomorrow)) return null;
  const day: InfoDay = tomorrow ? "TOMORROW" : "TODAY";
  return topic === "MENU" || topic === "TIMINGS" ? { command: topic, day } : { command: topic };
}
