import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * The plain-language explanation shown BEFORE Android asks for location. Google Play requires it for background
 * location: what is collected, when, who sees it, when it stops, and how to stop it. It is the same text for everyone,
 * kept here (not in the screen) so it can be tested and stays in one place.
 */
export const DISCLOSURE = {
  title: "Share your location during deliveries",
  why: "While a delivery trip is running, Aaharvatika uses your phone's location, including when the screen is off or the app is in the background, so your mess and the students waiting for their meal can see where you are. Without 'Allow all the time', sharing stops when you leave this screen.",
  when: "Location is collected only between 'Start trip' and 'End trip'. It is never collected when no trip is running. A notification stays on your phone while it is being shared.",
  who: "Only your mess (the owner) and the student whose delivery is next can see your position. A student sees it on their own tracking link, only for their delivery and only while it is on the way. It is never shown to other messes, other delivery partners or the public.",
  stops: "Sharing stops when you end the trip, when the mess completes or cancels it, when you sign out, or after the trip's time limit.",
  how: "You can stop at any time: press 'Stop sharing' on the trip screen, end the trip, sign out, or switch Location off in your phone's settings.",
} as const;

export const DISCLOSURE_SECTIONS: readonly { heading: string; body: string }[] = [
  { heading: "Why background location", body: DISCLOSURE.why },
  { heading: "When it is collected", body: DISCLOSURE.when },
  { heading: "Who can see it", body: DISCLOSURE.who },
  { heading: "When it stops", body: DISCLOSURE.stops },
  { heading: "How to stop it", body: DISCLOSURE.how },
];

const KEY = "aaharvatika.delivery.disclosure.v1";

/** Bump when the text above changes in substance: everyone is then shown it again. */
export const DISCLOSURE_VERSION = 1;

type Acks = Record<string, number>;
async function read(): Promise<Acks> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" ? (v as Acks) : {};
  } catch {
    return {};
  }
}

/** Has THIS account agreed to the current text on this phone? (Per account: a different partner on the phone sees it too.) */
export async function hasSeenDisclosure(userId: string): Promise<boolean> {
  return ((await read())[userId] ?? 0) >= DISCLOSURE_VERSION;
}

export async function acknowledgeDisclosure(userId: string): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify({ ...(await read()), [userId]: DISCLOSURE_VERSION }));
}

/**
 * Whether to show the explanation now: before Android's own permission prompt, and never to someone who has already
 * agreed. Someone who already granted background location (earlier install, or in settings) is not asked again.
 */
export function needsDisclosure(seen: boolean, permission: { foreground: boolean; background: boolean }): boolean {
  if (seen) return false;
  return !(permission.foreground && permission.background);
}
