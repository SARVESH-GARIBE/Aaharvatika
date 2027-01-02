import { useActiveMess } from "../mess/ActiveMess";
import { Assistant } from "./AssistantScreen";

export default function OwnerAssistantScreen() {
  const { active } = useActiveMess();
  return <Assistant key={active.messId} scope={active.messId} />;
}
