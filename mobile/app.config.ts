import type { ConfigContext, ExpoConfig } from "expo/config";
import pkg from "./package.json";

type Env = Record<string, string | undefined>;

/** Names that look like secrets must never be EXPO_PUBLIC_*: those values are written into the app bundle. */
const SECRET_LIKE = /(SECRET|PASSWORD|PRIVATE|TOKEN|API_?KEY|ENCRYPTION)/i;

/** The Android application id. Permanent once the app is published: never derive it from the environment. */
export const ANDROID_PACKAGE = "com.aaharvatika.app";

/** The Expo organization that owns the project (a fresh project and a fresh Android signing identity live under it). */
export const EXPO_OWNER = "aaharvatika-app";

/** The EAS project `@aaharvatika-app/aaharvatika`. Written by `eas init`; EAS_PROJECT_ID may override it for a different project. */
export const EAS_PROJECT_ID = "c12268af-9717-4a94-b73c-01faa9c2f62b";

/** `expo export` and production builds set NODE_ENV=production; EAS Build always sets EAS_BUILD=true. */
export const isReleaseBuild = (env: Env): boolean => env.NODE_ENV === "production" || env.EAS_BUILD === "true";

/**
 * A release build is refused unless it has what a production app needs. Nothing is guessed: a missing value stops the
 * build instead of shipping a default (or a development address).
 */
export function releaseProblems(env: Env): string[] {
  const problems: string[] = [];
  const api = env.EXPO_PUBLIC_API_BASE_URL?.trim();
  if (!api) problems.push("EXPO_PUBLIC_API_BASE_URL is not set (the production API, e.g. https://<host>/api/v1).");
  else if (!/^https:\/\/[^\s/]+/i.test(api)) problems.push("EXPO_PUBLIC_API_BASE_URL must start with https://. The session cookie is Secure in production.");
  else if (/localhost|127\.0\.0\.1|^https:\/\/(10|192\.168)\./i.test(api)) problems.push("EXPO_PUBLIC_API_BASE_URL points at a local address.");
  for (const name of Object.keys(env)) {
    if (name.startsWith("EXPO_PUBLIC_") && SECRET_LIKE.test(name)) problems.push(`${name} looks like a secret. EXPO_PUBLIC_ values are bundled into the app and readable by anyone.`);
  }
  return problems;
}

export function buildConfig(env: Env): ExpoConfig {
  if (isReleaseBuild(env)) {
    const problems = releaseProblems(env);
    if (problems.length > 0) throw new Error(`Release build refused:\n - ${problems.join("\n - ")}`);
  }
  const projectId = env.EAS_PROJECT_ID?.trim() || EAS_PROJECT_ID;
  return {
    name: "Aaharvatika",
    slug: "aaharvatika",
    owner: EXPO_OWNER,
    scheme: "aaharvatika",
    // The user-visible version. The numeric versionCode is NOT set here: EAS owns it (cli.appVersionSource "remote" in
    // eas.json) and raises it on every build, so it can never be forgotten or reused.
    version: pkg.version,
    orientation: "portrait",
    userInterfaceStyle: "light",
     backgroundColor: "#FAF4E6",
    android: {
      package: ANDROID_PACKAGE,
      icon: "./assets/icon.png",
      adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#FAF4E6" },
      allowBackup: false,
      // Permissions that Expo or libraries add on their own and this app never needs. The overlay permission is for the
      // dev menu, and photos come from Android's system photo picker while exported files and the Kitchen QR PDF go to the
      // app's cache and out through the share sheet, so no storage access is used.
      blockedPermissions: [
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        // Also added by libraries or the template and unused: the app never vibrates the phone itself, reads Wi-Fi details
        // (it only asks whether the phone is online), or restarts a task after a reboot (a trip is resumed when the
        // partner opens the app; Android would not let a location service start from the boot receiver anyway).
        "android.permission.VIBRATE",
        "android.permission.ACCESS_WIFI_STATE",
        "android.permission.RECEIVE_BOOT_COMPLETED",
      ],
      // Delivery partners share their position while a trip runs. A location foreground service (with its visible
      // notification), started while the app is on screen, is what lets Android keep sending it with the screen off.
      // ACCESS_BACKGROUND_LOCATION is deliberately NOT declared: see docs/ANDROID_PERMISSIONS_AUDIT.md.
      permissions: [
        "ACCESS_COARSE_LOCATION",
        "ACCESS_FINE_LOCATION",
        "FOREGROUND_SERVICE",
        "FOREGROUND_SERVICE_LOCATION",
        "POST_NOTIFICATIONS",
      ],
    },
    plugins: [
      "expo-status-bar",
      "expo-web-browser",
      "expo-router",
      [
        "expo-location",
        {
          locationAlwaysAndWhenInUsePermission: "Aaharvatika shares your position with the mess and the students waiting for a delivery, only while a trip is running.",
          locationWhenInUsePermission: "Aaharvatika shows your position on the delivery map and shares it while a trip is running.",
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      // Street maps (MapLibre Native, open source). The default Android location engine needs no Google services.
      "@maplibre/maplibre-react-native",
      "expo-updates",
      // The camera photographs receipts and student register pages (never to scan QR codes). A photo is sent to be read and is never kept on the phone.
      ["expo-camera", { cameraPermission: "Aaharvatika uses the camera to photograph receipts and student register pages.", recordAudioAndroid: false }],
      // Choosing a receipt or register photo from the gallery. Android's own photo picker gives the app only the photo chosen.
      // The camera permission is NOT switched off here: this plugin would otherwise strip CAMERA from the manifest and
      // stop expo-camera (receipts and register pages) from ever being allowed. The microphone is never used.
      ["expo-image-picker", { photosPermission: "Aaharvatika reads only the receipt or register photo you choose.", cameraPermission: "Aaharvatika uses the camera to photograph receipts and student register pages.", microphonePermission: false }],
      // Sending an exported file (CSV, Excel, PDF) through Android's share sheet.
      "expo-sharing",
      ["expo-splash-screen", { image: "./assets/splash.png", imageWidth: 250, resizeMode: "contain", backgroundColor: "#FAF4E6" }],
    ],
    // Over-the-air updates (EAS Update). The runtime version is a fingerprint of everything native (SDK, native modules,
    // plugins, permissions, package id): an update is only offered to installed apps whose native layer is identical, so
    // an update that needs a new native module can never reach an APK that lacks it. The channel is fixed per build in
    // eas.json. The bundle is checked for on every launch; a fresh one downloads in the background and starts on the next
    // launch (fallbackToCacheTimeout 0 never makes the user wait on the network, and a failed download keeps the app
    // that is running). Updates replace JavaScript, TypeScript, UI and bundled assets only.
    runtimeVersion: { policy: "fingerprint" },
    updates: {
      url: `https://u.expo.dev/${projectId}`,
      enabled: true,
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 0,
    },
    // Written by `eas init` (see README); supplied from the environment so the id is never invented or guessed here.
    ...(projectId ? { extra: { eas: { projectId } } } : {}),
  };
}

export default (_ctx: ConfigContext): ExpoConfig => buildConfig(process.env);
