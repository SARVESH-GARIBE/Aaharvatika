import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as s from "./setup.api";

const root = (m: string) => ["mess", m] as const;
export const useMealTypes = (m: string) => useQuery({ queryKey: [...root(m), "meal-types"], queryFn: ({ signal }) => s.listMealTypes(m, signal) });
export const useTemplates = (m: string) => useQuery({ queryKey: [...root(m), "templates"], queryFn: ({ signal }) => s.listTemplates(m, signal) });
export const useTemplate = (m: string, id: string) => useQuery({ queryKey: [...root(m), "template", id], queryFn: ({ signal }) => s.getTemplate(m, id, signal), staleTime: 0 });

/** Anything that changes meal types or templates also changes what a day shows, so the whole mess's menu data is refreshed. */
function useChange<V, R>(m: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: root(m) }) });
}
export const useCreateMealType = (m: string) => useChange(m, (name: string) => s.createMealType(m, name));
export const useRenameMealType = (m: string) => useChange(m, (v: { id: string; name: string }) => s.renameMealType(m, v.id, v.name));
export const useArchiveMealType = (m: string) => useChange(m, (id: string) => s.archiveMealType(m, id));
export const useRestoreMealType = (m: string) => useChange(m, (id: string) => s.restoreMealType(m, id));
export const useReorderMealTypes = (m: string) => useChange(m, (ids: string[]) => s.reorderMealTypes(m, ids));
export const useSetWindow = (m: string) => useChange(m, (v: { id: string; body: Parameters<typeof s.setServiceWindow>[2] }) => s.setServiceWindow(m, v.id, v.body));
export const useCreateTemplate = (m: string) => useChange(m, (b: Parameters<typeof s.createTemplate>[1]) => s.createTemplate(m, b));
export const useSaveTemplate = (m: string, id: string) => useChange(m, (b: Parameters<typeof s.saveTemplate>[2]) => s.saveTemplate(m, id, b));
export const useArchiveTemplate = (m: string) => useChange(m, (id: string) => s.archiveTemplate(m, id));
export const useRestoreTemplate = (m: string) => useChange(m, (id: string) => s.restoreTemplate(m, id));
export const useSetDefaultTemplate = (m: string) => useChange(m, (id: string | null) => s.setDefaultTemplate(m, id));
