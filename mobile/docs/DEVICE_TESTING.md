# Real-device checks: camera scan, locked-screen GPS, map

Nothing here is claimed to work until a person has done it on a phone and written the result in the table at the end.
Jest cannot test a camera, the lock screen or a map tile.

## Why a new test build, and why not the production backend

* The installed APK (build 7) has no camera module and none of the new screens. Adding `expo-camera` is a native change.
* Production (Render + Neon) does not have the delivery migrations or the student routes yet. Delivery and student screens would only show errors there.
* A release build refuses any API address that is not `https://` and not local (`releaseProblems` in `app.config.ts`), and the session cookie must survive on the phone. So the phone talks to a **local, disposable backend through an https tunnel**.
* The test build uses its own profile (`device-test`) and update channel (`device-test`), so it can never receive a production OTA and a production OTA can never reach it.

Nothing below touches Neon, Render, Vercel or Meta. The local backend has every secret-bearing setting blanked (no WhatsApp, no Gemini, no Razorpay, no UPI keys).

## One-time: the test backend (on the computer)

1. Postgres on 127.0.0.1:55432 must be running (`pg_isready -h 127.0.0.1 -p 55432`). Start command is in the project notes if it is not.
2. The disposable database `aaharvatika_device_dev` is already migrated (all 51 migrations) and seeded. To rebuild it: create it, `prisma migrate deploy`, then the guarded dev seed with `ALLOW_SEED=true` (see `backend/prisma/seed.ts`), always with `DATABASE_URL` pointing at 127.0.0.1.
3. Start the backend: `~/aaharvatika-device-test/backend.sh` (port 4200, log `~/aaharvatika-device-test/backend.log`).
4. Prepare the data: `node mobile/scripts/device-test-setup.mjs`. It refuses any non-local API. It sets Lunch to start 35 minutes from now (the server locks a menu 30 minutes before a meal, and passes open at the same moment, so **meal passes open about 5 minutes after you run it**), publishes today's Lunch menu, creates the delivery partner and a planned trip to two students with home addresses and map points.
   Run it again any time; it reuses what exists. Set `SKIP_MEAL=1` to skip the Lunch part.
5. Tunnel: `systemd-inhibit --what=sleep cloudflared tunnel --protocol http2 --url http://127.0.0.1:4200`. Note the `https://….trycloudflare.com` address. It changes every time the tunnel restarts, and the APK has it built in, so a new address means a new test build.

Sign-ins (the password is in `~/aaharvatika-device-test/seed-password`, mode 600; read it there, do not paste it anywhere):

| Role | Sign-in |
|---|---|
| Owner | `messwala@aaharvatika.test` + password |
| Kitchen staff | `kitchen@aaharvatika.test` + password |
| Delivery partner | `partner@aaharvatika.test` + password |
| Student | phone `+12025550102` (type it with the `+`), code from: `cd backend && source ~/aaharvatika-device-test/env.sh && npm run whatsapp:inbound -- +12025550102 "login"`. The code is in the printed "Mock send" line. It works once for 10 minutes. |

## The test build (needs your approval first)

`EXPO_PUBLIC_API_BASE_URL=https://<tunnel-address>/api/v1 npx eas-cli build -p android --profile device-test`
(or add `--local` to build on this computer with the Android SDK). Before it, run in `mobile/`: `npx tsc --noEmit` and the full `npx jest --runInBand`. Install with the link EAS prints, or `adb install`.
This is a test build, not the final APK. The final APK is built only after the table below is filled in.

## Emulator pass (no phone needed, partial)

The `Medium_Phone` emulator exists on this machine. It can check: camera permission prompts, scanning (set the emulator's camera to a webcam or show a QR on the host screen), map tiles, and GPS with `adb emu geo fix <longitude> <latitude>` (note the order). It is **not** proof of locked-screen tracking or battery behaviour. Those need a real phone.

## Check 1: camera scan (Kitchen staff)

Needs a QR to scan. Use a second screen: the owner's phone or the laptop browser signed in as owner; open the student → "Show a meal pass" (or sign in as the student on a second phone, Meal pass tab). Passes are available once Lunch is within 30 minutes of starting.

1. Kitchen staff signs in on the test phone → Scan tab. Expect a camera prompt. **Deny** first: the screen must explain and offer the typed-code field, no crash.
2. Open the phone's settings for the app, allow the camera, come back. The camera appears.
3. Scan a valid pass. Expect a "collected" result naming the student and meal.
4. Scan the same QR again within 4 seconds: ignored (no second request). After 4 seconds: "already collected" with the time.
5. Scan something that is not a meal pass (a web QR): rejected with a clear message.
6. Dim light / tilt: note whether it still reads. Try the typed code path.
7. Owner: Meal collections shows the collection; void it with a reason; the student can collect again.

## Check 2: locked-screen GPS (Delivery partner)

Use a real phone and walk or ride; optionally set the two students' addresses (owner → student → Delivery address, or the student's own "Use my location here") to places near the route.

1. Partner signs in → Trips → today's trip → Start trip. Allow location **"While using the app"**, then the second prompt/settings page **"Allow all the time"**, and allow notifications. Note any wording that confuses.
2. A foreground-service notification appears. Open the owner (laptop dashboard or second phone) → Deliveries → this trip: the position shows as live.
3. Press the power button (screen off). Walk 10 minutes. On the owner screen the position keeps moving (updates at least every minute). Record the longest gap.
4. Open the phone's battery settings for the app: set **Unrestricted**. Repeat for 10 minutes with the screen off and the phone in a pocket. Compare with "Optimized".
5. Turn on airplane mode for 2 minutes while walking, then off. Points sent while offline must arrive afterwards (the track fills in), with no duplicates.
6. Report a delay (kitchen delay) → the owner sees it. Mark a stop delivered → the student (second phone or the student tab) sees "Delivered", taps "Yes, I received it" → the owner sees it confirmed.
7. End the trip. The notification disappears and updates stop (owner sees "last seen", not live).
8. Kill the app from recents mid-trip (screen on), then reopen: it should resume or say clearly that tracking stopped. Record which.

## Check 3: map (MapLibre, OpenFreeMap tiles)

1. Partner trip screen: map shows tiles, the numbered stops, the phone's own position, and the "© OpenStreetMap contributors" credit. No blank grey map after 10 seconds on a normal connection.
2. Owner trip screen: tiles, stops, the partner's position moving.
3. Student Delivery tab (trip started): the student's address marker and the partner marker, an estimate "About N min", and the map credit.
4. Slow or no network: the list below the map still carries all the information; the app does not crash.
5. Pinch/zoom, rotate: smooth; back to the screen works.

## Check 4: road routes, times, last-update, permissions (added with GPS completion)

Needs the test backend plus a routing server: set `OSRM_BASE_URL` on the test **backend** (your own OSRM; nothing is set in the app). Without it the app must say "Road route unavailable right now" and show no road time; that is also worth one pass.

1. **Pickup.** Partner trip screen before starting: a "Pick up from" card shows the mess name.
2. **Road route and total time.** With OSRM set: the map line follows roads (not a straight dashed line) and the caption reads "Road route about N km" plus "About N min for all stops by road (estimate, no traffic)". Compare N with a maps app: OSRM ignores traffic, so a rush-hour difference is expected, a 3x difference is not.
3. **Next stop time.** After Start trip and a GPS fix: the "Next: stop 1" card shows "About N min away by road". It updates as you move (about every 110 m).
4. **Last position.** The Location sharing card shows "Last position taken N sec ago". Turn the GPS switch off in quick settings: within a few seconds the card says location is switched off. Turn it on: it recovers without restarting the app.
5. **Routing outage.** Stop the OSRM server (or break its URL): the map keeps a dashed straight guide, the caption says "Road route unavailable right now", and no time is shown.
6. **Permission paths.** On a fresh install deny location once: the card says it is not allowed and offers Open phone settings. Deny again with "Don't ask again" (permanently denied): the button still opens settings, and after allowing there, returning to the app recovers. Allow only "While using the app": the card says "Sharing only while this screen is open".
7. **Student.** Student Delivery tab while the trip runs: "About N min (estimate)", "Location updated N sec ago", a road line between the partner and the student's address. Switch the partner's phone to airplane mode for 3 minutes: the student's position goes stale and no estimate is shown rather than an old one.
8. **Student on the website.** Sign in at the web student page on a laptop/phone browser: the same delivery card appears below the mess welcome, and "Yes, received" works there too.
9. **Battery.** Run a 1-hour trip with the screen off: record battery used. Default settings are High accuracy, a fix every 10 s or 15 m; if the drain is too high, raise `timeInterval`/`distanceInterval` in `src/delivery/tracking.ts`.

10. **Sign out mid-trip.** Start a trip, then press Sign out on the Trips screen. The foreground-service notification must disappear within a few seconds and the status-bar location icon must go; the owner must see the partner as "last seen", not live. Signing in again as a different partner must not upload the first partner's positions.

11. **Refused account.** Start a trip, then on the laptop deactivate that partner (owner → staff) while the phone tracks with the screen off. Within a minute: the foreground-service notification disappears, the status-bar location icon goes, and the trip screen says "Sharing stopped: this account is not allowed to share this trip". It must not come back by itself when you reopen the app. Reactivate the partner, press "Try sharing again": a fresh session starts and the owner sees the position move.
12. **Weak network is not a refusal.** Walk through a dead zone (or airplane mode) for 3 minutes: sharing must continue and the queued positions must arrive afterwards; the notification must stay.

## Cleanup

Stop the tunnel (Ctrl-C), stop the backend (`~/aaharvatika-device-test/stop.sh`), and leave the database as it is: it is disposable. Nothing was written to production.

## Results (fill in on the device)

| Check | Device and Android version | Result | Notes (longest GPS gap, wording problems, crashes) |
|---|---|---|---|
| 1 camera scan, permission denied then allowed | | | |
| 1 duplicate and non-pass codes | | | |
| 2 GPS, screen off, battery Optimized | | | |
| 2 GPS, screen off, battery Unrestricted | | | |
| 2 GPS offline then back online | | | |
| 2 delay, delivered, student confirms | | | |
| 3 map: partner, owner, student | | | |
| 4 road route, total time and next-stop time | | | |
| 4 routing server down: honest fallback | | | |
| 4 location permission denied / permanently denied | | | |
| 4 student: ETA, last update, road line | | | |
| 4 student on the web: delivery card, confirm | | | |
| 4 battery over one hour, screen off | | | |
| 4 sign out mid-trip stops tracking | | | |
| 4 refused account stops tracking, no auto restart | | | |
| 4 dead zone keeps tracking and delivers later | | | |
