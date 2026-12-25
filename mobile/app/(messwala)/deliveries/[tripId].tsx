import { useLocalSearchParams } from "expo-router";
import TripDetailScreen from "../../../src/deliveries/TripDetailScreen";
import { MessGuard } from "../../../src/mess/ActiveMess";

export default function Route() {
  const { messId } = useLocalSearchParams<{ messId?: string }>();
  return (
    <MessGuard routeMessId={messId} fallback="/deliveries">
      <TripDetailScreen />
    </MessGuard>
  );
}
