# Aaharvatika mobile (Android: Messwala and Delivery Partner)

Expo (React Native) app for mess owners. It is a **separate install**: it is not in the root npm workspaces, has its own
`package-lock.json`, and talks to the existing backend over the same `/api/v1` API as the website. Kitchen Staff and
Student accounts are rejected by the app. **Delivery partners** (a fourth role) get their own screens: assigned trips, ordered stops, a street map, mark-delivered, delay reports, and live GPS sharing while a trip runs (see "Delivery partner app"). Students pay the owner directly by UPI; the app never confirms a payment from a QR.

## Environment variables

Read at **build time** (Expo inlines `EXPO_PUBLIC_*` into the bundle, so never put a secret there). See `.env.example`.
Real `.env*` files are git-ignored.

| Variable | Dev | Release / EAS | Meaning |
|---|---|---|---|
| `EXPO_PUBLIC_API_BASE_URL` | optional | **required, https only** | API root, e.g. `https://<host>/api/v1`. Dev falls back to `http://<Metro host>:4000/api/v1` (code that is removed from release bundles). On EAS it is an EAS environment variable (below). |
| `EXPO_PUBLIC_WEB_BASE_URL` | optional | optional | The website, for delivery partner invite links. Unset: the host of an https API address, otherwise `http://localhost:5173`. |
| `EAS_PROJECT_ID` | – | needed by EAS | The id printed by `eas init` (an identifier, not a secret). |

Fixed in `app.config.ts`: app name **Aaharvatika**, Android application id **`com.aaharvatika.app`**, scheme `aaharvatika`,
user-visible version = `version` in `package.json` (currently `0.1.0`). The numeric Android `versionCode` is **not** in the
repo: EAS owns it (`"appVersionSource": "remote"`, `"autoIncrement": true`), starting at 1 and rising on every build.

A release build (`NODE_ENV=production`, `expo export`, or any EAS build) **fails** with a list of what is missing if the API
URL is absent, not https or a local address, or if an `EXPO_PUBLIC_*` variable has a secret-looking name. At runtime a
release app also refuses a non-https API URL, and contains no development address fallback.

## Everyday commands (run inside `mobile/`)

```
npm install                       # first time
npm start                         # development: Expo Go on a phone on the same Wi-Fi (no env needed)
npm run typecheck                 # builds @aaharvatika/shared, then tsc
npm test                          # builds @aaharvatika/shared, then jest
EXPO_PUBLIC_API_BASE_URL=https://<host>/api/v1 npm run export:android   # release-mode JS bundle check, no cloud
```

## Building a shareable APK with EAS (cloud build; one-time setup first)

`eas.json` has one profile, `apk`: `distribution: internal`, `android.buildType: apk` (an installable `.apk`, **not** an
`.aab`), EAS-managed versionCode, and the EAS `production` environment variables. Signing keys are created and stored by
EAS; the repository never contains a keystore.

1. **Expo account and login** (you create the account at https://expo.dev/signup):
   ```
   npx eas-cli@latest login
   npx eas-cli@latest whoami
   ```
2. **Create/link the EAS project** (run in `mobile/`; it asks to create the project and prints its id):
   ```
   npx eas-cli@latest init
   ```
   Because the config is dynamic (`app.config.ts`), `eas init` cannot write the id for you. Put the printed id in the
   environment instead of the code: in `mobile/.env` add `EAS_PROJECT_ID=<id>` for local commands, **and** create it as an
   EAS variable so the cloud build sees it (next step).
3. **Environment variables on EAS** (the `production` environment; `<host>` is your real HTTPS API):
   ```
   npx eas-cli@latest env:create --environment production --name EXPO_PUBLIC_API_BASE_URL --value https://<host>/api/v1 --visibility plaintext
   npx eas-cli@latest env:create --environment production --name EAS_PROJECT_ID --value <id> --visibility plaintext
   npx eas-cli@latest env:list --environment production
   ```
   Both are plaintext on purpose: `EXPO_PUBLIC_*` values end up inside the app anyway. Never create secrets here.
4. **Commit first.** EAS builds from your git repository (it uploads the repo root and builds in `mobile/`), so the
   `mobile/` folder must be committed (and pushed if you build from CI). Uncommitted files are not in the build.
5. **Build the APK** (credentials: answer **yes** when asked to generate a new Android keystore; EAS keeps it. Do not
   supply your own unless you already have a Play upload key):
   ```
   npm run build:apk        # = npx eas-cli@latest build --platform android --profile apk
   ```
   The build log ends with a URL and a QR code. Open it on the phone and install the `.apk` (allow "install unknown apps"
   for the browser once), or download the file and send it.
6. **Later builds** only need step 5. To change the next version code: `npx eas-cli@latest build:version:set --platform android`.
   To change the user-visible version: edit `version` in `package.json`.

The monorepo detail: `@aaharvatika/shared` is built on the EAS worker by `npm run eas-build-post-install`
(`scripts/build-shared.mjs`), using mobile's own TypeScript and zod, so no repo-root install is needed there.

## Over-the-air updates (EAS Update)

JavaScript, TypeScript, screens, styles and bundled images/fonts can be shipped to installed APKs without a new APK.
Native changes cannot (see below).

**How it is wired.** `app.config.ts` sets `updates.url` to the EAS project, `checkAutomatically: ON_LOAD` and
`fallbackToCacheTimeout: 0`: on every launch the app asks EAS for a newer bundle, never makes the user wait for it, downloads
it in the background and starts it on the **next** launch. A failed download keeps the bundle that is running. `eas.json`
puts the `apk` profile on the `production` channel. `runtimeVersion` uses the `fingerprint` policy: a hash of everything
native (SDK, native modules, plugins, permissions, package id). An update is only delivered to an APK with the same
fingerprint, so an update needing a new native module can never reach an APK that lacks it.

**Activation needs one new APK.** An APK built before this was configured contains no update client, so it can never
receive an update. Build one APK from this configuration (`npm run build:apk`) and install it; from then on updates reach it.

**Publish an update** (run in `mobile/`, after committing; the production environment supplies `EXPO_PUBLIC_API_BASE_URL`,
which is baked into the bundle at publish time, so keep `--environment production`):
```
npx eas-cli@latest update --channel production --environment production --message "Describe the update"
```
Check first that the fingerprint matches the installed build: `npx expo-updates fingerprint:generate` should equal the
runtime version shown for that build (`npx eas-cli@latest build:list`, or the build page on expo.dev).

**Inspect updates:**
```
npx eas-cli@latest update:list --branch production
npx eas-cli@latest update:view <update-group-id>
npx eas-cli@latest channel:view production
```

**Roll back a bad update:** either republish the last good one, or point at an earlier one:
```
npx eas-cli@latest update:republish --channel production --group <good-update-group-id> --message "Roll back"
npx eas-cli@latest update:rollback        # interactive: roll back to the embedded bundle or the previous update
```
Phones pick the rollback up on their next launch (downloaded in the background, applied the launch after).

**Needs a new APK, not an update:** a new or upgraded native package (any `expo-*` module, MapLibre, location, task
manager), a change to `app.config.ts` plugins, permissions, package name, icon, splash, or an Expo SDK / React Native
upgrade. These change the fingerprint, so `eas update` will publish under a new runtime version that existing APKs
ignore. Never edit login or session handling in a way that depends on a new native feature without a new APK.

## Session and cookies

The server accepts only its session cookie. In production it is `__Host-aaharvatika_session` (`Secure; HttpOnly; Path=/;
SameSite=Lax; no Domain`), which Android's native cookie store keeps across restarts; the app stores nothing itself and
requests use `credentials: "include"`. Logout clears the cookie with identical attributes. The app disables Android cloud
backup (`allowBackup: false`) so the cookie store is not copied to another device.

## Production prerequisites (setup NOT done in this repo)

1. **Production API over https** with a valid certificate (the phone must trust it), `COOKIE_SECURE=true`/`NODE_ENV=production`, and the Neon migrations applied. The app cannot work against production until the pending migrations are applied.
2. **Expo account, EAS project (`eas init`) and the two EAS environment variables** above.
3. **Android signing** – generated and held by EAS on the first build. Back it up with `npx eas-cli@latest credentials` (download keystore) if you ever want to publish the same app elsewhere; a lost key means a new app identity for updates.
4. **App icon, adaptive icon and splash screen** – the repository has no logo/icon assets, only photos, so none were invented. Expo's default icon is used until you provide them (`icon`, `android.adaptiveIcon`, `splash` in `app.config.ts`).
5. **Support contact** – none exists in the project; none is shown in the app.
6. **Physical-device acceptance** against the https server: login, force-stop and reopen (the `__Host-` cookie must survive), logout, payment recording, UPI QR, keyboard and back button.

## Delivery partner app (GPS Phase 4)

A delivery partner signs in with their normal account and lands on **My deliveries**. A person who is both an owner and a
partner keeps the Messwala app unchanged. Kitchen Staff and Students still get the "not available" screen.

**What it does:** lists the partner's trips, shows the stops in the owner's order with address and instructions, starts a
trip, marks each stop delivered, reports a delay (reason + note), ends the trip, and shows a street map with the partner's
own position and the stops still to do. Student phone numbers are never sent to the partner (the server does not include them).

**GPS.** While a trip is running the app records positions with `expo-location`, keeps them in a queue on the phone
(`AsyncStorage`), and uploads them in batches (at most 100, oldest first) to the existing `POST .../delivery/my/trips/:id/locations`.
Every fix has a `clientSeq`, so a retried upload is harmless. Offline, the queue keeps filling and is sent when the phone is
back online (retry after 5 s, 10 s, 20 s … up to 2 minutes). A 401/403 keeps the queue and asks the partner to sign in again;
a 409 (trip no longer running) stops tracking; another 4xx drops only that batch. After an app restart a running trip
resumes sharing, but only if location permission is already granted (no surprise permission dialog).

**Android permissions.** "While using the app" is requested first, then "Allow all the time" (a separate system screen).
Without "all the time" the app says **"Sharing only while this screen is open"**. With it, the app starts a background task
that Android keeps alive with a foreground-service notification ("Aaharvatika delivery"). **This notification is required by
Android.** Background tracking is *implemented* but **has not been verified on a real phone** (see test instructions below).

**Street maps (MapLibre Native, open source; needs a development build, not Expo Go).** `EXPO_PUBLIC_MAP_STYLE_URL`:

| Value | Result |
|---|---|
| unset | OpenFreeMap "liberty" (`https://tiles.openfreemap.org/styles/liberty`): free, OpenStreetMap data, no key or registration |
| an `https://` style URL | your own tiles / any MapLibre style you are licensed to use |
| `off` | no street map (the list still works) |

Provider policy, checked against the providers' own published terms:

- **OpenFreeMap**: no key, no stated limit on views/requests, offline use allowed; but "as is", **no SLA, may be discontinued**.
  Fine to start; for a business that must not depend on it, self-host tiles and set `EXPO_PUBLIC_MAP_STYLE_URL`.
- **tile.openstreetmap.org (the OSM public server)**: no SLA, heavy use may be blocked without notice, bulk/prefetch forbidden.
  **Not used** as a default for a production SaaS.
- Attribution is always visible on the map: "© OpenStreetMap contributors · OpenFreeMap · OpenMapTiles" (plus MapLibre's own (i) button).
  If you switch provider, keep that line correct for the new provider.

**Road routing (OSRM).** Only the backend talks to the routing server: `OSRM_BASE_URL` (backend) is **unset by default**, and
the app takes the road line and the times from the backend, so the app needs no routing setting (see `docs/GPS_ROUTING_LOCAL.md`). The public OSRM demo (`router.project-osrm.org`) allows only "reasonable,
non-commercial use, ≤ 1 request/second, no guarantees" and `routing.openstreetmap.de` also forbids heavy use, so **neither
is a production option: deploying road routing requires running your own OSRM** (open source; OpenStreetMap road data).
Unset, or when the server is down, the app draws a dashed straight-line guide and says so, and the backend keeps its
existing straight-line ETA (distance × 1.3 ÷ recent speed). Note: a route request contains the partner's position and the stops'
coordinates, so use a server you control.

### Tests

- `npm run typecheck` and `npm test` (jest): queue rules, retry/verdicts, tracking start/stop/permissions (native modules mocked),
  routing/OSRM parser, map config, role gate, partner screens through the real router with a fake API. **These are automated
  tests with mocked native modules: they do not prove GPS or the map works on a phone.**
- `NODE_ENV=production EXPO_PUBLIC_API_BASE_URL=https://… npx expo export --platform android` proves the Metro bundle builds.
- `expo prebuild` (in a throw-away copy) generates the Android manifest with the location, background-location,
  foreground-service and notification permissions.

### Real-device test (required before anyone relies on background tracking)

Needs: an Android phone (Android 10+; also try 13/14 for the notification permission), a development build
(`eas build --profile development --platform android`, or `npx expo run:android` with the Android SDK), a backend the phone can
reach over https (or the same Wi-Fi), a test mess with a delivery partner account and a trip with at least two stops that have coordinates.

1. Install the build. Sign in as the delivery partner. You should land on **My deliveries**; the trip is "Ready to start".
2. Open the trip; the map should show real streets, the numbered stops and the attribution line. Tap **Start trip**.
3. Allow location **While using the app**, then choose **Allow all the time** on the second screen. A persistent
   "Aaharvatika delivery" notification should appear. The card should read "Sharing your location, even with the screen off".
4. On the owner's website open the trip's live map: your position should appear within about 20 seconds and move as you walk or drive.
5. **Background:** press Home, lock the screen, and travel for 5+ minutes. Unlock: the website's dot should have kept moving
   while the app was in the background. Record the result. If it did not, note the phone model and battery-saver settings.
6. **Offline:** switch on airplane mode for 2 minutes while moving, then off. The card shows "positions waiting"; after reconnecting
   the website's trail should fill in without duplicates.
7. **Restart:** swipe the app away mid-trip and reopen it: the trip should resume sharing (no new permission dialog).
8. **Revocation:** while sharing, set Location to "Don't allow" in phone settings; back in the app the card should turn red
   ("Location is not allowed") with an **Open phone settings** button. Also try switching the phone's Location off.
9. **Student side:** with a student link for the first stop, the page should show "on the way", a fresh position and an ETA.
   Mark the stop delivered; the student can confirm receipt.
10. **End trip:** the notification disappears and the website shows the trip as completed.

