import * as Google from "expo-auth-session/providers/google";
import * as WebBrowser from "expo-web-browser";
import { useEffect } from "react";
import { Body, Button } from "../ui/components";
import { describeError } from "../lib/errors";
import { googleClientIds, googleConfigured } from "./google-config";
import { useGoogleLogin, useGoogleServerEnabled } from "./auth.hooks";

WebBrowser.maybeCompleteAuthSession();

/**
 * "Continue with Google" for messwalas. Google gives this phone an ID token; the server verifies it and decides who
 * (if anyone) it signs in. A cancelled prompt does nothing. Shown only when this build has a client id AND the server
 * accepts Google tokens, so password sign-in is never affected.
 */
export function GoogleSignIn() {
  const enabled = useGoogleServerEnabled(googleConfigured()).data === true;
  const login = useGoogleLogin();
  const [request, response, prompt] = Google.useIdTokenAuthRequest(googleClientIds());

  useEffect(() => {
    if (response?.type !== "success") return; // cancelled, dismissed or failed: stay on the sign-in screen
    const idToken = response.params?.id_token;
    if (idToken) login.mutate({ idToken });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [response]);

  if (!enabled) return null;
  return (
    <>
      <Button label="Continue with Google" variant="secondary" onPress={() => void prompt()} busy={login.isPending} disabled={!request} />
      {login.error ? <Body tone="error">{describeError(login.error).message}</Body> : null}
    </>
  );
}
