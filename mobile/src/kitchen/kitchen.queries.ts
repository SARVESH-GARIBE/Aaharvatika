import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkIn, checkOut, collect, getKitchenMenus, getKitchenSummary, getKitchenToday, getOwnAttendance, setCooking } from "./kitchen.api";

export const kitchenKeys = { all: ["kitchen"] as const, today: ["kitchen", "today"] as const, summary: ["kitchen", "summary"] as const, menus: ["kitchen", "menus"] as const, attendance: ["kitchen", "attendance"] as const };

export const useKitchenToday = () => useQuery({ queryKey: kitchenKeys.today, queryFn: ({ signal }) => getKitchenToday(signal), refetchInterval: 60_000 });
export const useKitchenSummary = () => useQuery({ queryKey: kitchenKeys.summary, queryFn: ({ signal }) => getKitchenSummary(signal) });
export const useKitchenMenus = () => useQuery({ queryKey: kitchenKeys.menus, queryFn: ({ signal }) => getKitchenMenus(signal) });
export const useOwnAttendance = () => useQuery({ queryKey: kitchenKeys.attendance, queryFn: ({ signal }) => getOwnAttendance(signal) });

export function useCollect() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (token: string) => collect(token), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenKeys.all }) });
}
export function useSetCooking() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof setCooking>[0]) => setCooking(b), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenKeys.today }) });
}
export function useAttendanceAction() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (kind: "in" | "out") => (kind === "in" ? checkIn() : checkOut()), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenKeys.attendance }) });
}
