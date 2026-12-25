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
