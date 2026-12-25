import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearOverride, getMenuDay, previewDay, publishDay, setOverride, withdrawDay } from "./menuedit.api";

export const dayKey = (messId: string, date: string) => ["mess", messId, "menu-day", date] as const;
export const useMenuDay = (messId: string, date: string | null) => useQuery({ queryKey: dayKey(messId, date ?? ""), queryFn: ({ signal }) => getMenuDay(messId, date!, signal), enabled: date !== null, staleTime: 0 });

/** Everything that shows a menu is refreshed after a change (the day, the calendar, what students see). */
function useAfter(messId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["mess", messId] });
}
export function useSetOverride(messId: string, date: string) {
  const after = useAfter(messId);
  return useMutation({ mutationFn: (v: { mealTypeId: string; body: Parameters<typeof setOverride>[3] }) => setOverride(messId, date, v.mealTypeId, v.body), onSuccess: after });
}
export function useClearOverride(messId: string, date: string) {
  const after = useAfter(messId);
  return useMutation({ mutationFn: (mealTypeId: string) => clearOverride(messId, date, mealTypeId), onSuccess: after });
}
export const usePreviewDay = (messId: string, date: string) => useMutation({ mutationFn: (templateId: string | null) => previewDay(messId, date, templateId) });
export function usePublishDay(messId: string, date: string) {
  const after = useAfter(messId);
  return useMutation({ mutationFn: (v: { templateId: string | null; digest: string }) => publishDay(messId, date, v.templateId, v.digest), onSuccess: after });
}
export function useWithdrawDay(messId: string, date: string) {
  const after = useAfter(messId);
  return useMutation({ mutationFn: () => withdrawDay(messId, date), onSuccess: after });
}
