# Android app: agreed scope and progress

One list, kept current, so no agreed feature is forgotten. Status: **done** (screen + API + test), **partial**, **missing**,
**blocked** (the backend has no endpoint; nothing is faked on the phone). Updated as each group lands.

Rules that hold for every screen: terracotta `#C74732` / ivory `#FAF4E6`, light only, no charts, no placeholder buttons,
real endpoints only, tenant (`messId`) always from the signed-in user's own membership, same account and password as the website.

## Foundation
| Item | Status |
|---|---|
| Login (email + password), session check via `/auth/me` right after sign-in | done |
| OTA updates (EAS Update, production channel, fingerprint runtime) | done (needs one new APK to activate) |
| Messwala shell: bottom tabs (Today, Students, Billing, More) + slide-out menu | done |
| Delivery-partner shell (trips) | done |
| Kitchen Staff shell (tabs: Today, Scan, Shortage, Menu, Me) | done |
| Student sign-in (phone + WhatsApp code) and tabs (Home, Menu, Bill, Meal pass, Delivery) | done (needs the new backend routes, see below) |
| One access gate for every role (`HOME`, `redirectFor`) | done |
| Menu entries only for screens that exist | done |

## MESSWALA
| Screen | Status | Notes |
|---|---|---|
| Today | done | |
| Students: list, search, filters, profile | done | |
| Billing: dues, credits, payment history, cycles, statements | done | |
| UPI payment QR and recording payments | done | QR for the owner's own UPI account; a payment counts only when the owner records it |
| Inventory: ingredients, low stock, batches, expiry alerts, record purchases/usage/wastage/count | done | |
| Published menu (what students see) | done | |
| Menu editing: change one day's items per meal, mark not served, back to template, preview, publish, withdraw | done | uses the real menu-days / publications endpoints and the preview digest |
| Meals and service times: add, rename, reorder, archive/restore, set times from a date | done | |
| Weekly templates: create (or copy), edit the week by weekday and meal, save with the revision check, default, archive/restore | done | a conflicting edit asks to reload |
| Attendance (staff): mark, correct, month summary | done | |
| Meal collections (who collected, void a mistake) and meal pass shown as a QR on a student's profile | done | |
| Guest meals: add/walk-in entries, guest prices, separate guest bills with part/paid payments, cancel with reason, revenue report; kitchen serves guests (no prices) | done | needs migration `20270109090000_guest_meals` and a backend deploy; not yet tried on a phone |
| Kitchen counter QR scanning | done (Kitchen Staff role) | camera: needs the new APK |
| WhatsApp: mess number status, owner assistant link code, unlink | done | connecting a new number needs Meta's browser sign-in: website |
| Shortages: kitchen reports, owner tells students on WhatsApp or dismisses, who still needs telling | done | |
| Mess settings and profile: change name, change password, set city; mess details | done | the time zone is fixed by design; UPI IDs are managed on the website |
| Student delivery address (pickup or home delivery) with latitude/longitude | done | the owner can type the point; the student can take it from their phone |
| Deliveries: create a trip (partner, date, students in order), trip list, stops, live position on a map, confirm received, end/reopen/cancel, delay reports | done | needs the delivery migrations on production |

## KITCHEN_STAFF
Done: today's meals with cooking status, QR scan with the camera (or typed code), duplicate prevention (server's `ALREADY_COLLECTED` plus a 4-second repeat guard), published menu, own attendance check-in/out, sign out.
Shortage reporting (whole meal or chosen published items) is done. Not built: assigned delivery operations: the server gives kitchen staff no delivery permission, so this is not authorized rather than missing.

## STUDENT
Done, on new student-session routes added to the backend (`/api/v1/student/messes/:messId/...`, tenant = the caller's own membership):
home with the meal plan and what is due, the published menu for the coming week, the bill with the UPI QR and the payments the owner recorded
(a scan is not a payment), the QR meal pass (shown once on screen, never saved), and the student's own delivery with status, estimate and
"Yes, I received it". A student of several messes chooses one first.
Attendance history (a month at a time, P/A/L per day) and the student's own delivery address with a map point (typed, or "Use my location here" with the OS permission) are done on two more student routes (`/attendance`, `/delivery-address`).

## GPS and DELIVERY_PARTNER
Existing implementation (trip list, trip, stops, delay, mark delivered, background tracking task, offline queue, MapLibre
map, OSRM routing) is kept. Real-device behaviour (screen locked, background) is **untested**; it is not claimed to work.
Reviewed, not duplicated and not changed: the partner screens, background task and offline queue.
Added around it: owner creates trips, ends/reopens them and reads delay reports; the student sees their own delivery in the app.
Kitchen staff are not delivery staff on the server, so they have no delivery screens.

GPS completion pass (this branch): the partner trip screen now shows the pickup point (the mess), a road-based time for the whole run
and for the next stop (OSRM legs; no traffic, always worded as an estimate), and when the last GPS position was taken. The student's
map draws the road route between the partner and their address and says when the position was last updated. A routing outage or
no routing server falls back to a labelled straight-line guide with no time. The signed-in student on the **website** now sees the
same delivery panel (status, estimate, map, "Yes, received") on their home page, through the existing `/student/messes/:id/delivery`
routes. Signing out now stops location tracking (one bounded upload attempt, then the session is discarded). A 401/403 on a location upload (sign-in lost, or the account is not allowed to share this trip) stops the foreground watcher and the background task at once and discards the queued positions; no network, a timeout, 5xx and 429 do not (the queue is kept and retried). Each tracking session belongs to the signed-in account: another account never inherits a queue, and signing in again clears an earlier refusal. After a refusal the screen does not restart sharing by itself: the partner presses "Try sharing again". No backend change, no migration. Not built, and why: **pause** (the server has no paused trip state), and any **kitchen**
delivery view (kitchen staff have no delivery permission; adding one is a role decision, not a UI task).

## Needs a new APK (native change)
Camera for QR scanning (expo-camera). Everything else in this list ships as JavaScript and can go out over the air.

## Needs production migrations or deployment
- **No new database migration** was written for this work.
- Backend deployment (Render) is needed for: the student routes (`/student/messes/...`), and the refactor of the delivery tracking service they use.
- The 20 migrations already pending on production (delivery / GPS tables and the `DELIVERY_PARTNER` role value among them) are needed for every delivery screen
  (partner, owner and student). Until they are applied and the backend is deployed those screens show the server's error.
- Student meal passes issued from the app are recorded on the existing `MESSWALA` channel (no new enum value, so no migration).

## Not yet verified on a phone
Camera scanning, locked-screen GPS tracking and MapLibre rendering are covered by jest with fakes only. The steps and the results table are in
`DEVICE_TESTING.md`. The final APK waits for that table.
