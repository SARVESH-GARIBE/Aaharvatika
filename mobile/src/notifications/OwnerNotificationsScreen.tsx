import { useActiveMess } from "../mess/ActiveMess";
import { MessChips } from "../ui/components";
import { NotificationList } from "./NotificationsScreen";

export default function OwnerNotificationsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <NotificationList key={active.messId} scope={active.messId} header={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}
