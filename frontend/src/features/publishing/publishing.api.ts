import type {
  MealTypeListResponse,
  MealVersionListResponse,
  MealVersionResponse,
  PreviewResponse,
  PublicationDetailResponse,
  PublicationListResponse,
  PublishedMenusResponse,
  PublishResponse,
  WithdrawResponse,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const publications = (messId: string) => `${mess(messId)}/menu-publications`;
const versions = (messId: string, date: string, mealTypeId: string) =>
  `${mess(messId)}/published-menus/${encodeURIComponent(date)}/meals/${encodeURIComponent(mealTypeId)}/versions`;
const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

/** What is previewed, and then published exactly as previewed. */
export interface RangeChoice {
  from: string;
  to: string;
  /** null = only the changes made for single days (no template). */
  templateId: string | null;
  closedDays: "skip" | "include";
}

export interface PublishBody extends RangeChoice {
  digest: string;
  changeNote: string | null;
}

export interface WithdrawBody {
  from: string;
  to: string;
  changeNote: string | null;
}

/** No side effects on the server: it only computes what publishing would do. */
export const previewPublication = (messId: string, body: RangeChoice) =>
  api<PreviewResponse>(`${publications(messId)}/preview`, { method: "POST", body });

export const publishMenus = (messId: string, body: PublishBody) => api<PublishResponse>(publications(messId), { method: "POST", body });

export const withdrawMenus = (messId: string, body: WithdrawBody) =>
  api<WithdrawResponse>(`${publications(messId)}/withdraw`, { method: "POST", body });

export const listPublications = (messId: string, page: { limit: number; offset: number }, signal?: AbortSignal) =>
  api<PublicationListResponse>(publications(messId), { query: page, ...withSignal(signal) });

export const getPublication = (messId: string, publicationId: string, signal?: AbortSignal) =>
  api<PublicationDetailResponse>(`${publications(messId)}/${encodeURIComponent(publicationId)}`, withSignal(signal));

export const getPublishedMenus = (messId: string, from: string, to: string, signal?: AbortSignal) =>
  api<PublishedMenusResponse>(`${mess(messId)}/published-menus`, { query: { from, to }, ...withSignal(signal) });

export const listMealVersions = (messId: string, date: string, mealTypeId: string, signal?: AbortSignal) =>
  api<MealVersionListResponse>(versions(messId, date, mealTypeId), withSignal(signal));

export const getMealVersion = (messId: string, date: string, mealTypeId: string, version: number, signal?: AbortSignal) =>
  api<MealVersionResponse>(`${versions(messId, date, mealTypeId)}/${version}`, withSignal(signal));

/** Every meal type, archived ones included (history may name them), with the mess's zone and today. */
export const listAllMealTypes = (messId: string, signal?: AbortSignal) =>
  api<MealTypeListResponse>(`${mess(messId)}/meal-types`, { query: { includeArchived: true }, ...withSignal(signal) });
