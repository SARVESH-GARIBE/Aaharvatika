import { Platform } from "react-native";

/**
 * Practical steps to stop a phone's battery manager from ending location sharing while the screen is off. Many makers add
 * their own "app killer" on top of Android's. The wording is a guide: menu names differ between versions and models.
 * Nothing here changes any setting: the partner does it in the phone's own settings.
 */
export interface BatteryGuidance {
  maker: string;
  steps: readonly string[];
}

const GENERAL: readonly string[] = [
  "Open the phone's Settings, then Apps, then Aaharvatika, then Battery.",
  "Choose 'Unrestricted' (or 'Don't optimise'). Do not choose 'Optimised' or 'Restricted'.",
  "Keep Location on, and set Aaharvatika's Location to 'Allow all the time'.",
  "Turn off Battery saver / Power saving during deliveries.",
  "Do not swipe Aaharvatika away from the recent apps list with a 'clean' or 'boost' tool.",
];

const BY_MAKER: Record<string, readonly string[]> = {
  xiaomi: [
    "Settings > Apps > Manage apps > Aaharvatika > Autostart: turn ON.",
    "Same page > Battery saver: choose 'No restrictions'.",
    "Recent apps: long-press the Aaharvatika card and tap the lock icon so it is not cleaned.",
    "Security app > Battery > App battery saver > Aaharvatika > 'No restrictions'.",
  ],
  oppo: [
    "Settings > Battery > More battery settings (or App battery management) > Aaharvatika > 'Allow background activity' and 'Allow auto-launch'.",
    "Settings > Apps > Auto-launch (or Startup manager): turn ON for Aaharvatika.",
    "Recent apps: pull the Aaharvatika card down to lock it.",
  ],
  vivo: [
    "Settings > Battery > Background power consumption > Aaharvatika > 'Allow high background power consumption'.",
    "Settings > Apps > Autostart: turn ON for Aaharvatika.",
  ],
  realme: [
    "Settings > Battery > App battery management > Aaharvatika > 'Allow background activity' and 'Allow auto-launch'.",
    "Recent apps: lock the Aaharvatika card.",
  ],
  oneplus: [
    "Settings > Battery > Battery optimisation > Aaharvatika > 'Don't optimise'.",
    "Settings > Apps > Aaharvatika > Battery > 'Allow background activity'.",
    "Recent apps: lock the Aaharvatika card.",
  ],
  samsung: [
    "Settings > Battery > Background usage limits: remove Aaharvatika from 'Sleeping apps' and 'Deep sleeping apps'.",
    "Settings > Apps > Aaharvatika > Battery > 'Unrestricted'.",
  ],
  huawei: ["Settings > Battery > App launch > Aaharvatika > 'Manage manually': allow Auto-launch, Secondary launch and Run in background."],
  honor: ["Settings > Battery > App launch > Aaharvatika > 'Manage manually': allow Auto-launch, Secondary launch and Run in background."],
  motorola: ["Settings > Apps > Aaharvatika > Battery > 'Unrestricted'."],
  google: ["Settings > Apps > Aaharvatika > Battery > 'Unrestricted'."],
};

const ALIASES: Record<string, string> = { redmi: "xiaomi", poco: "xiaomi", mi: "xiaomi", oneplus: "oneplus", realme: "realme", iqoo: "vivo" };

/** The maker as the phone reports it ("Xiaomi", "OPPO"...), or null when it cannot be read (iOS, tests). */
export function phoneMaker(): string | null {
  if (Platform.OS !== "android") return null;
  const c = (Platform as unknown as { constants?: { Manufacturer?: unknown } }).constants;
  return typeof c?.Manufacturer === "string" && c.Manufacturer.trim() ? c.Manufacturer.trim() : null;
}

/** Steps for this phone's maker, followed by the ones that apply to every Android phone. */
export function batteryGuidance(maker: string | null): BatteryGuidance {
  const key = (maker ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const known = BY_MAKER[ALIASES[key] ?? key];
  return known ? { maker: maker ?? "your phone", steps: [...known, ...GENERAL] } : { maker: maker ?? "your phone", steps: GENERAL };
}
