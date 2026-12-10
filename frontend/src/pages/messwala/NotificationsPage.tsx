import { NotificationCentre } from "../../features/notifications/NotificationCentre";
import { useMess } from "../../routes/mess-context";

export function NotificationsPage() {
  const { membership } = useMess();
  return <NotificationCentre messId={membership.messId} description="Payments, enrollments, menus, closures, shortages and anything that needs your attention." />;
}
