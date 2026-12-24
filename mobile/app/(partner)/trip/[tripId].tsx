import { useLocalSearchParams } from "expo-router";
import { TripScreen } from "../../../src/delivery/TripScreen";

export default function Trip() {
  const { tripId, messId } = useLocalSearchParams<{ tripId: string; messId: string }>();
  return <TripScreen tripId={String(tripId)} messId={String(messId)} />;
}
