import { useLocalSearchParams } from "expo-router";
import { StatementScreen } from "../../../../src/billing/CyclesScreens";
import { MessGuard } from "../../../../src/mess/ActiveMess";

export default function Route() {
  const { messId } = useLocalSearchParams<{ messId?: string }>();
  return (
    <MessGuard routeMessId={messId} fallback="/billing/cycles">
      <StatementScreen />
    </MessGuard>
  );
}
