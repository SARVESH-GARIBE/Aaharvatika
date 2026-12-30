import type { KitchenConfirm, KitchenQrSettings, StudentAccessRegister, StudentAccessRegisterResponse, StudentAccessRequest, StudentAccessVerify, StudentAccessVerifyResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api-client";
import { mealKeys } from "../meals/meals.queries";
import { STUDENT_ME_KEY } from "../student-auth/student-auth.hooks";
import * as dineIn from "./dine-in.api";

const qrKey = (messId: string) => ["mess", messId, "kitchen-qr"] as const;

export const useKitchenQr = (messId: string) => useQuery({ queryKey: qrKey(messId), queryFn: ({ signal }) => dineIn.getKitchenQr(messId, signal) });

export function useKitchenQrActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = (data: Awaited<ReturnType<typeof dineIn.getKitchenQr>>) => client.setQueryData(qrKey(messId), data);
  return {
    regenerate: useMutation({ mutationFn: () => dineIn.regenerateKitchenQr(messId), onSuccess }),
    share: useMutation({ mutationFn: () => dineIn.shareKitchenQr(messId) }),
    settings: useMutation({ mutationFn: (body: KitchenQrSettings) => dineIn.setKitchenQrSettings(messId, body), onSuccess }),
    revoke: useMutation({ mutationFn: () => dineIn.revokeKitchenQr(messId), onSuccess }),
  };
}

/** The kitchen staff's own read of their mess's QR. */
export const useKitchenQrForKitchen = () => useQuery({ queryKey: ["kitchen", "kitchen-qr"], queryFn: ({ signal }) => dineIn.getKitchenQrForKitchen(signal) });

export const usePublicKitchenQr = (token: string) =>
  useQuery({
    queryKey: ["kitchen-qr-public", token],
    queryFn: ({ signal }) => dineIn.getPublicKitchenQr(token, signal),
    retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status === 404),
  });

/** Asking for the one-time code. The code itself never reaches the page: it goes to the student's phone. */
export const useRequestStudentCode = () => useMutation({ mutationFn: (body: StudentAccessRequest) => dineIn.requestStudentCode(body) });

/** A session starts from an empty cache. Only a signed-in answer sets one; the others open nothing. */
function startSession(client: ReturnType<typeof useQueryClient>, answer: StudentAccessVerifyResponse | StudentAccessRegisterResponse) {
  if (answer.status !== "SIGNED_IN") return;
  client.clear();
  client.setQueryData(STUDENT_ME_KEY, { memberships: answer.memberships });
}
export function useVerifyStudentAccess() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (body: StudentAccessVerify) => dineIn.verifyStudentAccess(body), onSuccess: (answer) => startSession(client, answer) });
}
export function useRegisterStudentAccess() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (body: StudentAccessRegister) => dineIn.registerStudentAccess(body), onSuccess: (answer) => startSession(client, answer) });
}
/** Scanning again while already signed in on this phone. */
export function useScanKitchenQr() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { messId: string; token: string }) => dineIn.scanKitchenQr(v.messId, v.token),
    onSuccess: (_o, v) => void client.invalidateQueries({ queryKey: ["student", v.messId] }),
  });
}

/** Today's meals refresh every minute: the window opens and closes while the page is open. */
export const useDineInToday = (messId: string) =>
  useQuery({ queryKey: ["student", messId, "dine-in", "today"], queryFn: ({ signal }) => dineIn.getDineInToday(messId, signal), refetchInterval: 60_000 });

export const useDineInHistory = (messId: string, month?: string) =>
  useQuery({ queryKey: ["student", messId, "dine-in", "history", month ?? "current"], queryFn: ({ signal }) => dineIn.getDineInHistory(messId, month, signal) });

export const useOwnAttendance = (messId: string) => useQuery({ queryKey: ["student", messId, "attendance"], queryFn: ({ signal }) => dineIn.getOwnAttendance(messId, signal) });

export const useKitchenStudentSearch = (q: string) =>
  useQuery({ queryKey: ["kitchen", "students", q], queryFn: ({ signal }) => dineIn.searchKitchenStudents(q, signal), enabled: q.trim().length >= 2 });

export function useKitchenConfirm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: KitchenConfirm) => dineIn.confirmKitchenCollection(body),
    // Also after a refusal: the student's meal may have just been collected from another device.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["kitchen", "students"] });
      void client.invalidateQueries({ queryKey: mealKeys.kitchenSummary });
    },
  });
}
