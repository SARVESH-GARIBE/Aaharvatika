import { STUDENT_STATUS_FILTERS } from "@aaharvatika/shared";
import type { ListQuery } from "./students.api";

export const PAGE_SIZE = 20;
const MAX_PAGE = 5_000;

export type StatusFilter = (typeof STUDENT_STATUS_FILTERS)[number];

/** Everything the list screen shows, kept in the address bar so it can be shared, bookmarked and reloaded. */
export interface ListState {
  q: string;
  status: StatusFilter;
  whatsapp: "confirmed" | "unconfirmed" | null;
  /** "none": active students with no subscription covering the mess's today (the Today dashboard's count). */
  subscription: "none" | null;
  /** "unclassified": students whose dine-in or tiffin service the messwala has not chosen yet. */
  serviceMode: "unclassified" | "dine_in" | "tiffin" | null;
  sort: "name" | "enrolled";
  order: "asc" | "desc";
  page: number;
}

export const DEFAULT_LIST_STATE: ListState = { q: "", status: "active", whatsapp: null, subscription: null, serviceMode: null, sort: "name", order: "asc", page: 1 };

/** Reads the address bar. Anything unrecognised (a hand-edited URL) falls back to the default. */
export function parseListState(params: URLSearchParams): ListState {
  const status = params.get("status");
  const whatsapp = params.get("whatsapp");
  const serviceMode = params.get("serviceMode");
  const sort = params.get("sort");
  const order = params.get("order");
  const page = Number(params.get("page"));
  return {
    q: (params.get("q") ?? "").trim().slice(0, 100),
    status: (STUDENT_STATUS_FILTERS as readonly string[]).includes(status ?? "") ? (status as StatusFilter) : DEFAULT_LIST_STATE.status,
    whatsapp: whatsapp === "confirmed" || whatsapp === "unconfirmed" ? whatsapp : null,
    subscription: params.get("subscription") === "none" ? "none" : null,
    serviceMode: serviceMode === "unclassified" || serviceMode === "dine_in" || serviceMode === "tiffin" ? serviceMode : null,
    sort: sort === "enrolled" ? "enrolled" : "name",
    order: order === "desc" ? "desc" : "asc",
    page: Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1,
  };
}

/** Writes the address bar, leaving out everything that is just the default. */
export function toSearchParams(state: ListState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.status !== DEFAULT_LIST_STATE.status) params.set("status", state.status);
  if (state.whatsapp) params.set("whatsapp", state.whatsapp);
  if (state.subscription) params.set("subscription", state.subscription);
  if (state.serviceMode) params.set("serviceMode", state.serviceMode);
  if (state.sort !== DEFAULT_LIST_STATE.sort) params.set("sort", state.sort);
  if (state.order !== DEFAULT_LIST_STATE.order) params.set("order", state.order);
  if (state.page > 1) params.set("page", String(state.page));
  return params;
}

export function toApiQuery(state: ListState): ListQuery {
  return {
    ...(state.q ? { q: state.q } : {}),
    status: state.status,
    ...(state.whatsapp ? { whatsapp: state.whatsapp } : {}),
    ...(state.subscription ? { subscription: state.subscription } : {}),
    ...(state.serviceMode ? { serviceMode: state.serviceMode } : {}),
    sort: state.sort,
    order: state.order,
    limit: PAGE_SIZE,
    offset: (state.page - 1) * PAGE_SIZE,
  };
}

/** Is anything narrowing the list beyond "all active students"? */
export function hasActiveFilters(state: ListState): boolean {
  return state.q !== "" || state.status !== DEFAULT_LIST_STATE.status || state.whatsapp !== null || state.subscription !== null || state.serviceMode !== null;
}
