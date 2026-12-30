/**
 * The OAuth client ids come from the build's environment (written into the bundle at build time, so the references must
 * stay literal). None set: there is no Google button at all and password sign-in is the only way in.
 */
export const googleClientIds = () => ({
  webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() || undefined,
  androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID?.trim() || undefined,
});
export const googleConfigured = () => {
  const ids = googleClientIds();
  return Boolean(ids.webClientId || ids.androidClientId);
};
