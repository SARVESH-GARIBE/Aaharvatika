import { Redirect, Tabs } from "expo-router";
import { redirectFor } from "../../src/auth/gate";
import { useAccess } from "../../src/auth/useAccess";
import { Splash } from "../../src/ui/components";
import { Icon, type IconName } from "../../src/ui/Icon";
import { colors } from "../../src/ui/theme";

const icon = (name: IconName) => ({ focused }: { focused: boolean }) => <Icon name={name} size={24} color={focused ? colors.brand600 : colors.muted} />;

/** The kitchen staff's screens. Anyone else is sent where they belong. */
export default function KitchenLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  const away = redirectFor(access, "kitchen");
  if (away) return <Redirect href={away} />;
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.brand600,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line, height: 64, paddingTop: 6, paddingBottom: 8 },
        tabBarItemStyle: { minHeight: 48 },
        headerStyle: { backgroundColor: colors.surface },
        headerShadowVisible: false,
        headerTitleStyle: { color: colors.charcoal, fontWeight: "700", fontSize: 18 },
        sceneStyle: { backgroundColor: colors.canvas },
      }}
    >
      <Tabs.Screen name="kitchen-today" options={{ title: "Today", tabBarIcon: icon("today") }} />
      <Tabs.Screen name="kitchen-collect" options={{ title: "Meals", tabBarIcon: icon("check") }} />
      <Tabs.Screen name="kitchen-station-qr" options={{ title: "Kitchen QR", tabBarIcon: icon("info") }} />
      <Tabs.Screen name="kitchen-alerts" options={{ title: "Alerts", tabBarIcon: icon("info") }} />
      <Tabs.Screen name="kitchen-shortage" options={{ title: "Shortage", tabBarIcon: icon("info") }} />
      <Tabs.Screen name="kitchen-menu" options={{ title: "Menu", tabBarIcon: icon("calendar") }} />
      <Tabs.Screen name="kitchen-me" options={{ title: "Me", tabBarIcon: icon("user") }} />
    </Tabs>
  );
}
