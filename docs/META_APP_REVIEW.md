# Meta App Review pack: AaharVatika WhatsApp

For the people filling in Meta's App Review and Tech Provider forms. **No permission has been requested or approved by this
document, and nothing here may be submitted as "approved".** The company details come from the product owner and must match the
Certificate of Incorporation: **BLUENEURON TECHNOLOGIES PRIVATE LIMITED**, Camp Road, Nar Kasat, Badnera, Amravati,
Maharashtra 444701, India. Contact: aaharvatika.official@gmail.com (confirm before submitting).

## 1. What the product is, in two sentences

AaharVatika is software for independent Indian messes (food services that feed students). Each mess owner (the "Messwala") connects
**their own** WhatsApp Business number, and their students, kitchen staff and delivery partners use WhatsApp with that number
for meal passes, menus, dues, attendance and delivery updates. There is no shared AaharVatika number.

## 2. Permission: `whatsapp_business_management`

**Why we need it**
- **Embedded Signup:** a Messwala authorises their own WhatsApp Business Account from our dashboard. We then read that account's phone
  numbers (`GET <waba>/phone_numbers`) to confirm the number they chose belongs to the account they authorised.
- **Webhook subscription:** we subscribe our app to that account (`POST <waba>/subscribed_apps`) so their number's messages reach us, and
  remove the subscription (`DELETE <waba>/subscribed_apps`) when they disconnect.
- **Number registration:** we register the chosen number for the Cloud API.
- **Templates:** we submit message templates to that account (`POST <waba>/message_templates`) and read their approval status through
  the template-status webhook, so a Messwala knows which notices can be sent outside the 24-hour window.
- **Health checks:** we read the number's display name and status to warn the Messwala when the connection needs attention.

**Data used:** WhatsApp Business Account ID, phone-number ID, displayed number, verified name, template names and status, and the
access token issued for that account. **Not used:** any other business assets, other accounts, or personal profiles.

**Benefit to the user:** a mess owner connects in minutes, without a developer, and keeps control of their own number and account.

## 3. Permission: `whatsapp_business_messaging`

**Why we need it**
- **Send** through each Messwala's own number (`POST <phone-number-id>/messages`): replies to students' commands (meal pass, menu, timings,
  dues, plan), meal-collection confirmations, shortage notices and announcements, staff and delivery-partner replies, and delivery
  updates. Messages outside the 24-hour customer-service window use approved templates only.
- **Receive** their messages and delivery/read receipts through the webhook, to process commands such as JOIN, STOP, MENU, DUES, LINK and
  HELP and to show delivery status.
- Opt-in and opt-out: a student joins by sending a one-time code; **STOP** ends messaging immediately.

**Data used:** the sender's phone number, the type of request and its outcome, receipt status, and message delivery metadata. We keep a
one-way hash of the sender number and **do not store the text of incoming messages** in the message record; the optional AI assistant keeps
its conversation for 30 days when a mess turns it on. Message content is shown to staff only as the product's own answers.

**Benefit to the user:** students have nothing to install; staff and delivery partners get what they need in an app they already use.

## 4. Embedded Signup walkthrough (what a reviewer will see)

1. Sign in at https://aaharvatika-frontend.vercel.app with the Messwala test account.
2. Open the mess, then **WhatsApp** in the sidebar.
3. Choose **Connect**. Meta's Embedded Signup opens in a popup; sign in, select or create a WhatsApp Business Account, choose or add a
   number and verify it.
4. The page shows the connected number, the verified name and a healthy status. The browser never receives an access token.
5. Create a student invite code (Students, then the student, then WhatsApp invite). From the student's phone send `JOIN <code>` to the mess's
   connected number. The reply arrives **from that number**.
6. Send `MENU`, then `STOP` from the student's phone.
7. From the Messwala's own phone, link the assistant (WhatsApp page, **Create link code**, send `LINK <code>`) and send `HELP`.
8. Back on the WhatsApp page, choose **Disconnect**. The status changes to disconnected and replies stop.

## 5. Instructions to paste for Meta reviewers

> AaharVatika lets each mess owner connect their own WhatsApp Business number. Sign in with the test Messwala account below, open
> the mess's WhatsApp page and choose Connect to run Embedded Signup with your own test WhatsApp Business Account. Then follow the
> numbered steps in our walkthrough to send JOIN, MENU and STOP from a student phone and see each reply arrive from the connected
> number. Disconnect from the same page to see messaging stop. Our policies are at /privacy, /terms and /data-deletion on the site.

Test account and data (to be created by the company **in the review environment**, not in production customer data):
- One Messwala account, one mess with a published menu, and one or two student records using reviewer-controlled phone numbers.
- Share credentials with Meta only through the App Review form, never in a repository or document.
- The app must be in a state reviewers can use (Meta decides the exact requirements; check their current review guide).

## 6. Screen-recording checklist

- [ ] Start signed out; show the URL and the Privacy Policy, Terms and Data deletion links.
- [ ] Sign in as the Messwala; open WhatsApp; run Embedded Signup end to end with the reviewer's account.
- [ ] Show the connected number and verified name; show that no token appears anywhere.
- [ ] Student phone: `JOIN <code>`, confirmation arrives from the mess's number; `MENU`; `DUES`.
- [ ] `STOP` and show that messages stop.
- [ ] Messwala phone: `LINK <code>` then `HELP`; show a reply.
- [ ] Show a template-based notice and say why a template is used outside the 24-hour window.
- [ ] Disconnect on the WhatsApp page; show that further messages are not sent.
- [ ] Read the deletion page and say how a deletion request is made.
- [ ] Keep any real phone numbers and names out of frame or masked.

## 7. Before you submit (blocking items, owned by people)

- Business Verification, the Tech Provider steps, and the app in Live mode (Meta-side).
- Policy, Terms and Data Deletion URLs set in the app settings, **after** the frontend containing them is deployed.
- Fill the bracketed placeholders in the three pages (see `docs/META_TECH_PROVIDER_READINESS.md`) and get them legally reviewed.
- Production callback configured with the `messages` field; verify one real inbound and one real outbound message there first.
- Approved templates for every business-initiated message that is shown in the recording.
- Apply the two pending migrations to production before deploying the backend.
