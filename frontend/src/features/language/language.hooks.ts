import type { CurrentUserResponse, Language } from "@aaharvatika/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import { ME_KEY } from "../../lib/query-client";

/**
 * Changes the signed-in person's own language. The screen changes at once (the cached account is updated first); the
 * server keeps it for next time. If the server refuses (the read-only demo, or no connection) the screen stays in the
 * new language and the caller is told, so nothing looks saved that is not.
 */
export function useSetLanguage(onNotSaved?: (language: Language) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (language: Language) => api<{ language: Language }>("/auth/language", { method: "PUT", body: { language } }),
    onMutate: (language) => {
      client.setQueryData<CurrentUserResponse | null | undefined>(ME_KEY, (me) => (me ? { ...me, language } : me));
    },
    onError: (_error, language) => onNotSaved?.(language),
  });
}
