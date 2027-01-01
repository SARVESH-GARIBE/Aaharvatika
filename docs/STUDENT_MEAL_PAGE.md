# The student's page: wall QR code and tiffin messages

Two ways for a student to reach the same page, where they see their meals, customize them and give feedback. Tested
against a disposable database with a mock WhatsApp provider. Nothing has been tried on a live WhatsApp number.

## 1. How a student gets there

| | Dine-in | Tiffin |
| --- | --- | --- |
| Starts with | The QR code on the mess's wall, the same for everyone | The delivery partner marks the tiffin delivered |
| Student gets | The sign-in page, naming the mess, with a button that opens its WhatsApp with LOGIN typed | A WhatsApp message with a private link |
| Signing in | Once per phone, with the WhatsApp code; then until the session ends | The link signs in by itself |
| Address | `/student?mess=<mess id>` | `/student/open#<secret>` |

**The private link** is made when the message is sent. Only its hash is stored. It works for 24 hours, as often as the
student opens it, and ends at once with STOP, a wrong number, or leaving the mess. Anyone holding it can act as that
student, so the message asks them not to forward it. It never signs in a person who also works at a mess: they use the code.

**The message** goes once per delivery, only to a student who accepted WhatsApp messages. It is dropped if it could not be
sent within three hours, or if the student has already confirmed the delivery.

## 2. What the student can do

| | Cost | Accepted |
| --- | --- | --- |
| Swap a dish (the messwala's *pre-approved options*) | Free | At once, until the cutoff. One per meal; daily limits are kept |
| Add an extra (the messwala's *portion items*, such as Roti) | The item's price, shown first, on the monthly bill | At once, until the cutoff |
| Write a request ("less spicy") | Free | Only when the messwala approves |
| Cancel a change | Takes the charge off | Until the cutoff; a request still waiting, at any time |
| Rate a meal, 1 to 5, with a comment | | From the start of the meal, or its delivery, to the end of the next day |
| Confirm the tiffin | | Once it is marked delivered |

- The cutoff is the billing policy's skip cutoff, counted back from the start of the meal. Without billing it is the start
  of the meal, and no extras are offered because nothing could be charged.
- An extra is recorded at once, but like every meal adjustment it reaches the student's account when the messwala **closes
  the billing month**. Until then "To pay" does not include it.
- Changes are for today and tomorrow, for meals the student is down for. A delivered or collected meal cannot be changed.
- If a price changes after the student saw it, the extra is refused, not charged at the new price.
- Skipping a meal on WhatsApp also cancels the extras the student added to it.

## 3. What the messwala and the kitchen see

- **Dashboard, Students, Student page**: the QR code to print, and the feedback.
- **Dashboard, Meal requests**: swaps, extras and written requests. A written request and a rating of 1 or 2 also raise a
  notification.
- **WhatsApp**: "any meal requests?", "what do students say about the food?", "QR for the wall".
- **Kitchen**: accepted changes for today and tomorrow, without prices or feedback.

## 4. Where the code is

`backend/src/modules/student-page/` holds the page, feedback and private links. Changes go through
`meal-requests/meal-request.service.ts`, and charges through `billing/adjustment.service.ts`, the same service as the
dashboard. Web: `frontend/src/features/student-page/` and `pages/student/`.

## 5. What it needs to run

1. Apply `20270112090000_student_meal_page` **before** deploying this code.
2. `APP_BASE_URL`: without it the arrival message has no link.
3. `WHATSAPP_TEMPLATE_TIFFIN_ARRIVED`, approved by Meta for each mess's account (see `WHATSAPP_TEMPLATES.md`). Without it
   the message reaches only students who wrote to the mess in the last 24 hours.
4. In each mess: a connected WhatsApp number, pre-approved options, portion items with prices, and published menus.
5. For tiffin: a delivery trip with a partner who marks each stop delivered.
