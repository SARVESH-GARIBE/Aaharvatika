# Google sign-in for Messwalas

"Continue with Google" is for **Messwalas only**. Kitchen staff, delivery partners and students are not offered it and
cannot use it. Email/mobile + password sign-in is unchanged and always works.

## How it works

1. The web page (Google Identity Services) or the Android app (`expo-auth-session`) asks Google for an **ID token**.
2. The app sends only that token to `POST /api/v1/auth/google`. The server never trusts an email sent by a client.
3. The server verifies the token (`jose`): signature against Google's published keys, issuer
   (`accounts.google.com`), audience (one of **our** client IDs), expiry, age (at most 10 minutes), and that Google says
   the email is verified.
4. Then, by Google's stable account id (`sub`), not by email:
   - **Known Google account** → sign in as the linked user (a new session; any old one is retired).
   - **Unknown, and an AaharVatika account already uses that email** → `409 GOOGLE_LINK_REQUIRED`. It is **never merged
     on the email alone.** The person signs in with their password and links Google from **Profile → Security**
     (`POST /api/v1/auth/google/link`, which needs the signed-in session **and the password again**).
   - **Unknown, no such email** → a new account is created (no password; they can add one by resetting it).
5. A Google identity belongs to exactly one user, and a user has at most one Google identity
   (`user_identities`: unique `(provider, subject)` and `(provider, user_id)`).
6. A user who holds only kitchen, partner or student roles gets `403 GOOGLE_NOT_AVAILABLE`.

Audit events: `auth.google_login_succeeded`, `auth.google_login_failed`, `auth.google_linked`. The token is never
logged or stored.

## What you must set up in Google Cloud Console (not done yet; needs your Google account)

1. Create or pick a project → **APIs & Services → OAuth consent screen**: app name *Aaharvatika*, support email,
   authorised domain (your web domain), scopes `openid`, `email`, `profile` only. Publish it (Testing mode limits
   sign-in to listed test users).
2. **Credentials → Create credentials → OAuth client ID**:
   - **Web application**. *Authorised JavaScript origins*: the production web origin (e.g. `https://app.example.com`)
     and, for development, `http://localhost:5173`. No redirect URI is needed for the ID-token button.
   - **Android**. Package name `com.aaharvatika.app` (check `mobile/app.config.ts`), and the **SHA-1** of the signing
     key: the EAS keystore fingerprint (`eas credentials`) for release builds, and your debug keystore for dev builds.
   - **No client secret is used anywhere.** Do not put one in any env file.
3. Set the environment (the client IDs are public identifiers):

| Where | Variable | Value |
|---|---|---|
| Backend (Render) | `GOOGLE_OAUTH_CLIENT_IDS` | the Web client ID, **and** the Android client ID if your build's tokens carry it (comma separated) |
| Frontend build (Vercel) | `VITE_GOOGLE_CLIENT_ID` | the Web client ID |
| Android build (EAS) | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | the Web client ID |
| Android build (EAS) | `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` | the Android client ID |

If the backend variable is empty, `/auth/google` answers 503 and the button is hidden even when the front end has a
client ID. If the front-end variable is empty, no button is shown.

4. The web app loads `https://accounts.google.com/gsi/client`. If you add a Content-Security-Policy, allow that script
   and `https://accounts.google.com` frames/connect.
5. The Android change needs a **new native build** (new dependencies `expo-auth-session`, `expo-web-browser`,
   `expo-crypto`; plugin `expo-web-browser`). An OTA update cannot carry it.

## Status

Implemented and covered by automated tests with a fake verifier plus the real verifier against a local key server.
**Not verified against real Google**: no OAuth client exists yet, so no live sign-in has been run on web or on a device.
