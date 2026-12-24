import { useLocalSearchParams } from "expo-router";
import StudentDetailScreen from "../../../src/students/StudentDetailScreen";
import { MessGuard } from "../../../src/mess/ActiveMess";

export default function Route() {
  const { messId } = useLocalSearchParams<{ messId?: string }>();
  return (
    <MessGuard routeMessId={messId} fallback="/students">
      <StudentDetailScreen />
    </MessGuard>
  );
}
