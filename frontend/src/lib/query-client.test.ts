import { QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api-client";
import { createQueryClient, ME_KEY } from "./query-client";

describe("query client", () => {
  it("drops everything cached for the user, and the user, when the server says the session is gone", async () => {
    const client = createQueryClient();
    client.setQueryData(ME_KEY, { user: "someone" });
    client.setQueryData(["mess", "A", "students", "list", {}], { items: [{ name: "Private Student" }] });
    await client
      .fetchQuery({
        queryKey: ["mess", "A", "students", "detail", "s1"],
        queryFn: () => Promise.reject(new ApiError(401, "UNAUTHENTICATED", "x")),
        retry: false,
      })
      .catch(() => undefined);
    expect(client.getQueryData(ME_KEY)).toBeNull();
    expect(client.getQueryCache().findAll({ queryKey: ["mess"] })).toHaveLength(0);
  });

  it("leaves the cache alone for other errors", async () => {
    const client = createQueryClient();
    client.setQueryData(["mess", "A", "students", "list", {}], { items: [] });
    await client.fetchQuery({ queryKey: ["x"], queryFn: () => Promise.reject(new ApiError(403, "FORBIDDEN", "x")), retry: false }).catch(() => undefined);
    expect(client.getQueryData(["mess", "A", "students", "list", {}])).toEqual({ items: [] });
  });

  it("retries only failures that may pass by themselves", () => {
    const retry = createQueryClient().getDefaultOptions().queries?.retry as (count: number, error: unknown) => boolean;
    expect(retry(0, new ApiError(0, "NETWORK_ERROR", "x"))).toBe(true);
    expect(retry(0, new ApiError(503, "X", "x"))).toBe(true);
    expect(retry(2, new ApiError(503, "X", "x"))).toBe(false);
    for (const status of [400, 401, 403, 404, 409]) expect(retry(0, new ApiError(status, "X", "x"))).toBe(false);
    expect(retry(0, new Error("bug"))).toBe(false);
  });
});

describe("query client: losing access to a mess", () => {
  const meRefetches = async (key: readonly unknown[], status: number) => {
    const client = createQueryClient();
    let reads = 0;
    // The memberships query is on screen (observed), as it always is in the app.
    new QueryObserver(client, { queryKey: ME_KEY, queryFn: () => ++reads }).subscribe(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await client.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new ApiError(status, "X", "x")), retry: false }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return reads - 1;
  };

  it.each([403, 404])("re-reads the user's memberships when a mess request is refused with %i", async (status) => {
    expect(await meRefetches(["mess", "A", "students", "list", {}], status)).toBe(1);
  });

  it("does so for nothing else", async () => {
    expect(await meRefetches(["mess", "A", "students", "list", {}], 500)).toBe(0);
    expect(await meRefetches(["me-something-else"], 404)).toBe(0);
  });
});
