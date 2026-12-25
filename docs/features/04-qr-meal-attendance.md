# QR Meal Attendance

**Status: draft for review (2026-12-23). Nothing here is implemented.**

## 1. Goal

Reduce daily manual work at meal time. Each student has one permanent QR code. Scanning it records the meal.
Staff only step in when something is wrong.

## 2. Business rules

### 2.1 Student QR

- One QR per student per mess, created when the student is added (also by CSV import). Existing students get one too.
- It contains a random code only: no name, phone number or plan details.
- It stays the same across monthly renewals.
- The messwala can view and download it. How students receive it is **not decided**.
- Sharing is accepted as a limited risk. The scanner shows the student's name, and a wrong entry can be voided.

### 2.2 Scanning

- A scanner is available on **both** the Messwala dashboard and the kitchen screen. Keeping both is to be reviewed later.
- Attendance can be marked by scanning, or by **searching the student's name**. Both follow the same rules.
- Online only. If the internet fails, staff use a mobile hotspot. No offline mode and no late entry.
- No WhatsApp "meal collected" confirmation is sent for QR or manual meals (decided 2026-12-23).
- A meal can be recorded only if its menu is **published**, it has service times and it is not closed.
- Only one active record per student, date and meal.

### 2.3 Which meal

- Collection is open from 30 minutes before service to 30 minutes after it.
- The scanner picks the meal automatically: the one being served now, otherwise the upcoming one.
- Staff can switch to another open meal. The meal name is shown prominently.
- If the student has already collected the selected meal, the scanner says so. It never moves to another meal by itself.

### 2.4 Results

| Situation | Result | Can staff serve? |
| --- | --- | --- |
| Covered by a plan or extra-meal order, nothing owed | Recorded automatically | Yes |
| Payment pending | Warning, nothing recorded yet | Yes, with a reason |
| No plan, or plan ended | Warning, nothing recorded yet | Yes, with a reason |
| This month not opened for billing | Warning, nothing recorded yet | Yes, with a reason |
| Already collected | Refused, with the time | No. The messwala voids a wrong entry |
| Deactivated or wrong-number student | Refused | No |
| Meal closed, not published or outside its time | Refused | No |
| QR unknown, replaced or from another mess | "Not valid here" | No |

- On a warning, staff choose **Serve anyway** or **Don't serve**. "Don't serve" records nothing.
- Helpers and the messwala can both serve anyway.
- Reasons are one tap: "Paid, not yet updated", "Will pay today", "Owner approved", "Other" (typed).
- All warnings that apply are shown together.

### 2.5 Money

- Prepaid only. Plans, monthly billing and payment recording work as they do today.
- **Payment pending** means the student's account balance is above zero. A part payment still counts as pending.
- Meals served without a plan are **not charged automatically**. The messwala decides what to collect.
- The messwala sees a list of every "Serve anyway": student, meal, issue, reason, who and when.
  This must be visible the same day, not only at month end.
- Helpers see "Payment pending" without the amount. The messwala also sees the amount.

## 3. Assumptions to confirm

1. Every mess sets up billing before using the scanner. Without billing rules, the scanner shows a setup message.
2. Helpers see no amounts.
3. The messwala can issue a new QR, which stops the old one immediately.
4. A student who had skipped but turns up is recorded automatically, with a note. As today, they lose the skip credit.
5. The old per-meal passes are not in use by any real student.

## 4. Changes to current behaviour

| Today | With this feature |
| --- | --- |
| A new pass for every meal (WhatsApp `PASS` or manual pass) | One permanent QR. Both pass routes are removed; old records stay |
| A confirmation is sent after a meal collected with a WhatsApp pass | No confirmations |
| Only kitchen staff can record a meal | The messwala can too |
| Balances are never read in the scan path | The scanner reads the balance to warn. It still never blocks on dues |
| No plan means the meal is refused | Staff can serve anyway, with a reason |
| Kitchen staff never see the student directory | Helpers can search active students by name (name only) |

The second-to-last and third rows change principles written in
[03-payments-billing.md](03-payments-billing.md) and [ARCHITECTURE.md](../ARCHITECTURE.md). Both need updating.

## 5. Technical design

### 5.1 Database

**New table `student_qr_credentials`**

- `mess_id`, `member_id`, `token_hash` (for lookup), encrypted token (to show it again), `created_at`, `revoked_at`.
- At most one live credential per student.
- The token has its own prefix, so it cannot be confused with a meal pass.
- Encryption follows the approach used for UPI IDs, with its own key. A new server setting is required.

**Changes to `meal_collections`**

- `pass_id` becomes optional.
- New: method (`PASS`, `QR`, `MANUAL`), the QR credential used, the issues overridden and the reason.
- A check ensures each method has the matching fields.
- The insert trigger that validates the pass must apply only to `PASS` rows, and validate the credential for `QR` rows.
- The other protections stay: one active record, append-only, closures, billing period lock and late-event outbox.

### 5.2 Server

One function decides every scan and manual mark, inside the existing per-meal lock:

1. Find the student within the caller's mess only.
2. Apply the refusals in 2.4.
3. Work out the warnings.
4. No warnings: record the meal.
5. Warnings: return them and write nothing.
6. "Serve anyway": check everything again. Record only if the warnings are still the ones the staff member saw.

A retry or two devices scanning at once produce one record and one "already collected".

**Routes** (kitchen and messwala each get their own, using the same function):

- Open meals
- Scan a QR
- Search students by name
- Mark a student
- Messwala only: view, download and reissue a QR; list of "Serve anyway" meals

The existing scan rate limit must be checked against the speed of a real queue.

### 5.3 Screens

- **Meal Scanner** (both places): meal name and switch, camera, name search, large result with the student's name.
  The camera component already exists. Camera access needs HTTPS.
- **Student page:** QR view, download and reissue. The manual pass panel is removed.
- **Dashboard warnings:** a coming meal has no published menu or service time; next month is not opened.
- **Attendance:** built from meal records. The existing monthly attendance table is filled by data imports, not by
  the app; meal records are not copied into it.

## 6. Out of scope

Student app or portal, sending QRs to students, offline scanning, late entry, face recognition, paper registers,
guest meals by QR.

## 7. Open questions

1. How will students receive their QR?

## 8. Acceptance checks

- A new or imported student has a QR that the messwala can download.
- A paid, covered student is recorded from one scan with no further tap.
- Scanning twice, or on two devices at once, gives one record.
- Another mess's QR is "Not valid here".
- A reissued QR stops the old one.
- Each warning records nothing until "Serve anyway", and then keeps the reason and the person.
- Refused cases cannot be served through either scanning or name search.
- Helpers never receive phone numbers or amounts.
