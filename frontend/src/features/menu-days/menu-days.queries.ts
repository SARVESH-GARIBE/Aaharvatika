import type { CopyFromVersionRequest, MenuDayResponse, SetOverrideRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearOverride, copyFromVersion, getCalendar, getDay, setOverride } from "./menu-days.api";

/** Every key starts with the mess id, so leaving a mess drops its menus (see MesswalaLayout). */
export const menuDayKeys = {
  all: (messId: string) => ["mess", messId, "menu-days"] as const,
  calendars: (messId: string) => ["mess", messId, "menu-days", "calendar"] as const,
  calendar: (messId: string, from: string, to: string) => ["mess", messId, "menu-days", "calendar", { from, to }] as const,
  day: (messId: string, date: string) => ["mess", messId, "menu-days", "day", date] as const,
};

export function useMenuCalendar(messId: string, range: { from: string; to: string } | null, enabled = true) {
  return useQuery({
    queryKey: menuDayKeys.calendar(messId, range?.from ?? "", range?.to ?? ""),
    queryFn: ({ signal }) => getCalendar(messId, range?.from ?? "", range?.to ?? "", signal),
    enabled: enabled && range !== null,
  });
}

export function useMenuDay(messId: string, date: string, enabled = true) {
  return useQuery({ queryKey: menuDayKeys.day(messId, date), queryFn: ({ signal }) => getDay(messId, date, signal), enabled });
}

/** Writes to one date. Each answers with the whole day, which is shown at once; calendars are refreshed. */
export function useMenuDayActions(messId: string, date: string) {
  const client = useQueryClient();
  const done = (view: MenuDayResponse) => {
    client.setQueryData(menuDayKeys.day(messId, date), view);
    void client.invalidateQueries({ queryKey: menuDayKeys.calendars(messId) });
  };
  return {
    set: useMutation({
      mutationFn: ({ mealTypeId, body }: { mealTypeId: string; body: SetOverrideRequest }) => setOverride(messId, date, mealTypeId, body),
      onSuccess: done,
    }),
    clear: useMutation({ mutationFn: (mealTypeId: string) => clearOverride(messId, date, mealTypeId), onSuccess: done }),
    copy: useMutation({ mutationFn: (body: CopyFromVersionRequest) => copyFromVersion(messId, date, body), onSuccess: done }),
  };
}
