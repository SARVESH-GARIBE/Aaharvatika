# Interface languages

English (`en`), Marathi (`mr`), Hindi (`hi`). No library: `index.tsx` is a small provider and `useT()`.

- **Add a string:** add the key to `en.ts`, then to `mr.ts` and `hi.ts` (a missing key is a compile error). Use `{name}` markers for values.
- **Use it:** `const t = useT(); t("nav.students")`. Missing or empty entries fall back to English.
- **Whose language:** the signed-in person's own (`users.language`, `PUT /auth/language`). Only `MesswalaLayout` mounts the provider, so the kitchen, students, sign-in and public pages stay English.
- **Not translated on purpose:** WhatsApp message and template text, and anything the server sends as a message (its error texts are English).

## Glossary (keep one word per thing)

| English | मराठी | हिन्दी |
| --- | --- | --- |
| student | विद्यार्थी | विद्यार्थी |
| mess | मेस | मेस |
| fee (owed) | फी / थकित फी | फीस / बकाया फीस |
| bill | बिल | बिल |
| menu | मेनू | मेनू |
| attendance | हजेरी | हाज़िरी |
| notification | सूचना | सूचना |
| reminder message | स्मरणसंदेश | याद दिलाने वाला संदेश |
| sign out | बाहर पडा | बाहर निकलें |
