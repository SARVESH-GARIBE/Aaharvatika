import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { changePassword, getMess, getProfile, setCity, updateProfile } from "./more.api";

// "account" is not the "auth" prefix, so signing out or in drops these (the session query alone is kept).
export const useProfile = () => useQuery({ queryKey: ["account", "profile"], queryFn: ({ signal }) => getProfile(signal) });
export const useMessDetails = (messId: string) => useQuery({ queryKey: ["mess", messId, "details"], queryFn: ({ signal }) => getMess(messId, signal) });

export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: updateProfile, onSuccess: (p) => { qc.setQueryData(["account", "profile"], p); void qc.invalidateQueries({ queryKey: ["auth"] }); } });
}
export const useChangePassword = () => useMutation({ mutationFn: changePassword });
export function useSetCity(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (city: Parameters<typeof setCity>[1]) => setCity(messId, city), onSuccess: (m) => qc.setQueryData(["mess", messId, "details"], m) });
}
