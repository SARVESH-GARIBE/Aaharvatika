import { describe, expect, it } from "vitest";
import { DEFAULT_LIST_STATE, hasActiveFilters, PAGE_SIZE, parseListState, toApiQuery, toSearchParams, type ListState } from "./list-state";

const parse = (query: string) => parseListState(new URLSearchParams(query));

describe("list state in the address bar", () => {
  it("starts from the defaults", () => {
    expect(parse("")).toEqual(DEFAULT_LIST_STATE);
    expect(toSearchParams(DEFAULT_LIST_STATE).toString()).toBe("");
  });

  it("round-trips every field", () => {
    const state: ListState = { q: "ravi 98", status: "wrong_number", whatsapp: "unconfirmed", subscription: "none", serviceMode: "unclassified", sort: "enrolled", order: "desc", page: 3 };
    expect(parseListState(toSearchParams(state))).toEqual(state);
  });

  it("leaves defaults out of the address", () => {
    expect(toSearchParams({ ...DEFAULT_LIST_STATE, status: "all" }).toString()).toBe("status=all");
    expect(toSearchParams({ ...DEFAULT_LIST_STATE, page: 1 }).has("page")).toBe(false);
  });

  it.each([
    ["status=deleted", { status: "active" }],
    ["whatsapp=yes", { whatsapp: null }],
    ["subscription=some", { subscription: null }],
    ["sort=phone", { sort: "name" }],
    ["order=sideways", { order: "asc" }],
    ["page=0", { page: 1 }],
    ["page=-3", { page: 1 }],
    ["page=2.5", { page: 1 }],
    ["page=abc", { page: 1 }],
    ["page=999999", { page: 1 }],
  ])("falls back to the default for a hand-edited %s", (query, expected) => {
    expect(parse(query)).toMatchObject(expected);
  });

  it("trims and limits the search text", () => {
    expect(parse("q=%20%20ravi%20").q).toBe("ravi");
    expect(parse(`q=${"a".repeat(300)}`).q).toHaveLength(100);
  });

  it("turns the state into the server query, with the page as an offset", () => {
    expect(toApiQuery({ ...DEFAULT_LIST_STATE, page: 3, q: "ravi", whatsapp: "confirmed" })).toEqual({
      q: "ravi",
      status: "active",
      whatsapp: "confirmed",
      sort: "name",
      order: "asc",
      limit: PAGE_SIZE,
      offset: 2 * PAGE_SIZE,
    });
    expect(Object.keys(toApiQuery(DEFAULT_LIST_STATE))).not.toContain("q");
    expect(Object.keys(toApiQuery(DEFAULT_LIST_STATE))).not.toContain("whatsapp");
    expect(Object.keys(toApiQuery(DEFAULT_LIST_STATE))).not.toContain("subscription");
    expect(toApiQuery(parse("subscription=none&page=2"))).toMatchObject({ subscription: "none", status: "active", offset: PAGE_SIZE });
  });

  it("never puts a mess id in the server query", () => {
    expect(JSON.stringify(toApiQuery(parse("messId=evil&mess_id=evil")))).not.toContain("evil");
  });

  it("knows when something narrows the list", () => {
    expect(hasActiveFilters(DEFAULT_LIST_STATE)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_LIST_STATE, q: "a" })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_LIST_STATE, status: "all" })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_LIST_STATE, whatsapp: "confirmed" })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_LIST_STATE, subscription: "none" })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_LIST_STATE, page: 4, sort: "enrolled" })).toBe(false);
  });
});
