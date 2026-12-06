import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { menuDayKeys } from "../menu-days/menu-days.queries";
import {
  getMealVersion,
  getPublication,
  getPublishedMenus,
  listAllMealTypes,
  listMealVersions,
  listPublications,
  previewPublication,
  publishMenus,
  withdrawMenus,
  type PublishBody,
  type RangeChoice,
  type WithdrawBody,
} from "./publishing.api";

/** Every key starts with the mess id, so leaving a mess drops all of it (see MesswalaLayout). */
export const publishingKeys = {
  publications: (messId: string) => ["mess", messId, "publications"] as const,
  publicationList: (messId: string, limit: number, offset: number) => ["mess", messId, "publications", "list", { limit, offset }] as const,
  publication: (messId: string, id: string) => ["mess", messId, "publications", "detail", id] as const,
  published: (messId: string) => ["mess", messId, "published-menus"] as const,
  publishedRange: (messId: string, from: string, to: string) => ["mess", messId, "published-menus", { from, to }] as const,
  versions: (messId: string, date: string, mealTypeId: string) => ["mess", messId, "published-menus", "versions", date, mealTypeId] as const,
  version: (messId: string, date: string, mealTypeId: string, version: number) =>
    ["mess", messId, "published-menus", "versions", date, mealTypeId, version] as const,
  mealTypes: (messId: string) => ["mess", messId, "meal-types", "all"] as const,
};

export function useAllMealTypes(messId: string, enabled = true) {
  return useQuery({ queryKey: publishingKeys.mealTypes(messId), queryFn: ({ signal }) => listAllMealTypes(messId, signal), enabled });
}

export function usePublications(messId: string, limit: number, offset: number, enabled = true) {
  return useQuery({
    queryKey: publishingKeys.publicationList(messId, limit, offset),
    queryFn: ({ signal }) => listPublications(messId, { limit, offset }, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function usePublication(messId: string, id: string, enabled = true) {
  return useQuery({ queryKey: publishingKeys.publication(messId, id), queryFn: ({ signal }) => getPublication(messId, id, signal), enabled });
}

export function usePublishedMenus(messId: string, range: { from: string; to: string } | null, enabled = true) {
  return useQuery({
    queryKey: publishingKeys.publishedRange(messId, range?.from ?? "", range?.to ?? ""),
    queryFn: ({ signal }) => getPublishedMenus(messId, range?.from ?? "", range?.to ?? "", signal),
    enabled: enabled && range !== null,
  });
}

export function useMealVersions(messId: string, date: string, mealTypeId: string, enabled = true) {
  return useQuery({
    queryKey: publishingKeys.versions(messId, date, mealTypeId),
    queryFn: ({ signal }) => listMealVersions(messId, date, mealTypeId, signal),
    enabled,
  });
}

export function useMealVersion(messId: string, date: string, mealTypeId: string, version: number | null) {
  return useQuery({
    queryKey: publishingKeys.version(messId, date, mealTypeId, version ?? 0),
    queryFn: ({ signal }) => getMealVersion(messId, date, mealTypeId, version ?? 0, signal),
    enabled: version !== null,
  });
}

/** Preview (no side effects), publish and withdraw. A write refreshes everything that shows published state. */
export function usePublishingActions(messId: string) {
  const client = useQueryClient();
  const changed = () => {
    void client.invalidateQueries({ queryKey: publishingKeys.publications(messId) });
    void client.invalidateQueries({ queryKey: publishingKeys.published(messId) });
    void client.invalidateQueries({ queryKey: menuDayKeys.all(messId) });
  };
  return {
    preview: useMutation({ mutationFn: (body: RangeChoice) => previewPublication(messId, body) }),
    publish: useMutation({ mutationFn: (body: PublishBody) => publishMenus(messId, body), onSuccess: changed }),
    withdraw: useMutation({ mutationFn: (body: WithdrawBody) => withdrawMenus(messId, body), onSuccess: changed }),
  };
}
