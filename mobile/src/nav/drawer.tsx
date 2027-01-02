import { useNavText } from "../i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useRouter, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLogout, useMe } from "../auth/auth.hooks";
import { useActiveMess } from "../mess/ActiveMess";
import { Illustration, MessChips, Pill } from "../ui/components";
import { Icon } from "../ui/Icon";
import { colors, radius, shadow, space, TOUCH } from "../ui/theme";
import { activeKey, visibleSections } from "./items";

interface DrawerState {
  open: () => void;
  close: () => void;
}
const Ctx = createContext<DrawerState | null>(null);

/** Holds whether the slide-out menu is open. The hamburger button opens it; every way out closes it. */
export function DrawerProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);
  const value = useMemo(() => ({ open, close }), [open, close]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <MessDrawer visible={visible} onClose={close} />
    </Ctx.Provider>
  );
}

/** The header's hamburger. Renders nothing outside the Messwala screens, so no stray button can appear elsewhere. */
export function MenuButton() {
  const drawer = useContext(Ctx);
  if (!drawer) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Open menu" onPress={drawer.open} hitSlop={4} android_ripple={{ color: "#c7473222", radius: 24, borderless: true }} style={s.menuButton}>
      <Icon name="menu" size={24} color={colors.charcoal} />
    </Pressable>
  );
}

const OPEN_MS = 240;
const CLOSE_MS = 190;

function MessDrawer({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(320, Math.round(width * 0.86));
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(false);

  // Slides in when opened; slides out, then unmounts, so a closed drawer costs nothing.
  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.timing(progress, { toValue: 1, duration: OPEN_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    } else if (mounted) {
      Animated.timing(progress, { toValue: 0, duration: CLOSE_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [visible, mounted, progress]);

  // Dragging the panel to the left closes it.
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => g.dx < -14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderRelease: (_e, g) => {
          if (g.dx < -56 || g.vx < -0.5) onClose();
        },
      }),
    [onClose],
  );

  if (!mounted) return null;
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent animationType="none" onRequestClose={onClose} testID="drawer-modal">
      <View style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(43,38,35,0.5)", opacity: progress }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close menu" />
        </Animated.View>
        <Animated.View
          {...pan.panHandlers}
          accessibilityViewIsModal
          accessibilityLabel="Menu"
          style={[s.panel, { width: panelWidth, transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] }) }] }]}
        >
          <DrawerContent onClose={onClose} />
        </Animated.View>
      </View>
    </Modal>
  );
}

function DrawerContent({ onClose }: { onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const path = usePathname();
  const me = useMe().data;
  const logout = useLogout();
  const { active, messes, setActiveId } = useActiveMess();
  const current = activeKey(path);
  const text = useNavText();
  const sections = visibleSections(active.role);

  const go = (item: { href: Parameters<typeof router.navigate>[0] }) => {
    onClose();
    router.navigate(item.href);
  };

  return (
    <View style={[s.content, { paddingTop: insets.top + space.md, paddingBottom: Math.max(insets.bottom, space.md) }]}>
      <View style={s.header}>
        <Illustration name="thali" width={64} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.brand}>Aaharvatika</Text>
          <Text style={s.mess} numberOfLines={1}>{active.messName}</Text>
          {me?.user.name ? <Text style={s.who} numberOfLines={1}>{me.user.name}</Text> : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={onClose} hitSlop={4} style={s.close}>
          <Icon name="close" size={22} color={colors.muted} />
        </Pressable>
      </View>

      {messes.length > 1 ? (
        <View style={{ paddingHorizontal: space.lg, paddingBottom: space.md }}>
          <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} label="Choose mess" />
        </View>
      ) : null}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: space.md }}>
        {sections.map((section) => (
          <View key={section.title} style={{ gap: 2, marginBottom: space.sm }}>
            <Text style={s.section} accessibilityRole="header">{text(section.i18n, section.title)}</Text>
            {section.items.map((item) => {
              const on = item.key === current;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  accessibilityLabel={text(item.i18n, item.label)}
                  accessibilityHint={item.hint}
                  accessibilityState={{ selected: on }}
                  onPress={() => go(item)}
                  android_ripple={{ color: "#c7473218" }}
                  style={[s.item, on && s.itemOn]}
                >
                  <View style={[s.iconWell, on && { backgroundColor: colors.brand100 }]}>
                    <Icon name={item.icon} size={22} color={on ? colors.brand600 : colors.muted} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.itemLabel, on && { color: colors.brand700 }]}>{text(item.i18n, item.label)}</Text>
                    <Text style={s.itemHint} numberOfLines={1}>{item.hint}</Text>
                  </View>
                  {on ? <View style={s.activeBar} /> : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <View style={s.footer}>
        <Pill text="Mess owner" tone="neutral" />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign out"
          disabled={logout.isPending}
          onPress={() => {
            onClose();
            logout.mutate();
          }}
          android_ripple={{ color: "#b3261e18" }}
          style={[s.item, { marginTop: space.sm }]}
        >
          <View style={s.iconWell}>
            <Icon name="logout" size={22} color={colors.danger} />
          </View>
          <Text style={[s.itemLabel, { color: colors.danger, flex: 1 }]}>Sign out</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  menuButton: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center", marginLeft: 2 },
  panel: { position: "absolute", top: 0, bottom: 0, left: 0, backgroundColor: colors.canvas, borderTopRightRadius: radius.sheet, borderBottomRightRadius: radius.sheet, overflow: "hidden", ...shadow, elevation: 16 },
  content: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.lg },
  brand: { fontSize: 20, fontWeight: "700", color: colors.brand600 },
  mess: { fontSize: 15, fontWeight: "600", color: colors.charcoal },
  who: { fontSize: 12, color: colors.muted },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  section: { fontSize: 12, fontWeight: "700", color: colors.muted, textTransform: "uppercase", letterSpacing: 0.6, paddingHorizontal: space.lg + 4, paddingTop: space.md, paddingBottom: space.xs },
  item: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space.md, marginHorizontal: space.sm, paddingHorizontal: space.sm, paddingVertical: space.sm, borderRadius: radius.control, overflow: "hidden" },
  itemOn: { backgroundColor: colors.brand50 },
  iconWell: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  itemLabel: { fontSize: 16, fontWeight: "600", color: colors.charcoal },
  itemHint: { fontSize: 12, color: colors.muted },
  activeBar: { width: 4, alignSelf: "stretch", borderRadius: 2, backgroundColor: colors.brand600 },
  footer: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.md, paddingHorizontal: space.lg - space.sm, gap: 2 },
});
