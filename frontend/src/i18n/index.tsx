import { LANGUAGES, type Language } from "@aaharvatika/shared";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { en, type MessageKey } from "./en";
import { hi } from "./hi";
import { mr } from "./mr";

export type { Language, MessageKey };
export { LANGUAGES };

const CATALOGS: Record<Language, Readonly<Record<MessageKey, string>>> = { en, mr, hi };

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Fills `{name}` markers. A marker with no value is left as it is, so a mistake is visible rather than silent. */
function fill(text: string, params?: Record<string, string | number>): string {
  return params ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole)) : text;
}

/** A translator for one language. A missing or empty entry falls back to English, never to a blank. */
export function translator(language: Language): Translate {
  const catalog = CATALOGS[language] ?? en;
  return (key, params) => fill(catalog[key] || en[key] || key, params);
}

interface I18n {
  language: Language;
  t: Translate;
}
// Outside a provider (the kitchen, students, sign-in, public pages) everything is English: no one's preference leaks there.
const ENGLISH: I18n = { language: "en", t: translator("en") };
const Context = createContext<I18n>(ENGLISH);

/** Gives the screens below it ONE person's language. Only the Messwala frame mounts this. */
export function I18nProvider({ language: requested, children }: { language: Language; children: ReactNode }) {
  // Anything the server might one day send that this app does not know is shown in English, never blank or broken.
  const language: Language = (LANGUAGES as readonly string[]).includes(requested) ? requested : "en";
  const value = useMemo<I18n>(() => ({ language, t: translator(language) }), [language]);
  return (
    <Context.Provider value={value}>
      {/* The lang attribute lets browsers pick the right Devanagari glyphs and lets screen readers pronounce it. */}
      <div lang={language} className="contents">
        {children}
      </div>
    </Context.Provider>
  );
}

export const useI18n = (): I18n => useContext(Context);
export const useT = (): Translate => useContext(Context).t;
