import { AUTO_MESSAGE_KEYS, AUTO_MESSAGE_LABELS, type AutoMessagesResponse, type AutoMessageSettings } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { Switch, Text, View } from "react-native";
import { describeError } from "../lib/errors";
import { useMessMutation } from "../lib/useMessMutation";
import { Body, Card } from "../ui/components";
import { colors, space } from "../ui/theme";
import { getAutoMessages, setAutoMessages } from "./whatsapp.api";

/** The same switches as the website's WhatsApp page. */
export function AutoMessagesCard({ messId }: { messId: string }) {
  const q = useQuery({ queryKey: ["mess", messId, "whatsapp", "auto-messages"], queryFn: ({ signal }) => getAutoMessages(messId, signal) });
  const set = useMessMutation<AutoMessageSettings, AutoMessagesResponse>(messId, (next) => setAutoMessages(messId, next));
  const data = q.data;
  return (
    <Card title="Automatic messages">
      {q.isError && !data ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {data ? (
        <>
          <Body>{`${data.reachable} of ${data.students} students can be reached now. The other ${data.students - data.reachable} are skipped until they message the mess (WhatsApp allows 24 hours).`}</Body>
          {AUTO_MESSAGE_KEYS.map((k) => (
            <View key={k} style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.charcoal, fontWeight: "600" }}>{AUTO_MESSAGE_LABELS[k].label}</Text>
                <Text style={{ color: colors.muted, fontSize: 13 }}>{AUTO_MESSAGE_LABELS[k].hint}</Text>
              </View>
              <Switch accessibilityLabel={AUTO_MESSAGE_LABELS[k].label} value={data.settings[k]} disabled={set.isPending} trackColor={{ true: colors.brand600 }} onValueChange={(on) => set.mutate({ ...data.settings, [k]: on })} />
            </View>
          ))}
        </>
      ) : null}
      {set.isError ? <Body tone="error">{describeError(set.error).message}</Body> : null}
    </Card>
  );
}
