import { Redirect, Tabs } from "expo-router";
import { useNavText } from "../../src/i18n";
import { useAccess } from "../../src/auth/useAccess";
import { messwalaMemberships, redirectFor } from "../../src/auth/gate";
import { ActiveMessProvider } from "../../src/mess/ActiveMess";
import { DrawerProvider, MenuButton } from "../../src/nav/drawer";
import { Splash } from "../../src/ui/components";
import { Icon, type IconName } from "../../src/ui/Icon";
import { colors } from "../../src/ui/theme";

const icon = (name: IconName) => ({ focused }: { focused: boolean }) => <Icon name={name} size={24} color={focused ? colors.brand600 : colors.muted} />;

export default function MesswalaLayout() {
  const { loading, access, me } = useAccess();
  const text = useNavText();
  if (loading) return <Splash />;
  const away = redirectFor(access, "ok");
  if (away) return <Redirect href={away} />;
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
          <Tabs.Screen name="today" options={{ title: text("nav.today", "Today"), tabBarIcon: icon("today"), headerLeft: () => <MenuButton /> }} />
          <Tabs.Screen name="students" options={{ title: text("nav.students", "Students"), headerShown: false, tabBarIcon: icon("students") }} />
          <Tabs.Screen name="billing" options={{ title: text("nav.billing", "Billing"), headerShown: false, tabBarIcon: icon("billing") }} />
          <Tabs.Screen name="shortages" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="collections" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="menu" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="deliveries" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="notifications" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="meal-requests" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="closures" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="notify" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="fees" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="expenses" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="inbox" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="whatsapp" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="staff" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="reports" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="analytics" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="activity" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="assistant" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="attendance" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="guests" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="inventory" options={{ href: null, headerShown: false }} />
          <Tabs.Screen name="more" options={{ title: text("nav.more", "More"), headerShown: false, tabBarIcon: icon("more") }} />
        </Tabs>
      </DrawerProvider>
    </ActiveMessProvider>
  );
}
