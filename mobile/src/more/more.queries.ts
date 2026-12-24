import { useQuery } from "@tanstack/react-query";
import { getMess, getProfile } from "./more.api";

// "account" is not the "auth" prefix, so signing out or in drops these (the session query alone is kept).
export const useProfile = () => useQuery({ queryKey: ["account", "profile"], queryFn: ({ signal }) => getProfile(signal) });
export const useMessDetails = (messId: string) => useQuery({ queryKey: ["mess", messId, "details"], queryFn: ({ signal }) => getMess(messId, signal) });
