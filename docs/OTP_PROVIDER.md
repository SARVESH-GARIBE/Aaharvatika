# One-time codes for dine-in students (Kitchen QR)

A dine-in student scans the mess's shared Kitchen QR, enters a phone number, and proves it with a **6-digit one-time
code**. **The code is never sent over WhatsApp**, and the Messwala's WhatsApp Business connection is never used for
student sign-in.

## Current state: no provider is configured

`OTP_PROVIDER=disabled` is the only value and the default. With it:

- `GET /public/kitchen-qr/:token` reports `otpAvailable: false` and the QR page says codes are not available;
- `POST /student-access/request-code` answers `503 OTP_NOT_CONFIGURED`, sends nothing and stores nothing;
- **the kitchen staff's manual "confirm collection" keeps working** (it is the fallback), as do the student web
  dashboard and the WhatsApp tiffin flows.

No paid SMS service was introduced and no provider credentials were invented. The code path is a small interface
(`backend/src/modules/otp/otp-sender.ts`, `OtpSender { configured; send({to, code, messName}) }`); tests use a fake.

## What is needed to switch it on (needs your approval and money)

Pick one channel. India has a regulatory step for SMS that you must do yourself:

| Option | Cost (approximate, check current rates) | Needed |
|---|---|---|
| **SMS via an Indian aggregator** (e.g. MSG91, Fast2SMS, Twilio Programmable SMS) | roughly ₹0.15 – ₹0.30 per SMS in India; Twilio is higher | **DLT registration** (TRAI): register the business as a principal entity, register the sender ID (header) and an OTP **template**, and get the template ID. Without DLT, Indian carriers drop the SMS. Takes days to weeks. |
| **Twilio Verify** | about US$0.05 per successful verification plus SMS | Twilio account, Verify service SID; handles DLT for you only partly |
| **Firebase Phone Auth** | free tier, then per-SMS | Firebase project; the code is checked by Firebase, not by this server, so the flow would change |

Whichever you choose I need: your decision, the provider account created by you, and the credentials placed in the
server environment by you (never in this repository). Then: implement that one `OtpSender`, add its env vars to
`config/env.ts`, extend `OTP_PROVIDER`, and run a live test with one real number.

**Expected volume to budget:** one SMS per sign-in or resend. The server caps this: 1 code per number per minute,
5 per number per hour, 500 per mess per day.

## Security properties (tested)

- Code: 6 digits, **10-minute** expiry, **single use**, locked after **5 wrong tries**; a newer code replaces an older one.
- Stored only as a SHA-256 hash that also binds the mess and the phone; the phone is stored only as a hash. The code is
  never returned by the API or written to logs.
- The QR picks the mess; the phone picks the student **inside that mess**. A number that is not a student of that mess is
  treated like any other stranger. The "is this number registered?" answer is revealed only **after** the code is proven,
  so the endpoint cannot be used to find out who studies at a mess.
- Sessions: 12 hours, or 30 days if "keep me signed in" is ticked; they identify the student to the student routes only
  and carry no dashboard permission; they can be revoked (logout, or `sessions.revoked_at`).
- Registration after a proven code uses a single-use, 15-minute proof bound to the mess and number.
