import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api-client";

export const ME_KEY = ["me"] as const;

/**
 * One client for the app. If the server ever says the session is gone (401), everything cached
 * for the signed-in user is dropped at once, so the next person cannot see it, and the app
 * falls back to the sign-in page.
 */
export function createQueryClient(): QueryClient {
  const onError = (error: unknown, query?: { queryKey: readonly unknown[] }) => {
    if (error instanceof ApiError && error.status === 401) {
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
      client.setQueryData(ME_KEY, null);
    } else if (error instanceof ApiError && (error.status === 403 || error.status === 404) && query?.queryKey[0] === "mess") {
      // The server no longer accepts this mess (or this page of it): re-read the user's memberships,
      // so a mess they lost access to disappears from the switcher instead of staying selectable.
      void client.invalidateQueries({ queryKey: ME_KEY });
    }
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error, query) => onError(error, query) }),
    mutationCache: new MutationCache({ onError: (error) => onError(error) }),
    defaultOptions: {
      queries: {
        // Retry only failures that may pass by themselves (network, 5xx), and only twice.
        retry: (failureCount, error) =>
          failureCount < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
        refetchOnWindowFocus: false,
        staleTime: 15_000,
      },
    },
  });
  return client;
}
