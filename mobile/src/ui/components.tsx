import { useState, type ReactNode } from "react";
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import type { MembershipSummary } from "@aaharvatika/shared";
import type { Tone } from "../today/view";
import { Icon, type IconName } from "./Icon";
import { Illustration, type IllustrationName } from "./Illustration";
import { useKeyboardOverlap } from "./keyboard";
import { colors, radius, shadow, space, tabular, TOUCH, type as t } from "./theme";

// ───────────────────────────── layout & text ─────────────────────────────

export function Screen({ children }: { children: ReactNode }) {
  return <View style={s.screen}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={s.title} accessibilityRole="header">{children}</Text>;
}

export function Body({ children, tone }: { children: ReactNode; tone?: "muted" | "error" }) {
  return <Text style={[s.body, tone === "muted" && { color: colors.muted }, tone === "error" && { color: colors.danger }]}>{children}</Text>;
}

/** A small uppercase label that names a group of rows. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={s.section} accessibilityRole="header">{children}</Text>;
}

/** The Aaharvatika mark and wordmark (lowercase v), used on the sign-in and boot screens. */
export function BrandMark({ size = 72, caption }: { size?: number; caption?: string }) {
  return (
    <View style={{ alignItems: "center", gap: space.sm }} accessibilityLabel="Aaharvatika">
      <Image source={require("../../assets/icon.png")} style={{ width: size, height: size, borderRadius: size * 0.24 }} accessibilityIgnoresInvertColors />
      <Text style={s.wordmark}>Aaharvatika</Text>
      {caption ? <Text style={[t.caption, { color: colors.muted, textAlign: "center" }]}>{caption}</Text> : null}
    </View>
  );
}

// ───────────────────────────── buttons, chips, pills ─────────────────────────────

export type ButtonVariant = "primary" | "secondary" | "danger";

export function Button({ label, onPress, busy, disabled, variant = "primary" }: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; variant?: ButtonVariant }) {
  const solid = variant === "primary";
  const fg = solid ? colors.onBrand : variant === "danger" ? colors.danger : colors.brand600;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!(busy || disabled), busy: !!busy }}
      disabled={busy || disabled}
      onPress={onPress}
      android_ripple={{ color: solid ? "#ffffff33" : "#c7473222" }}
      style={({ pressed }) => [s.button, solid && s.buttonPrimary, variant === "secondary" && s.buttonSecondary, variant === "danger" && s.buttonDanger, pressed && { opacity: 0.85 }, (busy || disabled) && { opacity: 0.55 }]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.buttonText, { color: fg }]}>{label}</Text>}
    </Pressable>
  );
}

export const TONE: Record<Tone, { bg: string; fg: string }> = {
  neutral: { bg: "#f1ebdf", fg: colors.muted },
  success: { bg: "#e4f3ec", fg: colors.success600 },
  warning: { bg: "#fbf0dc", fg: colors.warning700 },
  danger: { bg: "#fbe6e3", fg: colors.danger },
  info: { bg: "#e6eefb", fg: "#2f5aa8" },
};

export function Pill({ text, tone }: { text: string; tone: Tone }) {
  return (
    <View style={[s.pill, { backgroundColor: TONE[tone].bg }]}>
      <Text style={[s.pillText, { color: TONE[tone].fg }]}>{text}</Text>
    </View>
  );
}

/** A selectable filter chip. 40dp tall plus a hit slop, so the touch target reaches 48dp. */
export function Chip({ label, on, onPress, accessibilityLabel }: { label: string; on: boolean; onPress: () => void; accessibilityLabel?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ selected: on }} onPress={onPress} hitSlop={4} style={[s.chip, on && s.chipOn]}>
      <Text style={[s.chipText, on && { color: colors.onBrand }]}>{label}</Text>
    </Pressable>
  );
}

/** Mess chooser for owners who run more than one mess; renders nothing for one. */
export function MessChips({ messes, activeId, onPick, label }: { messes: MembershipSummary[]; activeId: string; onPick: (messId: string) => void; label?: string }) {
  if (messes.length < 2) return null;
  return (
    <View style={s.chips} {...(label ? { accessibilityLabel: label } : {})}>
      {messes.map((m) => (
        <Chip key={m.messId} label={m.messName} on={m.messId === activeId} accessibilityLabel={`Switch to ${m.messName}`} onPress={() => onPick(m.messId)} />
      ))}
    </View>
  );
}

// ───────────────────────────── cards & rows ─────────────────────────────

export function Card({ title, children, label }: { title?: string; children: ReactNode; label?: string }) {
  return (
    <View style={s.card} {...(label || title ? { accessibilityLabel: label ?? title } : {})}>
      {title ? <Text style={s.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** A headline figure with its label: money, counts. Numbers only: the app shows no charts. */
export function StatTile({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={s.stat} accessibilityLabel={`${label} ${value}`}>
      <Text style={[s.statValue, tabular, tone ? { color: tone } : null]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </View>
  );
}

/** A circle with the first letter of a name. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <View style={{ width: size, height: size, borderRadius: size, backgroundColor: colors.brand50, borderWidth: 1, borderColor: colors.brand100, alignItems: "center", justifyContent: "center" }} accessibilityElementsHidden importantForAccessibility="no">
      <Text style={{ fontSize: size * 0.4, fontWeight: "700", color: colors.brand600 }}>{initial}</Text>
    </View>
  );
}

/** A tappable list row: optional leading element, title and subtitle, trailing element, chevron. At least 56dp tall. */
export function ListRow({ title, subtitle, leading, trailing, onPress, accessibilityLabel, selected, chevron = true }: { title: string; subtitle?: string | null; leading?: ReactNode; trailing?: ReactNode; onPress?: () => void; accessibilityLabel?: string; selected?: boolean; chevron?: boolean }) {
  const body = (
    <>
      {leading}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.rowTitle} numberOfLines={2}>{title}</Text>
        {subtitle ? <Text style={s.rowSub} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {trailing}
      {onPress && chevron ? <Icon name="chevron" size={18} color={colors.lineStrong} /> : null}
    </>
  );
  if (!onPress) return <View style={s.listRow}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} accessibilityState={selected === undefined ? {} : { selected }} onPress={onPress} android_ripple={{ color: "#c7473214" }} style={({ pressed }) => [s.listRow, selected && s.listRowOn, pressed && { opacity: 0.9 }]}>
      {body}
    </Pressable>
  );
}

/** A search box with a leading icon. The placeholder and label stay what each screen passes in. */
export function SearchField({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={s.search}>
      <Icon name="search" size={20} color={colors.muted} />
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} {...input} style={s.searchInput} />
    </View>
  );
}

// ───────────────────────────── states ─────────────────────────────

/** Nothing to show yet. Plain words, one next step if there is one. */
export function EmptyState({ title, text, art }: { title?: string; text: string; art?: IllustrationName }) {
  return (
    <View style={s.empty} accessibilityLiveRegion="polite">
      {art ? <Illustration name={art} width={150} /> : null}
      {title ? <Text style={s.cardTitle}>{title}</Text> : null}
      <Text style={[s.body, { color: colors.muted, textAlign: "center" }]}>{text}</Text>
    </View>
  );
}

/** A failed load, with the server's reference for support and a retry. */
export function ErrorState({ title, message, requestId, onRetry }: { title: string; message: string; requestId?: string | null; onRetry: () => void }) {
  return (
    <Card title={title}>
      <Body tone="error">{message}</Body>
      {requestId ? <Text style={s.rowSub}>Reference: {requestId}</Text> : null}
      <Button label="Try again" onPress={onRetry} />
    </Card>
  );
}

/** Shown above data that is still on screen from an earlier successful request because the latest refresh failed. */
export function StaleBanner({ onRetry, busy }: { onRetry: () => void; busy?: boolean }) {
  return (
    <View style={c.stale} accessibilityLiveRegion="polite" accessibilityLabel="Showing earlier data">
      <Text style={c.staleText}>Could not refresh. Showing the last data that loaded.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Retry refresh" disabled={busy} onPress={onRetry} hitSlop={12} style={{ opacity: busy ? 0.5 : 1, minHeight: 32, justifyContent: "center" }}>
        <Text style={c.staleRetry}>{busy ? "Retrying…" : "Retry"}</Text>
      </Pressable>
    </View>
  );
}

export function Splash() {
  return (
    <View style={[s.screen, { justifyContent: "center", alignItems: "center" }]}>
      <ActivityIndicator size="large" color={colors.brand600} />
    </View>
  );
}

// ───────────────────────────── form field & sheet ─────────────────────────────

export function Field({ label, hint, error, reveal, ...input }: { label: string; hint?: string; error?: string | null; /** A password field gets a Show/Hide toggle. */ reveal?: boolean } & TextInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={c.fieldLabel}>{label}</Text>
      <View>
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={colors.muted}
          {...input}
          {...(reveal ? { secureTextEntry: !shown } : {})}
          style={[c.input, reveal && { paddingRight: 72 }, error ? { borderColor: colors.danger } : null]}
        />
        {reveal ? (
          <Pressable accessibilityRole="button" accessibilityLabel={shown ? "Hide password" : "Show password"} onPress={() => setShown((v) => !v)} hitSlop={8} style={c.reveal}>
            <Text style={c.revealText}>{shown ? "Hide" : "Show"}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={{ fontSize: 12, color: colors.danger }}>{error}</Text> : hint ? <Text style={{ fontSize: 12, color: colors.muted }}>{hint}</Text> : null}
    </View>
  );
}

/**
 * A bottom sheet. The hardware back button runs `onClose` (callers pass a no-op while saving, so a save cannot be
 * abandoned half way). When the keyboard opens the sheet lifts above it and shrinks to the space left; its content
 * scrolls, and dragging it dismisses the keyboard. Typed values are kept (the sheet stays mounted).
 */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { overlap, windowHeight } = useKeyboardOverlap();
  return (
    <Modal testID="sheet-modal" transparent statusBarTranslucent navigationBarTranslucent animationType="slide" onRequestClose={onClose}>
      <View style={[c.backdrop, { paddingBottom: overlap }]}>
        <View style={[c.sheet, { maxHeight: Math.max(160, windowHeight * 0.9 - overlap) }]} accessibilityViewIsModal accessibilityLabel={title}>
          <View style={c.handle} />
          <Text style={s.cardTitle}>{title}</Text>
          <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ gap: space.md, paddingBottom: space.xl }}>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export type { IconName, IllustrationName };
export { Illustration };

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas, padding: space.xl, gap: space.md },
  title: { ...t.title, color: colors.charcoal },
  body: { ...t.body, color: colors.charcoal },
  section: { ...t.micro, color: colors.muted, textTransform: "uppercase", letterSpacing: 0.6, marginTop: space.sm },
  wordmark: { fontSize: 26, fontWeight: "700", color: colors.brand600, letterSpacing: 0.2 },
  button: { minHeight: TOUCH, borderRadius: radius.control, paddingHorizontal: space.lg, paddingVertical: 12, alignItems: "center", justifyContent: "center", borderWidth: 1, overflow: "hidden" },
  buttonPrimary: { backgroundColor: colors.brand600, borderColor: colors.brand600 },
  buttonSecondary: { backgroundColor: colors.surface, borderColor: colors.lineStrong },
  buttonDanger: { backgroundColor: colors.surface, borderColor: colors.danger },
  buttonText: { fontWeight: "700", fontSize: 16 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: 12, fontWeight: "700" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { minHeight: 40, justifyContent: "center", borderRadius: radius.pill, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, paddingHorizontal: 14 },
  chipOn: { backgroundColor: colors.brand600, borderColor: colors.brand600 },
  chipText: { ...t.label, color: colors.charcoal },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: space.lg, gap: space.md, ...shadow },
  cardTitle: { ...t.heading, color: colors.charcoal },
  stat: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: space.md, gap: 2, ...shadow },
  statValue: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: colors.charcoal },
  statLabel: { ...t.caption, color: colors.muted },
  listRow: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space.md, backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, paddingHorizontal: space.lg, paddingVertical: space.md, ...shadow },
  listRowOn: { borderColor: colors.brand600, backgroundColor: colors.brand50 },
  rowTitle: { ...t.heading, fontSize: 16, color: colors.charcoal },
  rowSub: { ...t.caption, color: colors.muted },
  search: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong, borderRadius: radius.control, paddingHorizontal: space.md },
  searchInput: { flex: 1, minHeight: TOUCH, fontSize: 16, color: colors.charcoal, paddingVertical: 0 },
  empty: { alignItems: "center", gap: space.sm, paddingVertical: space.xxl, paddingHorizontal: space.lg },
});

const c = StyleSheet.create({
  stale: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, backgroundColor: "#fbf0dc", borderRadius: radius.control, paddingHorizontal: space.md, paddingVertical: space.sm },
  staleText: { flex: 1, fontSize: 13, color: colors.warning700 },
  staleRetry: { fontSize: 14, fontWeight: "700", color: colors.brand600 },
  fieldLabel: { ...t.label, color: colors.charcoal },
  input: { minHeight: TOUCH, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong, borderRadius: radius.control, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16, color: colors.charcoal },
  reveal: { position: "absolute", right: 0, top: 0, bottom: 0, minWidth: 64, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  revealText: { fontSize: 14, fontWeight: "700", color: colors.brand600 },
  backdrop: { flex: 1, backgroundColor: "rgba(43,38,35,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.canvas, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, paddingHorizontal: space.xl, paddingTop: space.sm, gap: space.md, maxHeight: "90%" },
  handle: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.lineStrong, marginBottom: space.xs },
});
