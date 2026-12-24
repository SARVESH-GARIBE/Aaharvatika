import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api/client";
import { dropCachedData, ME_KEY } from "./auth/auth.hooks";

/** A 401 anywhere means the session ended: drop cached data and show the signed-out state. */
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error, query) => handle(error, query.queryKey) }),
    mutationCache: new MutationCache({ onError: (error) => handle(error, undefined) }),
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 15_000 } },
  });
  function handle(error: unknown, key: readonly unknown[] | undefined) {
    if (!(error instanceof ApiError)) return;
    if (error.status === 401 && key?.[0] !== "auth") {
      dropCachedData(client);
      client.setQueryData(ME_KEY, null);
    } else if ((error.status === 403 || error.status === 404) && key?.[0] === "mess") {
      void client.invalidateQueries({ queryKey: ME_KEY });
    }
  }
  return client;
}
