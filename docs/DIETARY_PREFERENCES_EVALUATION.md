# Persistent dietary preferences: evaluation

Status: **not built.** Nothing about diet is stored today, beyond the wording of a meal request a student has
confirmed and the assistant's 30-day conversation history.

## What it would give

A student who is vegetarian, Jain, or avoids an ingredient would not have to repeat it, and the kitchen could see it
beside approved changes.

## Why it needs care

- Diet can reveal religion (Jain, halal) or health (diabetes, allergy, pregnancy). People reasonably treat that as
  sensitive. India's Digital Personal Data Protection Act 2023 is built on notice and consent that can be withdrawn;
  get legal advice before storing anything about health or religion.
- An allergy on file can look like a safety promise. A shared mess kitchen cannot guarantee allergen-free food.

## Recommendation

Build it later as its own feature, limited to fixed, low-risk choices, and only if messes ask for it.

1. **Student-controlled.** Off by default. Set by an explicit command and a confirmation, never inferred from chat or
   from earlier requests, and never set by the messwala on the student's behalf.
2. **Fixed list.** For example: vegetarian, eggetarian, non-vegetarian, Jain (no onion or garlic). No free text, so no
   medical details end up stored.
3. **Allergies and medical needs excluded** from the first version. The reply should say to tell the mess directly.
4. **Visible and removable.** The student can see it and delete it at any time over WhatsApp. It is deleted on STOP,
   wrong number and removal from the mess.
5. **Least exposure.** The kitchen sees it only for students due that meal. It is not sent to the language model
   unless needed to answer the student, and not copied into audit entries or logs.
6. **Stated purpose** at the moment of opting in: what is stored, who sees it, how to remove it.

## Decision needed before building

Whether messes want it at all, and whether to include anything beyond the fixed food-style choices.
