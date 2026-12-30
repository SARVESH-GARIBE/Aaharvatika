# WhatsApp: student commands and tiffin notifications

Status: implemented locally, not committed. Two additive migrations are proposed and **not applied to Neon**. No template below is assumed to be approved.

## Student keyword commands (no AI needed)

| Send | Meaning |
|---|---|
| `SKIP lunch` | Ask to skip lunch today. Add `TOMORROW` (or `KAL`, `UDYA`, `आज`/`कल`/`उद्या`) for another day. |
| `CUSTOMIZE lunch no onion` | Ask for a change. A pre-approved alternative (for example "Jain thali") is used when the words match; otherwise it goes to the messwala for approval. |
| `HELP` | The help reply now lists both commands with one example each (English, Hindi, Marathi; the keywords stay in English). |
| `YES <code>` / `NO` | Confirm or cancel the request just asked (unchanged). |

How it behaves:
- They are matched as exact keywords **before** the optional AI agent, so they work with `AI_AGENT_ENABLED=false`. Sentences like "I will skip lunch" still go to the agent when it is on.
- Nothing is decided here. The meal-request service (the same one the agent and the web app use) decides cut-off, plan, billing, closures and limits, and the reply says why when it refuses (late, already skipped, not on your plan, closed).
- A meal is never guessed: with several meals and none named (or two named) the student is asked "Which meal?". A mess with one meal needs no name.
- Only a student who is opted in on **this number's mess** is served (a dine-in student never is; a student of another mess gets nothing).
- **Recovery:** the inbound row is saved first, then the request is made. If that second step fails (an error returns 500, so Meta redelivers the same message), a redelivery more than 20 seconds later finishes the job instead of being dropped as a duplicate: the student does not resend. It only acts when the first attempt left no reply, the sender, command and message id match, and the reply has a fixed key per message, so nothing is made twice. If Meta never redelivers, the student can simply resend. No message text is stored to make this work.
- Same hourly flood limit as other student questions. A redelivered message makes one request and one reply.
- Replies are read from the request's own state when sent; nothing is stored as text.

## Tiffin delivery notifications

Queued **with** the delivery change (same transaction), sent from the mess's own connected number:

| Event | Message |
|---|---|
| Partner starts the trip | "on the way", to each opted-in student on it |
| Partner marks a stop delivered | "delivered", to that student |

- Idempotent: dedupe key `delivery:<stopId>:<stage>`; repeating an action never sends twice. A retried send makes a fresh dashboard link and ends the earlier one.
- Preferences: a student who has opted out (`STOP`), never opted in, is a dine-in student, was deactivated, or whose mess is suspended gets nothing; the dispatcher checks again at send time, so an opt-out after queueing wins. There is no per-category preference yet (a decision below).
- Window: with no approved template the message is sent only inside the student's 24-hour window; otherwise it is held as `TEMPLATE_REQUIRED` and **not sent**. Existing tracking and address links are unchanged.
- The dashboard link (see `STUDENT_DASHBOARD_LINK.md`) is included when `APP_BASE_URL` is set.

### Meta template to create (not assumed approved)

Category **Utility**. Create it in WhatsApp Manager; then set `WHATSAPP_TEMPLATE_DELIVERY_UPDATE` to its name.

- Name (suggested): `delivery_update_v1`, language `en`
- Body: `Update from {{1}}: your tiffin is {{2}}. {{3}}`
- Variables: `{{1}}` mess name; `{{2}}` `on the way` or `delivered`; `{{3}}` the student's dashboard link, or `Open AaharVatika for details.` when there is none
- Sample values for review: `Annapurna Mess`, `on the way`, `See details: https://app.example.com/s#...`

Other templates already used (unchanged): `COLLECTION_CONFIRMED`, `SHORTAGE_NOTICE`, `ANNOUNCEMENT`, `FEE_REMINDER` (see `meta-provider.ts`).

## Migrations proposed (none applied to Neon)

| Migration | What | Risk |
|---|---|---|
| `20270113090000_student_dashboard_links` | new table for personal links | additive; rollback `DROP TABLE` |
| `20270113090100_whatsapp_request_commands` | widen one CHECK to accept `SKIP`, `CUSTOMIZE` | additive; no data change |
| `20270113090200_whatsapp_delivery_update_kind` | enum value `DELIVERY_UPDATE` | additive; an enum value cannot be dropped, an unused one is harmless |

(Earlier unapplied: `20270110090000`, `20270111090000`, `20270111090100`, `20270112090000`, `20270112090100`.)

## Decisions still open

1. Per-category notification preferences (students currently choose only all or nothing, with `STOP`).
2. Whether to submit `delivery_update_v1` to Meta, and its wording.
3. When to remove WhatsApp `LOGIN`.
