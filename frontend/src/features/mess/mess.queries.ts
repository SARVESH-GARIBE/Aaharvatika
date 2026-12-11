import type { CreateMessRequest, ImportStudentsRequest, ServiceWindowRequest, StaffRole } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ME_KEY } from "../../lib/query-client";
import * as messApi from "./mess.api";

export const messKeys = {
  mess: (messId: string) => ["mess", messId, "profile"] as const,
  /** Shared prefix of every cached meal-type list (publishing, templates, setup). */
  mealTypes: (messId: string) => ["mess", messId, "meal-types"] as const,
  windows: (messId: string, mealTypeId: string) => ["mess", messId, "meal-types", "windows", mealTypeId] as const,
  menuSettings: (messId: string) => ["mess", messId, "menu-settings"] as const,
  members: (messId: string, includeInactive: boolean) => ["mess", messId, "members", includeInactive] as const,
  membersAll: (messId: string) => ["mess", messId, "members"] as const,
  students: (messId: string) => ["mess", messId, "students"] as const,
};

/** A new mess appears in the signed-in user's memberships: refresh them. */
export function useCreateMess() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateMessRequest) => messApi.createMess(body),
    onSuccess: () => client.invalidateQueries({ queryKey: ME_KEY }),
  });
}

export const useMessProfile = (messId: string) => useQuery({ queryKey: messKeys.mess(messId), queryFn: ({ signal }) => messApi.getMess(messId, signal) });
export const useServiceWindows = (messId: string, mealTypeId: string) =>
  useQuery({ queryKey: messKeys.windows(messId, mealTypeId), queryFn: ({ signal }) => messApi.getServiceWindows(messId, mealTypeId, signal) });
export const useMenuSettings = (messId: string) => useQuery({ queryKey: messKeys.menuSettings(messId), queryFn: ({ signal }) => messApi.getMenuSettings(messId, signal) });
export const useMembers = (messId: string, includeInactive: boolean) =>
  useQuery({ queryKey: messKeys.members(messId, includeInactive), queryFn: ({ signal }) => messApi.listMembers(messId, includeInactive, signal) });

/** Setup writes: each refreshes what it may have changed (meal types are read by menus, templates and billing). */
export function useSetupActions(messId: string) {
  const client = useQueryClient();
  const refresh = (...keys: ReadonlyArray<readonly unknown[]>) => () => {
    for (const key of keys) void client.invalidateQueries({ queryKey: key });
  };
  const mealTypes = refresh(messKeys.mealTypes(messId));
  return {
    setCity: useMutation({ mutationFn: (city: string) => messApi.setCity(messId, city), onSuccess: refresh(messKeys.mess(messId)) }),
    setTimeZone: useMutation({ mutationFn: (tz: string) => messApi.setTimeZone(messId, tz), onSuccess: refresh(messKeys.mess(messId), messKeys.mealTypes(messId), ME_KEY) }),
    createMealType: useMutation({ mutationFn: (name: string) => messApi.createMealType(messId, name), onSuccess: mealTypes }),
    renameMealType: useMutation({ mutationFn: (v: { id: string; name: string }) => messApi.renameMealType(messId, v.id, v.name), onSuccess: mealTypes }),
    archiveMealType: useMutation({ mutationFn: (v: { id: string; archived: boolean }) => messApi.setMealTypeArchived(messId, v.id, v.archived), onSuccess: mealTypes }),
    reorderMealTypes: useMutation({ mutationFn: (ids: string[]) => messApi.reorderMealTypes(messId, ids), onSuccess: refresh(["mess", messId]) }),
    setServiceWindow: useMutation({ mutationFn: (v: { id: string; body: ServiceWindowRequest }) => messApi.setServiceWindow(messId, v.id, v.body), onSuccess: mealTypes }),
    setDefaultTemplate: useMutation({ mutationFn: (id: string | null) => messApi.setMenuSettings(messId, id), onSuccess: refresh(messKeys.menuSettings(messId), ["mess", messId, "templates"]) }),
  };
}

export function useStaffActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = () => void client.invalidateQueries({ queryKey: messKeys.membersAll(messId) });
  return {
    add: useMutation({ mutationFn: (v: { email: string; role: StaffRole }) => messApi.addStaff(messId, v.email, v.role), onSuccess }),
    changeRole: useMutation({ mutationFn: (v: { id: string; role: StaffRole }) => messApi.changeStaffRole(messId, v.id, v.role), onSuccess }),
    deactivate: useMutation({ mutationFn: (id: string) => messApi.deactivateStaff(messId, id), onSuccess }),
    reactivate: useMutation({ mutationFn: (v: { id: string; role: StaffRole }) => messApi.reactivateStaff(messId, v.id, v.role), onSuccess }),
  };
}

export function useStudentSetupActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = () => void client.invalidateQueries({ queryKey: messKeys.students(messId) });
  return {
    rename: useMutation({ mutationFn: (v: { id: string; name: string }) => messApi.renameStudent(messId, v.id, v.name), onSuccess }),
    importRows: useMutation({ mutationFn: (body: ImportStudentsRequest) => messApi.importStudents(messId, body), onSuccess }),
  };
}
