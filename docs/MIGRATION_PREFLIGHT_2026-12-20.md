# Production migration preflight (2026-12-20)

State: production Neon has 22 migrations; the deployed code (`production-deployment`, `53343b5`) needs 29.
Nothing below has been applied to Neon.

## 1. Checksum mismatches (4)

`20261211090000_mess_city`, `20261211120000_assistant_usage`, `20261211130000_staff_attendance`,
`20261211140000_email_verification`.

Each stored checksum equals the SHA-256 of the committed file with CRLF line endings. Each file has one committed
version. The SQL is identical; only line endings differ (applied 2026-12-18 from a checkout with Windows endings).

- The Neon catalog (columns, constraints, indexes, triggers, function bodies, enums: 1304 entries) matches a local
  database built from the 22 applied files with no differences.
- Leave the records as they are. Do not run `migrate resolve` for them.
- Never run `prisma migrate dev` or `migrate reset` against Neon: a mismatch can make `dev` offer a reset.
- `migrate deploy` is expected to proceed despite them. Not yet demonstrated: confirm in step 4 of the branch test.
- Optional prevention: a `.gitattributes` with `*.sql text eol=lf`.

## 2. Pending migrations

| Migration | Creates | Touches existing objects | Depends on | Data risk |
|---|---|---|---|---|
| `20261214120000_expenses` | 2 enums; `expense_receipts`, `expenses`, `expense_lines`, `expense_revisions`; indexes; checks; 2 functions, 3 triggers | Foreign keys to `messes`, `users`, `stock_movements` | existing tables only | None: new, empty tables |
| `20261214150000_inventory_batches` | 1 enum; `inventory_batches`; indexes; checks; 1 function, 1 trigger | Foreign keys to `messes`, `users`, `inventory_items`, `stock_movements` | inventory (applied) | None |
| `20261216120000_razorpay` | 1 enum; `razorpay_orders`, `razorpay_payments`; indexes; checks | Foreign keys to `messes`, `users`, `mess_members`, `payments` | billing (applied) | None. Payments stay off unless configured |
| `20261216150000_upi_payments` | `mess_upi_settings`, `student_bill_links` | Foreign keys to `messes`, `users`, `mess_members` | existing tables only | None |
| `20261216180000_upi_encryption` | 4 columns, 1 check, 1 function, 1 trigger on `mess_upi_settings` | None (table is new in the previous file) | previous file | None: table is empty |
| `20261216210000_upi_accounts` | Renames `mess_upi_settings` to `mess_upi_accounts`, new key and columns, one `UPDATE` | None (same new table) | previous two files | None: the `UPDATE` affects 0 rows. Runs in `BEGIN…COMMIT` |
| `20261221090000_whatsapp_connections` | `whatsapp_connections`; partial unique indexes; check | Adds nullable `whatsapp_inbound.mess_id`; foreign keys to `messes`, `users` | WhatsApp (applied) | None: no rewrite; 0 rows in `whatsapp_inbound` today |

Order is the filename order. Foreign keys take a brief lock on the referenced table; data volume is very small.
Do not assume a file that fails partway is rolled back: stop, inspect, and use the backup branch.
The running code works before, during (apart from the features already failing) and after; no redeploy is needed.

Local rehearsal (PostgreSQL 18.6; Neon is 18.7): 22 files, a seeded `whatsapp_inbound` row, then the 7 files with
`psql`. All applied, the row survived with `mess_id` null, and `prisma migrate diff` against the deployed schema found
no difference. This did not exercise `prisma migrate deploy` or real production rows.

### Failing Render jobs (seen in production logs, 2026-12-20)

| Job | Missing table | Error | Created by |
|---|---|---|---|
| Expiry alerts (`alertExpiringBatches`) | `inventory_batches` | `42P01` | `20261214150000_inventory_batches` |
| Receipt cleanup (`purgeAbandonedReceipts`) | `expense_receipts` | `P2021` | `20261214120000_expenses` |

Reproduced locally on the 22-migration schema with the same two errors; after the 7 files both jobs complete (0 rows).
The jobs run 15 seconds after start and then hourly.

## 3. App-role permissions

Neon default privileges (schema `public`, objects created by `neondb_owner`): `aaharvatika_app` gets
`SELECT, INSERT, UPDATE, DELETE` on tables and `USAGE, SELECT` on sequences. So the new tables are usable if, and only
if, `neondb_owner` applies the migrations. Verified in the rehearsal for all 10 new tables.

**Existing gap:** `aaharvatika_app` has all four privileges on all 55 existing tables, including
`_prisma_migrations`, `audit_logs` and the ledger tables. The revokes in `docs/DATABASE.md` were never run on Neon.
Triggers still refuse most changes; the second layer is missing. Not a blocker. To harden later (test on a branch
first), run the `DATABASE.md` statements, plus for the new tables:

```sql
REVOKE UPDATE, DELETE ON TABLE public.expense_revisions FROM aaharvatika_app;
REVOKE DELETE ON TABLE public.expenses, public.inventory_batches FROM aaharvatika_app;
```

Unknown: which role Render's `DATABASE_URL` uses. Check the user name in the Render dashboard. The local
`backend/.env` uses `neondb_owner`.

## 4. Render environment variables

Render could not be read. "Set" below is inferred from how the live service behaves.

| Variable | State | Needed for |
|---|---|---|
| `DATABASE_URL` | Set (health check passes) | everything |
| `WHATSAPP_PROVIDER=meta` | Set (webhook route answers) | WhatsApp |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Set (the server would not start without them) | webhook |
| `WHATSAPP_TOKEN_KEYS` | **Unknown; required for the test number** | stored tokens; without it nothing is sent |
| `WHATSAPP_APP_ID`, `WHATSAPP_ES_CONFIG_ID` | Unknown | only the dashboard Connect button |
| `UPI_ENCRYPTION_KEYS` | Unknown | saving UPI IDs |
| `REQUIRE_EMAIL_VERIFICATION` | Not `true` (`/auth/config`) | — |
| Razorpay variables | Off (webhook route absent) | — |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Ignored by the new code | nothing |

`WHATSAPP_TOKEN_KEYS` format: `1:<base64 of 32 random bytes>`, generated with `echo "1:$(openssl rand -base64 32)"`.
Use the identical value wherever `whatsapp:connect` runs. Keep a safe copy: losing it means reconnecting.

## 5. Isolated Neon branch test

A branch holds real production data: keep it private and delete it afterwards.

1. In Neon, create `backup-before-29` from production. Keep it.
2. Create `preflight` from production. Keep its **direct** connection string in a shell variable only; do not edit
   `backend/.env`.
3. Guard: stop unless the host differs from the production host.
4. From `backend/`, with `DATABASE_URL` and `MIGRATION_DATABASE_URL` set to the branch:
   `npx prisma migrate status` (expect 7 pending), `npx prisma migrate deploy`, `status` again (29 of 29), then
   `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` (expect no difference).
5. Check row counts are unchanged (users 3, messes 2) and `aaharvatika_app` can read the 10 new tables.
6. Run the backend locally against the branch: sign in, open inventory, expenses, UPI settings and WhatsApp. About 15
   seconds after start the log must show no `Expiry alert check failed` or `Receipt cleanup failed`, and no `42P01` or
   `P2021`. Before step 6, `select to_regclass('public.inventory_batches'), to_regclass('public.expense_receipts');`
   must return both names.
7. Run `whatsapp:connect` against the branch with the test number's token. This really subscribes the Meta app to the
   test account, and a running sender really sends: use only your own phone as recipient.
8. Delete `preflight`.

Pass: all of 4–7 succeed. Only then ask for approval to run `migrate deploy` on production.

## 6. After production migration

1. Incoming WhatsApp stops failing. The test number is still ignored until it is connected.
2. Set `WHATSAPP_TOKEN_KEYS` on Render (this restarts the service).
3. Run `whatsapp:connect` against production (writes one connection and one audit entry).
4. Check the Render log after the next hourly run: no `42P01` / `P2021` from either job.
5. Send a test message. Meta may redeliver messages that failed earlier; expect possible replies to old ones.
