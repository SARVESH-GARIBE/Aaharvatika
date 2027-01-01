# WhatsApp message templates

Audit of the code on `feature/whatsapp-first-phase1`, 20 December 2026. Nothing was changed in Meta, and no template
has been checked against a live account.

## When a template is needed

WhatsApp delivers free-form text only within 24 hours of the person's last message to that number. Outside that
window a business-initiated message needs an approved template. Without one the message is marked
`TEMPLATE_REQUIRED` and is not retried. Replies to a person's own message never need a template.

Each mess sends from its own number, so **each mess's WhatsApp Business Account needs its own approved copy** of each
template. The names and the language are set once for the whole server, so every account must use the same ones.

## Supported by the code today (3)

Category `UTILITY`, body only. Language: the value of `WHATSAPP_TEMPLATE_LANGUAGE` (default `en`).

| Server setting | Body | Variables |
| --- | --- | --- |
| `WHATSAPP_TEMPLATE_COLLECTION_CONFIRMED` | `Hello from {{1}}: your {{2}} for {{3}} was collected at {{4}}. Thank you.` | mess, meal, date, time |
| `WHATSAPP_TEMPLATE_SHORTAGE_NOTICE` | `Notice from {{1}}: {{2}} on {{3}} has run short ({{4}}). If you have not collected your meal yet, please check with the mess.` | mess, meal, date, items |
| `WHATSAPP_TEMPLATE_ANNOUNCEMENT` | `Notice from {{1}}: {{2}} Please contact the mess if you have any questions.` | mess, the messwala's message |
| `WHATSAPP_TEMPLATE_TIFFIN_ARRIVED` (added January 2027) | `Your tiffin has arrived from {{1}} ({{2}}). Confirm it, change your next meal or give feedback on your page: {{3}} This link is only for you and works for 24 hours.` | mess, meal, the student's private link |

The setting holds the template's name, for example `shortage_notice_v1`. The body and variable order must match
exactly.

- **Automatic submission is incomplete.** Connecting a number submits only the collection, shortage and tiffin templates. A
  number that is already connected does not get the tiffin template by itself: create it by hand. The
  announcement template must be created by hand in WhatsApp Manager. A failed submission is silently ignored, so check
  each template's status there.
- **The announcement template may be refused.** Most of its text is one free-form variable. Meta may reject that, or
  classify it as marketing. This is a judgement from the wording, not a tested result.

## Needed but not supported by the code (3)

Creating these in Meta has no effect until the code can send them. The wording is a proposal.

| Message | When it can fall outside the window | Proposed body | Variables |
| --- | --- | --- | --- |
| Join approved (welcome) | The messwala approves more than 24 hours after the student's request | `Welcome to {{1}}. Your WhatsApp is now connected to this mess. Reply HELP to see what you can ask, or STOP to stop messages.` | mess |
| Answer to a meal request | The messwala decides a special request late | `Notice from {{1}}: your meal request for {{2}} on {{3}} was {{4}}. Please contact the mess if you have any questions.` | mess, meal, date, approved / not approved |
| Shortage alert to the owner | The owner has not messaged their own mess number in 24 hours, which is the usual case | `A shortage was reported at {{1}}: {{2}}. Open the Shortages page in your dashboard to review it.` | mess, what ran short |

The owner alert matters most: without a template it will normally not be delivered on WhatsApp. It still appears in
the dashboard.

## No template needed

Meal passes, "no pass" answers, menu, timing, dues, payment history, plan and help replies, assistant replies and
confirmation questions are all answers to a message the person has just sent.

## Steps before going live

1. Create the three supported templates in each mess's WhatsApp Business Account and wait for approval.
2. Set the three server settings and `WHATSAPP_TEMPLATE_LANGUAGE` to match what was approved.
3. Check current rules on category, variables and length in
   [Meta's template documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview).
