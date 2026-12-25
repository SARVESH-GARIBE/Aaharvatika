import { Redirect, Tabs } from "expo-router";
import { redirectFor } from "../../src/auth/gate";
import { useAccess } from "../../src/auth/useAccess";
import { StudentMessProvider } from "../../src/student/StudentMess";
import { Splash } from "../../src/ui/components";
import { Icon, type IconName } from "../../src/ui/Icon";
import { colors } from "../../src/ui/theme";

const icon = (name: IconName) => ({ focused }: { focused: boolean }) => <Icon name={name} size={24} color={focused ? colors.brand600 : colors.muted} />;

/** The student's screens. Anyone else is sent where they belong. */
export default function StudentLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  const away = redirectFor(access, "student");
  if (away) return <Redirect href={away} />;
  return (
    <StudentMessProvider>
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
        <Tabs.Screen name="student-home" options={{ title: "Home", tabBarIcon: icon("today") }} />
        <Tabs.Screen name="student-menu" options={{ title: "Menu", tabBarIcon: icon("calendar") }} />
        <Tabs.Screen name="student-bill" options={{ title: "Bill", tabBarIcon: icon("billing") }} />
        <Tabs.Screen name="student-pass" options={{ title: "Meal pass", tabBarIcon: icon("check") }} />
        <Tabs.Screen name="student-delivery" options={{ title: "Delivery", tabBarIcon: icon("info") }} />
        <Tabs.Screen name="student-attendance" options={{ href: null, title: "Attendance" }} />
        <Tabs.Screen name="student-address" options={{ href: null, title: "Delivery address" }} />
      </Tabs>
    </StudentMessProvider>
  );
}
