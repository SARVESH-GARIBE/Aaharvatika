import { useActiveMess } from "../mess/ActiveMess";
import { NotificationsScreen } from "./NotificationsScreen";

/** The Messwala's in-app notifications for the mess shown at the top of the app. */
export default function OwnerNotificationsScreen() {
  const { active } = useActiveMess();
  return <NotificationsScreen scope={{ kind: "messwala", messId: active.messId }} />;
}
