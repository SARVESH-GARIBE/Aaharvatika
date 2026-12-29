# Android permissions audit (final, before the release APK)

Method: read `mobile/app.config.ts`, every Android library manifest in `mobile/node_modules`, the source that uses each
native module, and the manifest produced by `expo prebuild --platform android` (main manifest). Library manifests are
merged into the APK by Gradle; that merge was **not** run here, so the merged list below is derived from the
libraries' own manifests and must be confirmed on the built APK (`aapt dump permissions app.apk`).
Students use the website, not the app.

## Final inventory (what the APK declares)

| Permission | Type | Feature and code | Required? | Role |
|---|---|---|---|---|
| `INTERNET` | normal | All API calls (`src/api/client.ts`), map tiles | Yes | all |
| `ACCESS_NETWORK_STATE` | normal | Online/offline detection: `Network.getNetworkStateAsync` / `addNetworkStateListener` in `src/delivery/useTracking.ts` (expo-network); expo-updates | Yes | all |
| `CAMERA` | dangerous (runtime) | `src/ocr/ImageSource.tsx` (`expo-camera`): photographing expense receipts and student register pages for OCR | Yes | Messwala |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | dangerous (runtime) | Delivery partner trip tracking and map (`src/delivery/tracking.ts`, `TripMap.tsx`). Android 12+ lets the user grant approximate only; tracking asks for precise | Yes | Delivery Partner |
| `FOREGROUND_SERVICE` | normal | Location foreground service for a running trip | Yes | Delivery Partner |
| `FOREGROUND_SERVICE_LOCATION` | normal (Android 14+, target 34+) | Same service, declared type `location` (expo-location's service manifest) | Yes | Delivery Partner |
| `POST_NOTIFICATIONS` | dangerous (runtime, Android 13+) | Shows the foreground-service notice "sharing your location". Asked once, only when the partner presses Start/Share (`askToShowNotification` in `tracking.ts`); a refusal never blocks tracking | Yes (for a visible notice) | Delivery Partner |

Everything else is blocked or absent.

## Not declared, with the reason

| Permission | Decision |
|---|---|
| `ACCESS_BACKGROUND_LOCATION` | **Removed.** See the evidence below. |
| `READ/WRITE_EXTERNAL_STORAGE`, `READ_MEDIA_*`, `MANAGE_EXTERNAL_STORAGE` | Blocked. Receipt and register photos come from Android's system photo picker (`expo-image-picker`, only the chosen photo is shared). Exports and the Kitchen QR PDF are written to the app's cache and leave through the share sheet / print dialog (`expo-sharing`, `expo-print`). Both libraries add the storage permissions on their own; `blockedPermissions` strips them. |
| `RECORD_AUDIO` | Absent (`recordAudioAndroid: false`, `microphonePermission: false`). No audio feature. |
| `SYSTEM_ALERT_WINDOW` | Blocked (template default, dev menu only). |
| `VIBRATE` | Blocked. Nothing calls `Vibration`/haptics; the service notification does not need it. |
| `ACCESS_WIFI_STATE` | Blocked (added by expo-network). Only "is the phone online" is asked, never Wi-Fi details. |
| `RECEIVE_BOOT_COMPLETED` | Blocked (added by expo-task-manager). A trip resumes when the partner opens the app; Android does not allow starting a location service from a boot receiver anyway. |
| Bluetooth, contacts, phone calls, SMS, exact alarms, wake lock | Absent. No feature uses them. Supplier contacts (not built yet) will be the app's own records, so contacts permission is never needed; one-tap call will use the dialer (`tel:`), which needs no permission. |
| QR scanning | Not present. `expo-camera` is used only for taking photographs; there is no barcode scanning in the app. |

Enforced by `mobile/src/__tests__/release.test.ts` (declared list, blocked list, camera not blocked, no background location).

## ACCESS_BACKGROUND_LOCATION: why it was removed

Feature: while a trip is ACTIVE the partner's position is sent every ~10 s / 15 m, including with the app minimized or the screen locked.

Evidence:
1. `expo-location` (the installed version), `LocationModule.kt`, `startLocationUpdatesAsync`: *"There are two ways of starting this service. 1. As a background location service, this requires the background location permission. 2. As a user-initiated foreground service with notification, this does NOT require the background location permission."* The app always passes `foregroundService` (title, body, colour), so it takes path 2.
2. Android's rule: location use while the app is not visible is allowed when a foreground service of type `location` was **started while the app was visible**. The library enforces the start-while-visible condition (`ForegroundServiceStartNotAllowedException`).
3. The trip is only started by the partner pressing a button, or resumed automatically when the partner has the app open; both are in the foreground. If Android refuses, `startTracking` catches it and falls back to a foreground watcher, and the screen says so ("Sharing only while this screen is open").
4. Calling the background-permission functions when the manifest lacks the permission throws, so `tracking.ts` no longer calls them.

What needs foreground location: the map showing the partner's own position; the foreground watcher fallback.
What needs the foreground service (not background location): updates with the app minimized or the screen locked, on every Android version (API 29+ introduced background location; 30+ makes it a separate, harder prompt; 34+ requires `FOREGROUND_SERVICE_LOCATION`).

User-facing flow: tap Start trip → system "Allow Aaharvatika to access this device's location?" (while using the app / only this time / don't allow) → on Android 13+ the notification question (once) → trip starts, with the notification. Denied: status "Location is not allowed. Students cannot see you" and a button to open phone settings; the trip itself can still be run. Permission revoked mid-trip: noticed on the next status read (`readTrackingStatus` → `denied`).

**Pending (physical device).** This is reasoning from library source and Android's documented behaviour, not a device result. It must be confirmed on at least an Android 13 or 14 phone from the checklist (`docs/ANDROID_DEVICE_RELEASE_CHECKLIST.md`, section 6) with the screen locked for several minutes, and on a phone with aggressive battery management. If any device stops sending fixes with the screen locked, restore `ACCESS_BACKGROUND_LOCATION` (and `isAndroidBackgroundLocationEnabled: true`) and the second permission step.

## Dependencies reviewed

Kept: `expo-camera` (photos), `expo-image-picker` (gallery), `expo-image-manipulator` (resize before OCR), `expo-file-system` + `expo-sharing` (exports), `expo-print` (Kitchen QR print/PDF), `expo-location`, `expo-task-manager`, `expo-network`, `expo-updates`, `@maplibre/maplibre-react-native`.
Removed from the app earlier: the QR-scanning code path (meal-pass scanner). `jsqr` remains in the web `frontend/package.json` (unused there; not an Android permission matter).
Native changes in this release (new APK required, no over-the-air path): `expo-print`, permission blocks, no background location.
