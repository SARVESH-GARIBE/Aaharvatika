# Android permissions audit

Source of truth: `mobile/app.config.ts` (plus what the libraries add when the app is built). Students use the website,
not the app, so no permission here is for students.

| Permission | Why | Role | When | Removable? |
|---|---|---|---|---|
| `INTERNET`, `ACCESS_NETWORK_STATE` | Talk to the server (added by React Native / MapLibre) | all | always | No |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | Delivery partner's position while a trip runs; map | Delivery Partner only | foreground, asked when starting a trip | No |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION` | Keeps the trip's position updates running with the screen off, with a visible notification | Delivery Partner only | only while a trip is running | No, while background tracking exists |
| `ACCESS_BACKGROUND_LOCATION` | Lets updates continue when the app is not on screen | Delivery Partner only | background, only while a trip is running | **Probably, needs a device test.** A location foreground service started from the foreground normally keeps working with while-in-use permission alone. Today `tracking.ts` refuses to start without the background grant, and its tests assert that. Removing it means changing that rule and testing on a real phone. It is also the permission Google Play reviews most strictly. |
| `POST_NOTIFICATIONS` | Show the foreground-service notification (Android 13+) | Delivery Partner | while a trip runs | No, while the service exists |
| `CAMERA` | Was used to scan student meal passes | Kitchen Staff | - | **Removed.** The `expo-camera` plugin and package are gone; kitchen staff confirm meals by name. |

Not requested: contacts, microphone, storage, phone state, SMS, exact alarms. `allowBackup` is off.

New native modules this work adds: `expo-print` and `expo-sharing` (print and save-as-PDF of the Kitchen QR). They
request no permission, but they change the native layer, so a **new APK is required** (an over-the-air update cannot
carry them; the runtime-version fingerprint will change).

Recommended before release: a real-phone test of partner tracking with background location removed. If it holds,
drop `ACCESS_BACKGROUND_LOCATION` and `isAndroidBackgroundLocationEnabled`, and relax the check in `tracking.ts`.
