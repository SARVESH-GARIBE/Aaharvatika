import { NotificationList } from "../../src/notifications/NotificationsScreen";
import { KITCHEN_SCOPE } from "../../src/notifications/notifications.api";

/** Menus, closures and shortages only (the server never sends the kitchen money or student details). */
export default function KitchenNotifications() {
  return <NotificationList scope={KITCHEN_SCOPE} />;
}
