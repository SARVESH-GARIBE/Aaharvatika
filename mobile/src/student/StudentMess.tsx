import { createContext, useContext, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { StudentMembershipView } from "@aaharvatika/shared";
import { fetchStudentMe } from "../auth/auth.api";
import { STUDENT_ME_KEY } from "../auth/auth.hooks";
import { describeError } from "../lib/errors";
import { EmptyState, ErrorState, ListRow, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { ScrollView, Text, View } from "react-native";

interface Ctx {
  mess: StudentMembershipView;
  count: number;
  change: () => void;
}
const StudentMessContext = createContext<Ctx | null>(null);

/** The mess the student is looking at. A student of several messes chooses one first; a student of one is taken straight in. */
export function StudentMessProvider({ children }: { children: ReactNode }) {
  const me = useQuery({ queryKey: STUDENT_ME_KEY, queryFn: fetchStudentMe, retry: false });
  const [chosen, setChosen] = useState<string | null>(null);
  if (me.isPending) return <Splash />;
  if (me.isError) return <ErrorState title="Your account could not be loaded" message={describeError(me.error).message} requestId={describeError(me.error).requestId} onRetry={() => void me.refetch()} />;
  const list = me.data?.memberships ?? [];
  const mess = list.length === 1 ? list[0] : list.find((m) => m.membershipId === chosen);
  if (list.length === 0) return <EmptyState art="emptyPlate" text="You are not an active student of any mess right now. Ask your mess to check your number." />;
  if (!mess) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.sm }}>
        <Text style={{ fontSize: 18, fontWeight: "700", color: colors.charcoal }}>Choose your mess</Text>
        <View style={{ gap: space.sm }}>
          {list.map((m) => (
            <ListRow key={m.membershipId} title={m.messName} subtitle={m.displayName || null} accessibilityLabel={`Open ${m.messName}`} onPress={() => setChosen(m.membershipId)} />
          ))}
        </View>
      </ScrollView>
    );
  }
  return <StudentMessContext.Provider value={{ mess, count: list.length, change: () => setChosen(null) }}>{children}</StudentMessContext.Provider>;
}

export function useStudentMess(): Ctx {
  const c = useContext(StudentMessContext);
  if (!c) throw new Error("useStudentMess is used outside StudentMessProvider");
  return c;
}
