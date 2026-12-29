# Android device release checklist

Run on a **physical Android phone** with the release APK. **No device testing has been done yet: every row is NOT TESTED.**
Record phone model, Android version and APK build for each run. Result column: PASS / FAIL / NOT TESTED.

Accounts needed: one Messwala (ideally with two messes), one Kitchen Staff and one Delivery Partner for the same mess, one student, a second mess's staff for isolation.

## 1. Messwala: Kitchen QR creation, replacement, revocation, sharing

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 1 | Drawer → Kitchen QR, mess has none | Empty state and 'Make the Kitchen QR' | NOT TESTED | |
| 2 | Tap Make the Kitchen QR | QR drawn; Print, Save/share as PDF, Send to kitchen staff, Make a new QR, Turn the QR off | NOT TESTED | |
| 3 | Scan the QR with another phone's camera | Opens the website page naming the mess only (no student, no password) | NOT TESTED | |
| 4 | Tap Send to kitchen staff | 'Sent to N kitchen staff.'; with no kitchen staff assigned, says so | NOT TESTED | |
| 5 | Tap Make a new QR → Cancel | Nothing changes | NOT TESTED | |
| 6 | Make a new QR → confirm | New QR shown; the old printed one now says not valid; kitchen staff get 'Kitchen QR replaced' | NOT TESTED | |
| 7 | Turn the QR off → confirm | QR gone; scanning shows not valid; kitchen staff get 'turned off' | NOT TESTED | |
| 8 | Two-mess Messwala: switch mess at the top | Each mess has its own QR; nothing leaks across | NOT TESTED | |

## 2. Kitchen Staff: QR notification → QR screen → print / PDF

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 9 | After the Messwala sends the QR, open Alerts | 'Kitchen QR ready' is unread | NOT TESTED | |
| 10 | Tap Open | Kitchen QR screen with the QR; notification becomes read | NOT TESTED | |
| 11 | Tap Print | Android print dialog with an A4 poster: mess name, QR, 3 steps | NOT TESTED | |
| 12 | Choose Save as PDF in the print dialog | A PDF is saved; it opens and the QR scans | NOT TESTED | |
| 13 | Tap Save or share as PDF | Share sheet appears; the PDF can be sent or saved | NOT TESTED | |
| 14 | Kitchen QR screen has no replace/revoke/send buttons | None are shown | NOT TESTED | |
| 15 | Close the app, reopen, Kitchen QR tab | QR still there (reopen later works) | NOT TESTED | |
| 16 | Phone with no PDF viewer / no printer | Sharing/printing errors are shown in words, no crash | NOT TESTED | |

## 3. Kitchen Staff: meal collection and duplicate prevention

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 17 | Meals tab, search a student by name (2+ letters) | Names only, no phone numbers; only this mess's students | NOT TESTED | |
| 18 | Confirm a meal that is open | '<name>: <meal> recorded.'; counts under 'Collected today' go up | NOT TESTED | |
| 19 | Confirm the same student and meal again (also from a second phone at once) | Refused: 'This meal was already collected.'; count unchanged | NOT TESTED | |
| 20 | Meal not yet open / closed / not included | No Confirm button; status chip says why | NOT TESTED | |
| 21 | Camera permission is never requested on this screen | No camera prompt, no scanner | NOT TESTED | |

## 4. Kitchen Staff: notification navigation and role restrictions

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 22 | Alerts: tap Open on menu / shortage notifications | Kitchen Menu / Today screens open | NOT TESTED | |
| 23 | Alerts opened right after a cold start (app killed) | List loads; Open works | NOT TESTED | |
| 24 | Alerts opened while another tab is open | Open works; back returns to Alerts | NOT TESTED | |
| 25 | Notification with an unknown or Messwala-only link | No Open button, only Mark read | NOT TESTED | |
| 26 | Kitchen account tries Messwala screens (no way in via UI) | Cannot reach Billing, Students, Kitchen QR controls, Inventory | NOT TESTED | |
| 27 | Sign in as Messwala on the same phone after kitchen staff signed out | Messwala screens only; no kitchen data cached | NOT TESTED | |

## 5. Delivery Partner: assignment, notifications, past deliveries

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 28 | Messwala creates a trip for the partner | Within a minute, the partner's Notifications shows 'New delivery assigned'; no WhatsApp message arrives | NOT TESTED | |
| 29 | Tap Open | The trip opens with its stops | NOT TESTED | |
| 30 | Messwala cancels the trip | 'Delivery cancelled'; Open shows the trip as cancelled | NOT TESTED | |
| 31 | Open a notification for a trip that was deleted | 'Could not load this trip' with Retry; no crash | NOT TESTED | |
| 32 | Past deliveries | Completed and cancelled trips (90 days) listed; empty state when none | NOT TESTED | |
| 33 | Airplane mode, open Trips | Last data kept with the 'Could not refresh' banner; error state on a cold start | NOT TESTED | |
| 34 | Partner tries Messwala/kitchen screens | Sent back to trips; no data shown | NOT TESTED | |

## 6. Delivery Partner: location tracking

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 35 | Start trip: permission prompts | Location prompt (while using the app), then on Android 13+ the notification prompt; no 'Allow all the time' step | NOT TESTED | |
| 36 | App open, trip active | Status 'Sharing your location, even with the screen off'; position moves on the Messwala's map | NOT TESTED | |
| 37 | App minimized (home button) 5 minutes | Foreground notification stays; position keeps updating | NOT TESTED | |
| 38 | Screen locked 5+ minutes while moving | Position keeps updating (confirm with the Messwala's live view). If it stops: FAIL, see the audit's fallback | NOT TESTED | |
| 39 | Notification permission denied on Android 13+ | Trip still tracks; no notice in the shade (service listed in 'active apps') | NOT TESTED | |
| 40 | Location permission denied at start | 'Location is not allowed' with Open phone settings; no tracking | NOT TESTED | |
| 41 | Permission revoked in settings mid-trip | Status switches to not allowed within ~30 s | NOT TESTED | |
| 42 | GPS switched off | 'Location is switched off on this phone' | NOT TESTED | |
| 43 | Airplane mode on, then off, while moving | Banner 'No internet…positions saved'; after reconnect they are sent in order ('Send now' also works) | NOT TESTED | |
| 44 | Kill the app mid-trip, reopen | Sharing resumes by itself once the app is open; no prompt appears unasked | NOT TESTED | |
| 45 | End the trip | Notification disappears; tracking stops | NOT TESTED | |
| 46 | Battery saver / OEM restriction on | Note whether updates continue; record the phone model | NOT TESTED | |

## 7. Messwala: notification links

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 47 | Notifications: payment / refund notification | Open → that student's billing account | NOT TESTED | |
| 48 | Billing month closed | Open → that billing month | NOT TESTED | |
| 49 | New student enrolled | Open → the student | NOT TESTED | |
| 50 | Kitchen reported a shortage | Open → Shortages | NOT TESTED | |
| 51 | Menu published / withdrawn | Open → Published menu | NOT TESTED | |
| 52 | Meal request / holiday notifications | No Open button (web only); Mark read works | NOT TESTED | |
| 53 | Mess switcher: notification of mess A while mess B is active | Not followed (no Open button) | NOT TESTED | |

## 8. Login, logout, tenant isolation

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 54 | Sign in as Messwala, kitchen staff, delivery partner (3 accounts) | Each lands on its own home | NOT TESTED | |
| 55 | Student account signs in on the app | 'No access in this app', told to use the website; no student screens | NOT TESTED | |
| 56 | Sign out, then sign in as another role | No screens or data of the previous account | NOT TESTED | |
| 57 | Two messes: A's staff cannot open B's QR, trips, students (try old links) | Refused / not found; nothing shown | NOT TESTED | |
| 58 | Camera (Messwala): receipt photo, register page photo; permission denied once | Permission prompt appears only here; denial explains and offers gallery; OCR review screen shows | NOT TESTED | |
| 59 | Install fresh APK permission screen (Settings → App permissions) | Only Camera, Location, Notifications listed; no Storage, Microphone, Contacts, Phone | NOT TESTED | |

## Sign-off

- Tester / date / phone / Android version:
- Build (EAS URL):
- Blockers found:
