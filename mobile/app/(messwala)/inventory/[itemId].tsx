import { useLocalSearchParams } from "expo-router";
import ItemScreen from "../../../src/inventory/ItemScreen";
import { MessGuard } from "../../../src/mess/ActiveMess";

export default function Route() {
  const { messId } = useLocalSearchParams<{ messId?: string }>();
  return (
    <MessGuard routeMessId={messId} fallback="/inventory">
      <ItemScreen />
    </MessGuard>
  );
}
