import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LANGUAGES, type CurrentUserResponse, type Language } from "@aaharvatika/shared";
import { api } from "../api/client";
import { ME_KEY, useMe } from "../auth/auth.hooks";
import { NAV } from "./nav";

export type NavKey = keyof (typeof NAV)["en"];
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", mr: "मराठी", hi: "हिन्दी" };
export { LANGUAGES };

export const useLanguage = (): Language => {
  const chosen = useMe().data?.language;
  return chosen && (LANGUAGES as readonly string[]).includes(chosen) ? chosen : "en";
};

/** The translation of a menu key, falling back to the English text given. */
export function useNavText() {
  const language = useLanguage();
  return useCallback((key: NavKey | undefined, fallback: string): string => (language === "en" || !key ? fallback : ((NAV[language] as Record<string, string>)[key] ?? fallback)), [language]);
}

/** The screen changes at once; the server keeps the choice for the next sign-in on any device. */
export function useSetLanguage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (language: Language) => api<{ language: Language }>("/auth/language", { method: "PUT", body: { language } }),
    onMutate: (language) => {
      client.setQueryData<CurrentUserResponse | null | undefined>(ME_KEY, (me) => (me ? { ...me, language } : me));
    },
  });
}
