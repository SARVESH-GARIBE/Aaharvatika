import { UpiSettings } from "../upi/UpiSettings";
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { useLogout, useMe } from "../auth/auth.hooks";
import { apiBase } from "../config";
import { describeError } from "../lib/errors";
import { formatPhone, formatDay } from "../lib/format";
import { can } from "../auth/gate";
import { PERMISSIONS } from "@aaharvatika/shared";
import { useActiveMess } from "../mess/ActiveMess";
import { ChipRow } from "../ui/layout";
import { LANGUAGE_NAMES, LANGUAGES, useLanguage, useNavText, useSetLanguage } from "../i18n";
import { Avatar, Chip, Button, Card, ErrorState, ListRow, Pill, SectionTitle } from "../ui/components";
import { Icon } from "../ui/Icon";
import { colors, space } from "../ui/theme";
import { useMessDetails, useProfile } from "./more.queries";
import { ChangePasswordSheet, CitySheet, EditNameSheet } from "./SettingsSheets";
import { dash, MESS_STATUS } from "./view";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.muted}>{label}</Text>
      <Text style={s.value}>{value}</Text>
    </View>
  );
}

function NavRow({ label, hint, onPress }: { label: string; hint: string; onPress: () => void }) {
  return <ListRow title={label} subtitle={hint} onPress={onPress} />;
}

function Failed({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  const d = describeError(error);
  return <ErrorState title={title} message={d.message} requestId={d.requestId} onRetry={onRetry} />;
}

export function MoreScreen() {
  const router = useRouter();
  const me = useMe().data;
  const { active, messes, setActiveId } = useActiveMess();
  const logout = useLogout();
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      <View style={s.hero}>
        <Avatar name={me?.user.name ?? "Account"} size={56} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.heading}>{me?.user.name ?? "Account"}</Text>
          {me?.user.email ? <Text style={s.muted}>{me.user.email}</Text> : null}
        </View>
      </View>

      <SectionTitle>{messes.length > 1 ? "Your messes" : "Your mess"}</SectionTitle>
      {messes.map((m) => {
        const on = m.messId === active.messId;
        const st = MESS_STATUS[m.messStatus];
        return (
          <ListRow
            key={m.messId}
            title={m.messName}
            subtitle={on ? "Current mess" : messes.length > 1 ? "Tap to switch" : "Owner"}
            accessibilityLabel={on ? `${m.messName}, current mess` : `Switch to ${m.messName}`}
            selected={on}
            onPress={() => setActiveId(m.messId)}
            chevron={false}
            trailing={
              <View style={{ alignItems: "flex-end", gap: 4 }}>
                <Pill text={st.label} tone={st.tone} />
                {on ? <Icon name="check" size={20} color={colors.brand600} /> : null}
              </View>
            }
          />
        );
      })}

      <SectionTitle>Settings</SectionTitle>
      <NavRow label="Account & mess details" hint="Your profile and the current mess" onPress={() => router.push("/more/account")} />
      <NavRow label="About this app" hint="Version and connection" onPress={() => router.push("/more/about")} />

      {logout.isError ? <Text style={s.muted}>Signed out on this phone. The server could not be reached to end the session there.</Text> : null}
      <View style={{ marginTop: space.sm }}>
        <Button label="Sign out" variant="danger" onPress={() => logout.mutate()} busy={logout.isPending} />
      </View>
    </ScrollView>
  );
}

function LanguageCard() {
  const language = useLanguage();
  const save = useSetLanguage();
  const text = useNavText();
  return (
    <Card title={text("language.title", "Language")}>
      <ChipRow>
        {LANGUAGES.map((code) => (
          <Chip key={code} label={LANGUAGE_NAMES[code]} on={language === code} onPress={() => save.mutate(code)} />
        ))}
      </ChipRow>
      <Text style={s.hint}>Menus are translated. Most screens are in English, as on the website.</Text>
      {save.isError ? <Text style={s.hint}>{text("language.saveFailed", "Could not save the language on the server.")}</Text> : null}
    </Card>
  );
}

export function AccountScreen() {
  const { active } = useActiveMess();
  const profile = useProfile();
  const mess = useMessDetails(active.messId);
  const refetch = () => void Promise.all([profile.refetch(), mess.refetch()]);
  const [sheet, setSheet] = useState<"name" | "password" | "city" | null>(null);
  const canCity = can(active.role, PERMISSIONS.MENUS_MANAGE);
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={profile.isRefetching || mess.isRefetching} onRefresh={refetch} colors={[colors.brand600]} />}>
      <Card title="Your profile">
        {profile.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
        {profile.isError ? <Failed title="Could not load your profile" error={profile.error} onRetry={() => void profile.refetch()} /> : null}
        {profile.data ? (
          <>
            <Row label="Name" value={profile.data.name} />
            <Row label="Email" value={dash(profile.data.email)} />
            <Row label="Phone" value={profile.data.phone ? formatPhone(profile.data.phone) : "Not set"} />
            <Row label="Role" value="Mess owner (Messwala)" />
            <Row label="Joined" value={formatDay(profile.data.createdAt)} />
            <Button label="Change name" variant="secondary" onPress={() => setSheet("name")} />
            <Button label="Change password" variant="secondary" onPress={() => setSheet("password")} />
          </>
        ) : null}
      </Card>

      <Card title="Mess details">
        {mess.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
        {mess.isError ? <Failed title="Could not load the mess" error={mess.error} onRetry={() => void mess.refetch()} /> : null}
        {mess.data ? (
          <>
            <Row label="Mess" value={mess.data.name} />
            <Row label="Status" value={MESS_STATUS[mess.data.status].label} />
            <Row label="Time zone" value={mess.data.timeZone} />
            <Row label="City" value={dash(mess.data.city)} />
            <Row label="Created" value={formatDay(mess.data.createdAt)} />
            {canCity ? <Button label="Change city" variant="secondary" onPress={() => setSheet("city")} /> : null}
            <Text style={s.hint}>The time zone is fixed.</Text>
          </>
        ) : null}
      </Card>
      <LanguageCard />
      {can(active.role, PERMISSIONS.BILLING_MANAGE) ? <UpiSettings key={active.messId} messId={active.messId} /> : null}
      {sheet === "name" && profile.data ? <EditNameSheet current={profile.data.name} onClose={() => setSheet(null)} /> : null}
      {sheet === "password" ? <ChangePasswordSheet onClose={() => setSheet(null)} /> : null}
      {sheet === "city" && mess.data ? <CitySheet mess={mess.data} onClose={() => setSheet(null)} /> : null}
    </ScrollView>
  );
}

export function AboutScreen() {
  let server = "Not configured";
  try {
    server = apiBase().replace(/\/api\/v1$/, "");
  } catch {
    /* shown as not configured */
  }
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      <Card title="Aaharvatika">
        <Row label="App" value="Aaharvatika for mess owners" />
        <Row label="Version" value={Constants.expoConfig?.version ?? "Unknown"} />
        <Row label="Connected to" value={server} />
        <Text style={s.hint}>Students pay you directly by UPI. Aaharvatika never holds their money.</Text>
      </Card>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  hero: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm },
  heading: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: colors.charcoal },
  muted: { fontSize: 13, color: colors.muted },
  hint: { fontSize: 12, color: colors.muted },
  value: { fontSize: 14, fontWeight: "600", color: colors.charcoal, flexShrink: 1, textAlign: "right" },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 12, minHeight: 28, alignItems: "center" },
});
