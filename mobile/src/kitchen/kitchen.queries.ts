import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkIn, checkOut, confirmMeal, getKitchenMenus, getKitchenSummary, getKitchenToday, getOwnAttendance, searchStudents, setCooking } from "./kitchen.api";

export const kitchenKeys = { all: ["kitchen"] as const, today: ["kitchen", "today"] as const, summary: ["kitchen", "summary"] as const, menus: ["kitchen", "menus"] as const, attendance: ["kitchen", "attendance"] as const };

export const useKitchenToday = () => useQuery({ queryKey: kitchenKeys.today, queryFn: ({ signal }) => getKitchenToday(signal), refetchInterval: 60_000 });
export const useKitchenSummary = () => useQuery({ queryKey: kitchenKeys.summary, queryFn: ({ signal }) => getKitchenSummary(signal) });
export const useKitchenMenus = () => useQuery({ queryKey: kitchenKeys.menus, queryFn: ({ signal }) => getKitchenMenus(signal) });
export const useOwnAttendance = () => useQuery({ queryKey: kitchenKeys.attendance, queryFn: ({ signal }) => getOwnAttendance(signal) });

export const useStudentSearch = (q: string) => useQuery({ queryKey: ["kitchen", "students", q], queryFn: ({ signal }) => searchStudents(q, signal), enabled: q.trim().length >= 2 });

/** Confirms one student's meal. Also after a refusal the search is re-read: the meal may just have been collected elsewhere. */
export function useConfirmMeal() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof confirmMeal>[0]) => confirmMeal(b), onSettled: () => qc.invalidateQueries({ queryKey: kitchenKeys.all }) });
}
export function useSetCooking() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof setCooking>[0]) => setCooking(b), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenKeys.today }) });
}
export function useAttendanceAction() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (kind: "in" | "out") => (kind === "in" ? checkIn() : checkOut()), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenKeys.attendance }) });
}
