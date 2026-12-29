	import { ANDROID_PACKAGE, buildConfig, EAS_PROJECT_ID, EXPO_OWNER, isReleaseBuild, releaseProblems } from "../../app.config";
import { resolveApiBase } from "../config";
import easJson from "../../eas.json";

const good = { NODE_ENV: "production", EXPO_PUBLIC_API_BASE_URL: "https://api.aaharvatika.example/api/v1" };

describe("release configuration guard", () => {
  it("accepts a complete https release setup", () => expect(releaseProblems(good)).toEqual([]));
  it.each([
    ["no API URL", { ...good, EXPO_PUBLIC_API_BASE_URL: undefined }, /EXPO_PUBLIC_API_BASE_URL is not set/],
    ["http API URL", { ...good, EXPO_PUBLIC_API_BASE_URL: "http://api.example.com/api/v1" }, /must start with https/],
    ["local address", { ...good, EXPO_PUBLIC_API_BASE_URL: "https://localhost:4000/api/v1" }, /local address/],
    ["LAN address", { ...good, EXPO_PUBLIC_API_BASE_URL: "https://192.168.1.19/api/v1" }, /local address/],
    ["a secret-looking public variable", { ...good, EXPO_PUBLIC_SESSION_SECRET: "x" }, /looks like a secret/],
  ])("refuses a release build with %s", (_n, env, message) => {
    expect(releaseProblems(env).join("\n")).toMatch(message);
    expect(() => buildConfig(env)).toThrow(/Release build refused/);
  });

  it("treats an EAS build as a release even if NODE_ENV is not set", () => {
    expect(isReleaseBuild({ EAS_BUILD: "true" })).toBe(true);
    expect(() => buildConfig({ EAS_BUILD: "true" })).toThrow(/Release build refused/);
    expect(isReleaseBuild({ NODE_ENV: "development" })).toBe(false);
  });

  it("does not block development, where nothing is configured", () => {
    expect(() => buildConfig({ NODE_ENV: "development" })).not.toThrow();
    expect(() => buildConfig({})).not.toThrow();
  });

  it("the app itself refuses http and has no development fallback in a release build", () => {
    expect(() => resolveApiBase("http://x.example/api/v1", "http://192.168.1.5:4000/api/v1", false)).toThrow(/https/);
    expect(() => resolveApiBase(undefined, "http://192.168.1.5:4000/api/v1", false)).toThrow(/not configured/);
  });
});

const fs = jest.requireActual<{ existsSync: (p: string) => boolean }>("fs");

describe("Android identity", () => {
  it("uses the fixed application id, in development and release alike", () => {
    expect(ANDROID_PACKAGE).toBe("com.aaharvatika.app");
    expect(buildConfig({}).android?.package).toBe("com.aaharvatika.app");
    expect(buildConfig(good).android?.package).toBe("com.aaharvatika.app");
  });
  it("shows the package.json version and leaves versionCode to EAS", () => {
    const cfg = buildConfig(good);
    expect(cfg.name).toBe("Aaharvatika");
    expect(cfg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cfg.android?.versionCode).toBeUndefined();
    expect(cfg.android?.allowBackup).toBe(false);
  });
  it("belongs to the aaharvatika-app Expo organization and its fresh project", () => {
    expect(EXPO_OWNER).toBe("aaharvatika-app");
    expect(EAS_PROJECT_ID).toBe("c12268af-9717-4a94-b73c-01faa9c2f62b");
    const cfg = buildConfig(good);
    expect(cfg.owner).toBe("aaharvatika-app");
    expect(cfg.slug).toBe("aaharvatika");
    expect(cfg.extra).toEqual({ eas: { projectId: "c12268af-9717-4a94-b73c-01faa9c2f62b" } });
  });
  it("is light-only, ivory-branded, and points at the real icon and splash files", () => {
    const cfg = buildConfig(good);
    expect(cfg.userInterfaceStyle).toBe("light");
    expect(cfg.backgroundColor).toBe("#FAF4E6");
    expect(cfg.android?.adaptiveIcon?.backgroundColor).toBe("#FAF4E6");
    for (const file of [cfg.android?.icon, cfg.android?.adaptiveIcon?.foregroundImage, "./assets/splash.png"]) expect(fs.existsSync(file as string)).toBe(true);
  });
  it("takes the EAS project id from the environment only, and never invents one", () => {
    expect(buildConfig(good).extra).toEqual({
  eas: { projectId: "c12268af-9717-4a94-b73c-01faa9c2f62b" },
});
    expect(buildConfig({ ...good, EAS_PROJECT_ID: "abc-123" }).extra).toEqual({ eas: { projectId: "abc-123" } });
  });
});

describe("eas.json", () => {
  const apk = (easJson as { build: Record<string, { distribution?: string; channel?: string; environment?: string; autoIncrement?: boolean; android?: { buildType?: string } }> }).build["apk"];
  it("has an internal-distribution profile that builds an APK, not an AAB", () => {
    expect(apk?.distribution).toBe("internal");
    expect(apk?.android?.buildType).toBe("apk");
  });
  it("lets EAS own the version code and uses the production EAS environment variables", () => {
    expect((easJson as { cli: { appVersionSource: string } }).cli.appVersionSource).toBe("remote");
    expect(apk?.autoIncrement).toBe(true);
    expect(apk?.environment).toBe("production");
  });
  it("has a separate development-client profile (internal APK, production EAS variables) and leaves the apk profile as it was", () => {
    const builds = (easJson as { build: Record<string, unknown> }).build;
    expect(builds["development"]).toEqual({ developmentClient: true, distribution: "internal", environment: "production", android: { buildType: "apk" } });
    expect(builds["apk"]).toEqual({ distribution: "internal", environment: "production", autoIncrement: true, channel: "production", android: { buildType: "apk" } });
  });
  it("builds the apk profile onto the production update channel", () => {
    expect(apk?.channel).toBe("production");
  });
  it("carries no secrets, credentials or API address (those live in EAS)", () => {
    const text = JSON.stringify(easJson);
    expect(text).not.toMatch(/keystore|password|secret|token|https?:\/\//i);
    expect(Object.keys(easJson)).toEqual(["cli", "build"]); // no "submit" section: nothing is uploaded anywhere
  });
});

describe("over-the-air updates", () => {
  const cfg = buildConfig({ NODE_ENV: "test" });
  it("points at the existing EAS project and checks on every launch without making the user wait", () => {
    expect(cfg.updates).toEqual({ url: `https://u.expo.dev/${EAS_PROJECT_ID}`, enabled: true, checkAutomatically: "ON_LOAD", fallbackToCacheTimeout: 0 });
  });
  it("ties updates to the native layer with a fingerprint runtime version", () => {
    expect(cfg.runtimeVersion).toEqual({ policy: "fingerprint" });
    expect(cfg.plugins).toContain("expo-updates");
  });
  it("leaves the package name, owner and project id alone", () => {
    expect(cfg.android?.package).toBe("com.aaharvatika.app");
    expect(cfg.owner).toBe("aaharvatika-app");
    expect(cfg.extra).toEqual({ eas: { projectId: "c12268af-9717-4a94-b73c-01faa9c2f62b" } });
  });
});

describe("android permissions in the generated configuration", () => {
  const cfg = buildConfig(good);
  const plugin = (name: string) => (cfg.plugins ?? []).find((p) => (Array.isArray(p) ? p[0] : p) === name);
  const options = (name: string) => ((plugin(name) as unknown[] | undefined)?.[1] ?? {}) as Record<string, unknown>;

  it("keeps the camera available: the image picker plugin must not switch CAMERA off", () => {
    expect(options("expo-image-picker").cameraPermission).not.toBe(false);
    expect(typeof options("expo-image-picker").cameraPermission).toBe("string");
    expect(typeof options("expo-camera").cameraPermission).toBe("string");
  });
  it("never asks for the microphone", () => {
    expect(options("expo-camera").recordAudioAndroid).toBe(false);
    expect(options("expo-image-picker").microphonePermission).toBe(false);
  });
  it("blocks the broad storage permissions that libraries add (the photo picker and the share sheet need none)", () => {
    expect(cfg.android?.blockedPermissions).toEqual(expect.arrayContaining(["android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"]));
    expect(cfg.android?.permissions).not.toEqual(expect.arrayContaining([expect.stringMatching(/EXTERNAL_STORAGE|READ_MEDIA|MANAGE_/)]));
  });
  it("declares only what the app uses: location (while in use) and its foreground service for delivery trips, and the trip notice", () => {
    expect([...(cfg.android?.permissions ?? [])].sort()).toEqual(
      ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION", "POST_NOTIFICATIONS"].sort(),
    );
  });
  it("keeps the app identity", () => expect(cfg.android?.package).toBe("com.aaharvatika.app"));
  it("does not request background location, and keeps the location foreground service on", () => {
    expect(cfg.android?.permissions).not.toContain("ACCESS_BACKGROUND_LOCATION");
    expect(options("expo-location")["isAndroidBackgroundLocationEnabled"]).toBe(false);
    expect(options("expo-location")["isAndroidForegroundServiceEnabled"]).toBe(true);
  });
  it("blocks the overlay, vibrate, Wi-Fi state and boot permissions that nothing here uses", () =>
    expect(cfg.android?.blockedPermissions).toEqual(expect.arrayContaining(["android.permission.SYSTEM_ALERT_WINDOW", "android.permission.VIBRATE", "android.permission.ACCESS_WIFI_STATE", "android.permission.RECEIVE_BOOT_COMPLETED"])));
  it("never blocks the camera or the network-state permission the app uses", () => {
    expect(cfg.android?.blockedPermissions).not.toContain("android.permission.CAMERA");
    expect(cfg.android?.blockedPermissions).not.toContain("android.permission.ACCESS_NETWORK_STATE");
    expect(cfg.android?.blockedPermissions).not.toContain("android.permission.INTERNET");
  });
});
