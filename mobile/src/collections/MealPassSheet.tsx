import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type { ManualPassMealOption, ManualPassResponse } from "@aaharvatika/shared";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { Body, Button, Sheet } from "../ui/components";
import { colors } from "../ui/theme";
import { useIssuePass, usePassOptions } from "./collections.queries";

/**
 * A meal pass shown on this phone, for a student without WhatsApp: pick a meal whose collection window is open, show the
 * QR to the kitchen. The pass is a live credential: it is shown here only, never saved, and replacing an unused one is a
 * separate, explicit tap.
 */
export function MealPassSheet({ messId, studentId, studentName, onClose }: { messId: string; studentId: string; studentName: string; onClose: () => void }) {
  const options = usePassOptions(messId, studentId);
  const issue = useIssuePass(messId, studentId);
  const [pass, setPass] = useState<ManualPassResponse | null>(null);
  const err = issue.error ? describeError(issue.error) : null;

  const give = (m: ManualPassMealOption) => issue.mutate({ date: m.date, mealTypeId: m.mealTypeId, replace: m.livePass !== null }, { onSuccess: setPass });

  return (
    <Sheet title={`Meal pass — ${studentName}`} onClose={onClose}>
      {pass ? (
        <View style={{ alignItems: "center", gap: 10 }}>
          <QrMatrix rows={pass.qr.rows} label={`Meal pass for ${pass.studentName}`} />
          <Text style={{ fontSize: 16, fontWeight: "800", color: colors.charcoal }}>{`${pass.mealName} · ${formatBusinessDate(pass.date)}`}</Text>
          <Text style={{ color: colors.muted }}>{`Valid ${formatTimeIn(pass.validFrom, "Asia/Kolkata")} – ${formatTimeIn(pass.validUntil, "Asia/Kolkata")}`}</Text>
          {pass.replaced > 0 ? <Text style={{ color: colors.warning700 }}>The earlier pass for this meal no longer works.</Text> : null}
          <Button label="Done" onPress={onClose} />
        </View>
      ) : (
        <>
          {options.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
          {options.isError ? <Body tone="error">{describeError(options.error).message}</Body> : null}
          {options.data && !options.data.eligible ? <Body>This student cannot get a pass now (deactivated or wrong number).</Body> : null}
          {options.data?.eligible && options.data.meals.length === 0 ? <Body>No meal is open for collection right now. A pass can be made from 30 minutes before a meal until it ends.</Body> : null}
          {options.data?.eligible
            ? options.data.meals.map((m) => (
                <View key={`${m.date}-${m.mealTypeId}`} style={{ gap: 6 }}>
                  <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.mealName}</Text>
                  <Text style={{ color: colors.muted }}>{`${formatTimeIn(m.startsAt, options.data.timeZone)} – ${formatTimeIn(m.endsAt, options.data.timeZone)}${m.collected ? " · already collected" : ""}`}</Text>
                  {m.livePass ? <Text style={{ color: colors.warning700 }}>A pass for this meal is already out. Showing a new one cancels it.</Text> : null}
                  {!m.collected ? <Button label={m.livePass ? `Replace pass for ${m.mealName}` : `Show pass for ${m.mealName}`} onPress={() => give(m)} busy={issue.isPending} /> : null}
                </View>
              ))
            : null}
          {err ? <Body tone="error">{err.message}</Body> : null}
          <Button label="Close" variant="secondary" onPress={onClose} />
        </>
      )}
    </Sheet>
  );
}
