# The messwala's mess over WhatsApp

What a messwala can do from their own WhatsApp, how it works, and what it needs to run. It covers the mess's **own**
connected number only, never an Aaharvatika company number. Kitchen staff and students keep their existing, separate
commands. Setup of the connection itself: [WHATSAPP_PRODUCTION.md](WHATSAPP_PRODUCTION.md).

## 1. How a message becomes an answer

```mermaid
flowchart TD
  Meta[Meta Cloud API] -->|signed webhook| Hook[whatsapp/webhook.ts]
  Hook -->|copy, a failure here never stops a reply| Inbox[(chat inbox)]
  Hook -->|phone_number_id → our mess| Router[inbound-router.ts]
  Router -->|YES, NO, TODAY, LINK…| Owner[owner.service.ts: keywords and confirmations]
  Router -->|free text, bill photo| Queue[(agent_jobs)]
  Queue --> Plan[agent.ts: which function?]
  Plan <-->|message and function names only| Gemini[Gemini]
  Plan --> Gate[tool-gate.ts: live link, role, permission]
  Gate --> Tools[owner-tools/*]
  Tools -->|reads| Services[Existing services]
  Tools -->|missing detail| Draft[(whatsapp_owner_drafts, 15 min)]
  Tools -->|ready change| Action[(whatsapp_owner_actions, 10 min)]
  Owner -->|YES code| Exec[execute → the same services]
  Exec --> Services
  Services --> DB[(PostgreSQL)]
```

| File (`backend/src/modules/agents/`) | What is in it |
|---|---|
| `owner-tools/kit.ts` | How a read and a change are built: questions, validation, confirmation, audit |
| `owner-tools/catalog.ts` | The 14 areas and the everyday functions offered first |
| `owner-tools/drafts.ts` | Unfinished requests |
| `owner-tools/students.ts` | Students, joining requests, plans and subscriptions |
| `owner-tools/money.ts` | Dues, billing months, fee reminders, guests, the AaharVatika invoice |
| `owner-tools/menu.ts` | Menus, closures, weekly offs, meal names, skipped meals |
| `owner-tools/operations.ts` | Stock, kitchen, shortages, deliveries, staff |
| `owner-tools/overview.ts` | Announcements, notifications, reports, activity, settings, dashboard links |
| `owner-tools/receipts.ts` | Bills by photo |
| `owner-operations.ts` | The earlier functions, and the one place a confirmed change is run |

**To add a feature:** write a `read` or `write` in the matching file, list its name in `catalog.ts`, and for a change add
its kind to `OWNER_ACTION_PERMISSION` and to the database check `whatsapp_owner_actions_chk`. Tests fail if one is missing.

Rules that hold for every function:

- The mess comes from our record of the number written to, plus the sender's live membership. No function accepts a mess,
  person id or phone number from the model; the gate refuses to start if one declares it.
- The model only picks a function and copies words and numbers. It never sees a record, a result or a phone number, and
  every sentence the messwala reads is written by the server.
- A change is never made by the first message. The server says what will happen and waits for `YES <code>` (or the
  Confirm button). One code works once, for 10 minutes, for that person and that mess.
- "Done" is said only after the service has succeeded.

## 2. Coverage

**Chat**: done fully in the conversation. **Link**: the assistant sends the dashboard page, and the messwala signs in as
usual. **Chat + link**: the common part is in chat. "Tested" means with the real services and database, a scripted model
and a mock WhatsApp: nothing has been tried on a live number.

| Application feature | Existing backend operation | WhatsApp interaction | Required response | Status |
|---|---|---|---|---|
| **A. Overview** | | | | |
| Today's meals and counts | `today.service` | "How is today going?", `TODAY` | Meals, collected, remaining | Chat, tested |
| Dashboard alerts | `notification.service` | "Any notifications?", "mark them read" | Unread list | Chat, tested |
| **B. Students** | | | | |
| List, search, details | `student.service` list, get | "Students without a plan", "Show Ravi" | List or one record | Chat, tested |
| Add a student | `student.service` enroll, `subscription.service` create | "Add a student" → name → number → plan | Summary, YES, result | Chat, tested |
| Rename, deactivate, reactivate, wrong number | `student.service` | "Ravi has left" | Summary, YES, result | Chat, tested |
| Joining requests | `join.service` | "Who wants to join?", "Approve Kiran" | List; YES, result | Chat, tested |
| Joining link | `join.service` link | "Send the joining link" | Link, or that it is off | Chat; switching it on or renewing it: link |
| Import from a file | `student-import` | "Import my students" | Page link | Link |
| Delivery address, WhatsApp invite and opt-out of one student | `delivery.service`, `whatsapp.service` | "Change Ravi's address" | Page link | Link (the address is shown in chat) |
| **C. Meals and menus** | | | | |
| Menu of any day | `published-menu.service` | "Monday's menu" | Dishes per meal | Chat, tested |
| Set or remove one meal's menu | `menu-day.service`, `publication.service` | "Tomorrow lunch is poha" | Summary, YES, result | Chat, tested |
| Publish or withdraw days | `publication.service` | "Publish the menu till Sunday" | Counts, YES, result | Chat, tested |
| Weekly templates, menu history, meal alternatives | `template.service`, `meal-request.service` | "Edit my weekly menu" | Page link | Link |
| Meal names and timings | `meal-type.service` | "Add evening snacks", "Dinner 8 to 10" | Summary, YES, result | Chat, tested; order and restoring: link |
| Close a meal or a day, reopen, weekly off | `closure.service` | "Close tomorrow for Diwali" | Summary, YES, result | Chat, tested |
| Food feedback, wall QR code | `student-page` | "What do students say about the food?", "QR for the wall" | Average and comments; link | Chat, tested |
| Student meal requests | `meal-request.service` | "Any meal requests?" | List; YES, result | Chat, tested |
| **D. Attendance and collection** | | | | |
| Who collected, who has not | `meals.service`, `announcement.service` preview | "Who has not eaten lunch?" | Names and counts | Chat, tested |
| One student's meals | `meals.service` | "Ravi's attendance" | Month summary | Chat, tested |
| Cancel a wrong collection | `meals.service` void | "Cancel Ravi's lunch" | Summary, YES, result | Chat, tested |
| Scan a pass | `meals.service` collect | None | None | Not offered: needs the counter's camera |
| **E. Billing and payments** | | | | |
| Dues, payments, one student's account | `ledger.service` | "Who owes money?" | Amounts | Chat, tested |
| Record a payment | `ledger.service` recordPayment | "Ravi paid 500 cash" | Amount, method, dues; YES | Chat, tested |
| Plans: list, assign, change, end, renewals | `catalogue.service`, `subscription.service` | "Put Ravi on full tiffin" | Price and date, YES | Chat, tested |
| Skip a student's meal | `adjustment.service` | "Ravi skips lunch tomorrow" | Summary, YES | Chat, tested; extra meals, portions and late skips: link |
| Fee reminders | `fee-reminders.service` | "Remind everyone who owes" | Count and total, YES | Chat, tested |
| Refund, reverse a payment, adjustment | `ledger.service` | "Refund Ravi" | Page link | Link |
| Open or close a billing month | `cycle.service` | "Close December" | State and page link | Link (the state is shown in chat) |
| Create plans, prices, items, policy | `catalogue.service` | "Raise the price" | Page link | Link |
| AaharVatika invoice | `platform-billing.service` | "What do I owe AaharVatika?" | Amount | Chat, tested; paying: link |
| **F. Guests** | | | | |
| Register, serve, cancel, list, revenue, prices | `guest-meals.service` | "Add guest Mr Joshi for lunch" | Price, YES, result | Chat, tested |
| Guest payment | `guest-meals.service` recordPayment | "Joshi paid 80" → method | Summary, YES | Chat, tested; cancelling a payment: link |
| **G. Expenses** | | | | |
| Record, change, delete, report | `expense.service` | "450 on vegetables" | Summary, YES | Chat, tested |
| Bill by photo | `expense.service` scan, create | Send a photo | What was read; unsure values are asked; YES | Chat, tested with a scripted reader |
| Items, GST details, moving items to stock | `expense.service` | "Edit the items" | Page link | Link |
| **H. Inventory** | | | | |
| Levels, low stock, expiry, history | `inventory.service` | "What is low?" | List | Chat, tested |
| Arrived, bought, used, wasted, counted, new item, warning level | `inventory.service` | "Bought 25 kg rice for 1500 from Shah" | Summary, YES | Chat, tested |
| Clear an expired batch, archive an item | `inventory.service` | "Clear the old batch" | Page link | Link |
| Suppliers | Free text on purchases and expenses | In the purchase | Shown in history | Chat. The app has no supplier records |
| **I. Kitchen** | | | | |
| Cooking status, quantities | `today.service` | "Is lunch ready?" | Status and plates | Chat, tested; changing it stays with the kitchen |
| Shortages and reports | `shortage.service`, `shortage-report.service` | "Tell students dal is over" | Who is told, YES | Chat, tested |
| **J. Deliveries** | | | | |
| Trips, partners, create, cancel, complete, confirm | `delivery.service` | "Trip for Rider: lunch, everyone" | Stops, YES | Chat, tested |
| Live map, tracking links, reopening a trip | `delivery.service` | "Where is Rider?" | Page link | Link |
| **K. Staff** | | | | |
| List, attendance, history | `attendance.service`, `mess.service` | "Who is in today?" | List | Chat, tested |
| Mark attendance, remove, bring back | `attendance.service`, `mess.service` | "Kitchen was absent" | Summary, YES | Chat, tested |
| Invite staff | `staff-invitation.service` | "Invite a cook" | Page link | Link: the invitation is a private link |
| **L. Reports** | | | | |
| Monthly, any period, activity | `analytics.service`, `activity.service` | "1 to 15 January" | Totals and change | Chat, tested |
| Charts, CSV, PDF | `analytics.service`, `reports` | "Send the CSV" | Page link | Link |
| **M. Messages** | | | | |
| Announcement to students | `announcement.service` | "Tell everyone water is off till 5" | Exact text, count, YES | Chat, tested |
| Past announcements, delivery state | `announcement.service`, `whatsapp.service` | "Did my message go?" | Delivered, failed | Chat, tested |
| Received messages | `inbox.service` | "Who wrote to us?" | Last message per person | Chat, tested; the app cannot answer them either |
| **N. Settings** | | | | |
| Name, city, timings, closures | `mess.service`, `meal-type.service` | "Our city is Pune" | Summary, YES | Chat, tested |
| UPI IDs | `upi.service` | "Which UPI?" | Partly hidden IDs | Chat (read); changing: link |
| Connect, replace or disconnect WhatsApp | `connection.service` | "Is WhatsApp working?" | Status | Chat (read); changing: link |

## 3. What it needs to run

1. **Migration first.** Apply `20270111090000_whatsapp_messwala_os` **before** deploying this code: the code reads the new
   columns on every free-text message. `20270110090000_whatsapp_chat_inbox` and
   `20270112090000_student_meal_page` must be applied as well.
2. `AI_AGENT_ENABLED=true` and `GEMINI_API_KEY`. Without them only the short commands work.
3. The **AI assistant switch** of each mess (dashboard, WhatsApp). It is off for a new mess and goes off when the number
   is disconnected.
4. The messwala's own phone linked once: dashboard, WhatsApp, "Your WhatsApp assistant": make a code, then send it to the mess's number. Until then that phone
   gets no answer, on purpose: saying why would tell a stranger the number exists.
5. `APP_BASE_URL`, for links. Without it the page is only named.
6. `WHATSAPP_TEMPLATE_ANNOUNCEMENT` and `WHATSAPP_TEMPLATE_FEE_REMINDER`, once approved by Meta. Without them only students
   who wrote in the last 24 hours get the message.
7. `EXPENSE_AI_VISION=true` (optional) for better bill reading. It sends the photo to Google.

## 4. Limits

- Per messwala: 15 messages a minute, 300 a day, 1.5 million model tokens a day. The others share the earlier limits.
- One change at a time. A new request replaces the one waiting.
- Voice notes, stickers and PDF bills are not read.
- Answers are in English. Requests may be in other languages as far as the model understands them.
- A sum of six or more digits without ₹, "rs" or commas is hidden like a phone number, and is then asked for again.
- If the model is slow or down, the message is tried three times, then the messwala is told. Short commands still work.
