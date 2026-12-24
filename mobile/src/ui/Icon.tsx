import { Image } from "react-native";
import { colors } from "./theme";

export type IconName = "today" | "students" | "billing" | "more" | "chevron" | "search" | "check" | "menu" | "close" | "calendar" | "user" | "info" | "logout";

/** One family of rounded 2px-stroke icons (white on transparent), tinted at runtime. Sources: assets/icons/src/*.svg. */
const SOURCES: Record<IconName, number> = {
  today: require("../../assets/icons/today.png"),
  students: require("../../assets/icons/students.png"),
  billing: require("../../assets/icons/billing.png"),
  more: require("../../assets/icons/more.png"),
  chevron: require("../../assets/icons/chevron.png"),
  search: require("../../assets/icons/search.png"),
  check: require("../../assets/icons/check.png"),
  menu: require("../../assets/icons/menu.png"),
  close: require("../../assets/icons/close.png"),
  calendar: require("../../assets/icons/calendar.png"),
  user: require("../../assets/icons/user.png"),
  info: require("../../assets/icons/info.png"),
  logout: require("../../assets/icons/logout.png"),
};

/** Decorative: the control that holds an icon carries the accessible name. */
export function Icon({ name, size = 22, color = colors.muted }: { name: IconName; size?: number; color?: string }) {
  return (
    <Image
      testID={`icon-${name}`}
      source={SOURCES[name]}
      accessibilityElementsHidden
      importantForAccessibility="no"
      fadeDuration={0}
      resizeMode="contain"
      style={{ width: size, height: size, tintColor: color }}
    />
  );
}
