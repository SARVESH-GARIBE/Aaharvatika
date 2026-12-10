import { NotificationCentre } from "../../features/notifications/NotificationCentre";
import { KITCHEN_SCOPE } from "../../features/notifications/notifications.api";

/** Kitchen notifications: menus, closures and shortages only (the server never sends money or student details). */
export function KitchenNotificationsPage() {
  return <NotificationCentre messId={KITCHEN_SCOPE} description="Menu changes, closures and shortages for your kitchen." />;
}
