/**
 * The language a student wrote in, so the reply can be in it. Pure, no network. Three languages: English, Hindi and
 * Marathi, each in Devanagari or in Latin letters ("romanized"). Anything not clearly Hindi or Marathi is English.
 *
 * Hindi and Marathi share a script and many words, so the choice rests on a few words that only one of them uses; with
 * no such word a Devanagari message is Hindi (the larger group). This is only a choice of wording for a reply: it never
 * decides what is answered or for whom, and a wrong guess costs nothing but the wording.
 */

export const LANGS = ["en", "hi", "mr"] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

const MR_DEVANAGARI = set("आहे आहेत काय माझा माझी माझे मला आजचा आजची आजचे उद्याचा उद्याची उद्याचे उद्या किती दाखवा सांगा वेळ वेळा शिल्लक जेवण नाश्ता घेतले आला झाले सुट्टी सुट्ट्या आठवड्याचा आठवडा मदत");
const HI_DEVANAGARI = set("है हैं क्या मेरा मेरी मेरे मुझे कल बताओ बताइए दिखाओ कितना कितनी कितने समय बाकी खाना लिया छुट्टी छुट्टियां हफ्ता हफ़्ता मदद");
const MR_LATIN = set("ahe aahe ahet kay maza majha mazi majhi mala udya kiti dakhva sang sanga vel vele shillak jevan jevlo jevle zale suttee sutti suttya aathvada athvada madat aajcha ajcha udyacha");
const HI_LATIN = set("aaj ka ki ke hai hain kya mera meri mere mujhe kal bata batao dikhao kitna kitni kitne samay baaki baki bakaya khana khaya liya chhutti chutti hafta madad");

const DEVANAGARI = /[ऀ-ॿ]/u;

function words(text: string): string[] {
  return text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
}

export function detectLang(text: string): Lang {
  const all = words(text);
  const dev = DEVANAGARI.test(text);
  let mr = 0;
  let hi = 0;
  for (const w of all) {
    if (dev ? MR_DEVANAGARI.has(w) : MR_LATIN.has(w)) mr += 1;
    if (dev ? HI_DEVANAGARI.has(w) : HI_LATIN.has(w)) hi += 1;
  }
  if (mr === 0 && hi === 0) return dev ? "hi" : "en";
  return mr > hi ? "mr" : "hi";
}
