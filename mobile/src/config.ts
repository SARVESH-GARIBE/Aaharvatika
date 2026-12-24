import Constants from "expo-constants";

/**
 * Where the backend lives.
 *  - Any build: EXPO_PUBLIC_API_BASE_URL, which is written into the bundle at build time. A release build (not __DEV__)
 *    requires it and requires https: the production session cookie is Secure and must never travel in clear text.
 *  - Development only (Expo Go, __DEV__): without it, the machine running Metro on port 4000.
 * `devFallback` is only ever passed from the __DEV__ block in apiBase(), so a release bundle contains no fallback.
 */
export function resolveApiBase(env: string | undefined, devFallback: string | undefined, isDev: boolean): string {
  if (env && env.trim()) {
    const url = env.trim().replace(/\/+$/, "");
    if (!isDev && !/^https:\/\//i.test(url)) throw new Error("EXPO_PUBLIC_API_BASE_URL must start with https:// in a release build.");
    return url;
  }
  if (isDev && devFallback) return devFallback;
  throw new Error("API base URL is not configured. Set EXPO_PUBLIC_API_BASE_URL (for example https://api.example.com/api/v1).");
}

let cached: string | undefined;
export function apiBase(): string {
  if (cached === undefined) {
    let devFallback: string | undefined;
    if (__DEV__) {
      // Removed from release bundles by the compiler: __DEV__ is the constant false there.
      const host = Constants.expoConfig?.hostUri?.split(":")[0];
      if (host) devFallback = `http://${host}:4000/api/v1`;
    }
    cached = resolveApiBase(process.env.EXPO_PUBLIC_API_BASE_URL, devFallback, __DEV__);
  }
  return cached;
}
