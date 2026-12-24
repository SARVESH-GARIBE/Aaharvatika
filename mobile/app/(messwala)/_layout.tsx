import { Redirect, Tabs } from "expo-router";
import { useAccess } from "../../src/auth/useAccess";
import { messwalaMemberships } from "../../src/auth/gate";
import { ActiveMessProvider } from "../../src/mess/ActiveMess";
import { DrawerProvider, MenuButton } from "../../src/nav/drawer";
import { Splash } from "../../src/ui/components";
import { Icon, type IconName } from "../../src/ui/Icon";
import { colors } from "../../src/ui/theme";

const icon = (name: IconName) => ({ focused }: { focused: boolean }) => <Icon name={name} size={24} color={focused ? colors.brand600 : colors.muted} />;

export default function MesswalaLayout() {
  const { loading, access, me } = useAccess();
  if (loading) return <Splash />;
  if (access === "signed-out") return <Redirect href="/login" />;
  if (access === "unsupported") return <Redirect href="/unsupported" />;
  if (access === "partner") return <Redirect href="/trips" />;
  if (!me) return null;
  return (
    <ActiveMessProvider messes={messwalaMemberships(me)}>
      <DrawerProvider>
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
          <Tabs.Screen name="today" options={{ title: "Today", tabBarIcon: icon("today"), headerLeft: () => <MenuButton /> }} />
          <Tabs.Screen name="students" options={{ title: "Students", headerShown: false, tabBarIcon: icon("students") }} />
          <Tabs.Screen name="billing" options={{ title: "Billing", headerShown: false, tabBarIcon: icon("billing") }} />
          <Tabs.Screen name="more" options={{ title: "More", headerShown: false, tabBarIcon: icon("more") }} />
        </Tabs>
      </DrawerProvider>
    </ActiveMessProvider>
  );
}
