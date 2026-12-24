/**
 * Design tokens for the Aaharvatika Android app. Light theme only (app.config sets userInterfaceStyle "light").
 * Brand: terracotta on warm ivory with white cards. System font: no font dependency.
 */
export const colors = {
  brand600: "#c74732",
  brand700: "#a73a28",
  brand100: "#f6ddd6",
  brand50: "#fcf2ef",
  charcoal: "#2b2623",
  /** The ivory page background. */
  canvas: "#faf4e6",
  surface: "#ffffff",
  line: "#ece3d1",
  lineStrong: "#dccfb8",
  muted: "#6d655c",
  success600: "#27845b",
  warning700: "#a8731a",
  danger: "#b3261e",
  onBrand: "#ffffff",
} as const;

/** 4-point spacing scale. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;

export const radius = { control: 12, card: 18, sheet: 24, pill: 999 } as const;

/** Type scale (system font). Money uses tabular figures so columns line up. */
export const type = {
  display: { fontSize: 28, lineHeight: 34, fontWeight: "700" },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  heading: { fontSize: 17, lineHeight: 23, fontWeight: "700" },
  body: { fontSize: 15, lineHeight: 21, fontWeight: "400" },
  label: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  micro: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
} as const;

export const tabular = { fontVariant: ["tabular-nums"] } as const;

/** One soft elevation for cards and the tab bar (a hairline border carries the rest on Android). */
export const shadow = {
  shadowColor: "#5a3a1e",
  shadowOpacity: 0.07,
  shadowRadius: 8,
  shadowOffset: { width: 0, height: 2 },
  elevation: 1,
} as const;

/** Minimum touch target on Android. */
export const TOUCH = 48;
