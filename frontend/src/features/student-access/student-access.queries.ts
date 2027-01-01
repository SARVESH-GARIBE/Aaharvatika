import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { STUDENT_ME_KEY } from "../student-auth/student-auth.hooks";
import * as access from "./student-access.api";

export const usePublicKitchenQr = (token: string) => useQuery({ queryKey: ["kitchen-qr", "public", token], queryFn: ({ signal }) => access.getPublicKitchenQr(token, signal), retry: false, staleTime: 60_000 });
export const useRequestStudentCode = () => useMutation({ mutationFn: access.requestStudentCode });
export const useVerifyStudentCode = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: access.verifyStudentCode, onSuccess: () => qc.invalidateQueries({ queryKey: STUDENT_ME_KEY }) });
};
export const useExchangeStudentLink = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: access.exchangeStudentLink, onSuccess: () => qc.invalidateQueries({ queryKey: STUDENT_ME_KEY }) });
};
export const useStudentSignOut = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: access.studentSignOut,
    onSuccess: () => {
      // Nothing of this student stays in memory once the device is signed out.
      qc.removeQueries({ queryKey: ["student"] });
    },
  });
};

const qrKey = (messId: string) => ["kitchen-qr", "mess", messId] as const;
export const useKitchenQr = (messId: string) => useQuery({ queryKey: qrKey(messId), queryFn: ({ signal }) => access.getKitchenQr(messId, signal) });
export const useKitchenQrActions = (messId: string) => {
  const qc = useQueryClient();
  const set = (data: unknown) => qc.setQueryData(qrKey(messId), data);
  return {
    create: useMutation({ mutationFn: () => access.createKitchenQr(messId), onSuccess: set }),
    revoke: useMutation({ mutationFn: () => access.revokeKitchenQr(messId), onSuccess: set }),
  };
};
export const useKitchenQrForKitchen = () => useQuery({ queryKey: ["kitchen-qr", "kitchen"], queryFn: ({ signal }) => access.getKitchenQrForKitchen(signal) });
