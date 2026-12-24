import { useLocalSearchParams } from "expo-router";
import AccountScreen from "../../../../src/billing/AccountScreen";
import { MessGuard } from "../../../../src/mess/ActiveMess";

export default function Route() {
  const { messId } = useLocalSearchParams<{ messId?: string }>();
  return (
    <MessGuard routeMessId={messId} fallback="/billing">
      <AccountScreen />
    </MessGuard>
  );
}
