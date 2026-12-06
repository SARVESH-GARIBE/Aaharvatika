# Database

This document will describe the PostgreSQL data model managed through Prisma: entities,
relationships, keys, constraints, indexes, tenant-scoped data, and the migration process.

_Status: in progress. Phase 2 tables: `users`, `sessions`, `messes`, `mess_members`, `audit_logs`. Step 7: `meal_passes`, `meal_collections`, `meal_collection_voids`._

## Tables (Phase 2)

| Table | Purpose | Key constraints |
|---|---|---|
| `users` | One identity per person | `email` UNIQUE (staff), `phone` UNIQUE (students) and unchangeable once set (trigger); CHECKs: email or phone present; a password requires an email; email lower-case; phone E.164; name not blank |
| `sessions` | Dashboard sessions | `token_hash` UNIQUE; FK `user_id` ON DELETE CASCADE; CHECK `expires_at > created_at` |
| `messes` | Tenants | CHECK name not blank; `status` `PENDING/ACTIVE/SUSPENDED` |
| `mess_members` | Role of a user in a mess | `role` `MESSWALA/KITCHEN_STAFF/STUDENT`; partial UNIQUE (`mess_id`, `user_id`) WHERE `wrong_number_at` IS NULL; partial UNIQUE `mess_members_one_active_kitchen` (`user_id`) WHERE role is `KITCHEN_STAFF`, active and not a wrong number — one kitchen per account (Step 7, `*_kitchen_single_membership`); CHECK a student has a `display_name`; `wrong_number_at` (student only; implies deactivated and unconfirmed; row frozen); `replaces_member_id` UNIQUE self-FK to a wrong-number row of the same mess; triggers forbid changing `mess_id`, `user_id` or the link; `whatsapp_confirmed_at` (student opt-in, null = no access); `deactivated_at` (null = active); trigger forbids DELETE; deferred trigger keeps at least one active `MESSWALA`; FKs ON DELETE RESTRICT |
| `audit_logs` | Security audit trail | Append-only trigger rejects UPDATE and DELETE |

All ids are UUIDv7, timestamps `timestamptz(3)`, names snake_case. Hand-written CHECKs, triggers
and the partial index are in `backend/prisma/migrations/*_identity_and_tenancy/migration.sql`.
Prisma cannot declare these, and `migrate diff` does not report them: keep them when changing
`mess_members` or `users`. Because the index is partial, look a membership up with
`findFirst({ where: { messId, userId, wrongNumberAt: null } })`.

## Meal passes and collections (Step 7 · M2)

Migration `*_meal_collection`. Every table is tenant-scoped: each foreign key to another tenant row is
composite (`mess_id`, `id`), so a pass, collection or void can never point into another mess.

| Table | Purpose | Key constraints |
|---|---|---|
| `meal_passes` | One-meal QR pass for one student | `token_hash` CHAR(64) lower-case hex, UNIQUE (the token itself is never stored); CHECK `valid_until > valid_from`; partial UNIQUE `meal_passes_one_live` (`mess_id`, `member_id`, `date`, `meal_type_id`) WHERE not revoked (a used pass stays live until a reissue revokes it); partial index `meal_passes_retention` (`valid_until`) WHERE unused |
| `meal_collections` | One served meal (append-only) | UNIQUE (`mess_id`, `member_id`, `date`, `meal_type_id`, `attempt`); UNIQUE (`mess_id`, `pass_id`) — a pass serves at most one meal; CHECK `attempt >= 1`; FK to the pass and to the exact `published_meals` version served |
| `meal_collection_voids` | Messwala void of a collection (append-only) | UNIQUE (`mess_id`, `collection_id`) — one void per collection; CHECK reason 3–300 characters |

`mess_members.whatsapp_opted_out_at` (nullable) was added in the same migration.

**Database rules (triggers), independent of the application:**

| Rule | Enforced by |
|---|---|
| A pass's `issued_at` is the database clock; a new pass cannot be inserted already revoked or used | `meal_passes_before_insert` |
| A pass can change in only two ways, each once: `revoked_at` null → set, `used_at` null → set. Nothing else (token, student, meal, window) can be changed | `meal_passes_before_change` |
| A pass is **deleted only by retention**: never while unused-and-valid, never once used, never while any collection (active or voided) refers to it, and only 90 days after it stopped being valid (`LEAST(revoked_at, valid_until)`, judged by `clock_timestamp()`). Otherwise `MEAL_PASS_RETAINED` | `meal_passes_before_change` + the `ON DELETE RESTRICT` FK from `meal_collections` |
| A collection needs a pass of the same student, date and meal that is neither revoked nor used; the pass is locked and marked used in the same statement | `meal_collections_before_insert` |
| Attempt *n* > 1 is allowed only when attempt *n* − 1 exists and has been voided (one active collection per student and meal; recollection only after a void) | `meal_collections_before_insert` |
| The collection's published meal is the `PUBLISHED` version for that date and meal; the member is a `STUDENT` | `meal_collections_before_insert` |
| Collections and voids are never updated or deleted | `*_append_only` (`menu_history_block_modification`) |

**Validity window.** The pass stores `valid_from` / `valid_until` = [service start − 30 min, service end + 30 min)
of the window in force when it was issued. The **stored window is authoritative** at scan time. Passes are
issued only once that window has opened; the meal is then already locked, and the existing
`meal_service_windows` trigger refuses any window change that would affect a locked meal
(`SERVICE_WINDOW_EFFECTIVE_DATE`). So a stored window cannot disagree with the live one.

**Retention (approved, D17).** `purgeExpiredPasses` (`backend/src/modules/meals/retention.ts`,
`npm run meal:retention -w @aaharvatika/backend`, meant to run once a day) deletes, in batches of 500 with
`FOR UPDATE SKIP LOCKED`, exactly the passes the trigger allows, and writes one `meal_pass.purged` audit entry
per mess and batch with the count. Collections, voids and audit entries are kept for ever.

### Migration history note

The `identity_and_tenancy` migration was **regenerated** during review (roles changed from
OWNER/MANAGER/KITCHEN_STAFF). This was safe only because the first version was never committed,
pushed or applied outside throwaway test databases. **Once a migration is committed, never edit
or replace it — add a new migration.** A database that somehow has the first version applied
must be recreated (`prisma migrate reset`, development only).

## Test database safety

Integration tests apply migrations, create and drop objects, and **erase every table**. They run
only on a database that passes all of these; otherwise they stop before changing anything:

| Check | Requirement |
|---|---|
| URL (before connecting) | Host is exactly `127.0.0.1`, `localhost` or `[::1]`; port and user stated; one database ending in `_test`; no query parameters except `application_name` and `sslmode=disable` |
| Environment | `NODE_ENV` is not `production` |
| Server (read-only query) | The server's own address is loopback, so a tunnel or proxy to elsewhere is refused |
| Marker | The database is commented `aaharvatika:disposable-test-database` |

Neon and every other hosted database are therefore rejected, whatever they are called. To use an
existing local test database, mark it once (only if you are happy for it to be erased):

```bash
sudo -u postgres psql -c "COMMENT ON DATABASE aaharvatika_test IS 'aaharvatika:disposable-test-database'"
```

A server reached through a container port mapping reports a non-loopback address and is refused.

## Development seed

```bash
# backend/.env must contain SEED_USER_PASSWORD (min 10 characters)
npm run db:migrate -w @aaharvatika/backend    # local database; for a hosted one use db:deploy
ALLOW_SEED=true npm run db:seed -w @aaharvatika/backend
```

| Identity | Annapurna Mess | Bhojan Mess |
|---|---|---|
| `messwala@aaharvatika.test` | MESSWALA | MESSWALA |
| `messwala2@aaharvatika.test` | — | MESSWALA |
| `kitchen@aaharvatika.test` | KITCHEN_STAFF | — |
| `+12025550101` (student, no password) | STUDENT | STUDENT |
| `+12025550102` (student, no password) | STUDENT | — |

Seeded messes are `ACTIVE`. The seed runs only when **all three** are true
(`backend/prisma/seed-guard.ts`); anything else is refused before it connects:

| Requirement | Detail |
|---|---|
| `NODE_ENV` is not `production` | Checked first; `ALLOW_SEED` cannot override it |
| `ALLOW_SEED` is exactly `true` | Missing, empty, `false`, `TRUE`, `1`, `yes` or padded values are refused |
| Database name is allowed | Exactly `aaharvatika` (the hosted development database) or ending in `_dev` |

Keep `ALLOW_SEED` **unset**: type it in front of the one command that should seed. Do not put it
in `backend/.env` or in a hosting platform's variables, where it would stay switched on.

> **Production must set `NODE_ENV=production`, and the seed must never be given a production
> connection string.** The production setup below also names its database `aaharvatika`, so with
> `ALLOW_SEED=true` and another `NODE_ENV` the guard cannot tell it apart.

The seed contains no password of its own and is idempotent (safe to run repeatedly).
Integration tests never use the seed: they start from empty tables (`TRUNCATE` before each test)
on `aaharvatika_test`, which the test setup migrates with `prisma migrate deploy`.

---

## Conventions

| Topic | Rule |
|---|---|
| Engine | PostgreSQL 18 |
| Access | Prisma 7 (`backend/prisma/schema.prisma`) through the `@prisma/adapter-pg` driver |
| Schema changes | Only through Prisma migrations (`npm run db:migrate -w @aaharvatika/backend`), never by hand |
| Roles | See [Database roles](#database-roles). The app never connects as a superuser |
| Databases (local) | `aaharvatika_dev` (development), `aaharvatika_test` (integration tests only — see [Test database safety](#test-database-safety)) |
| Session time zone | `UTC` for app roles. Business dates in IST are computed in application code |
| Generated client | `backend/src/generated/prisma` — generated, git-ignored; run `npm run db:generate -w @aaharvatika/backend` |

---

## Database roles

| Environment | Role | Used by | Privileges |
|---|---|---|---|
| Local development | `aaharvatika` | app, tests and migrations | Owns `aaharvatika_dev` and `aaharvatika_test`. `CREATEDB` (local only — see below). Not superuser, cannot create roles |
| Production | `aaharvatika_owner` | `prisma migrate deploy` only (`MIGRATION_DATABASE_URL`) | Owns the database and schema (DDL). **No** `CREATEDB`, not superuser |
| Production | `aaharvatika_app` | the running API (`DATABASE_URL`) | `CONNECT`; `SELECT, INSERT, UPDATE, DELETE` on tables and `USAGE, SELECT` on sequences. **Cannot** create, alter or drop anything |

**Why `CREATEDB` locally:** `prisma migrate dev` creates and drops a temporary *shadow database*
to detect schema drift. Production runs only `prisma migrate deploy`, which needs no shadow
database — so no production role gets `CREATEDB`.

---

## Local setup (Fedora, PostgreSQL from `dnf`)

Run **once per machine**. These commands need administrator rights. Verified facts for this
setup (Fedora 44): service `postgresql.service`, data directory `/var/lib/pgsql/data`
(from the unit's `PGDATA`), cluster created by `postgresql-setup` with `--auth=ident` — so both
Unix-socket (`local`) and TCP (`host`) lines use `ident`. On a Unix socket, PostgreSQL treats
`ident` as `peer` (OS user = DB user), which is why `sudo -u postgres psql` works.

### 1. Allow password logins over local TCP

Prisma connects over TCP, which `ident` rejects. Switch only the two local TCP lines for
`all`/`all` to `scram-sha-256`. Each step prints what it sees — **stop if the output differs
from the expected text**.

```bash
# a) Ask PostgreSQL where its config file is (do not assume the path)
HBA=$(sudo -u postgres psql -Atc 'SHOW hba_file'); echo "$HBA"
#    expected: /var/lib/pgsql/data/pg_hba.conf

# b) Review the current rules before changing anything
sudo grep -nE '^\s*(local|host)' "$HBA"
#    expected to include:
#      host    all   all   127.0.0.1/32   ident
#      host    all   all   ::1/128        ident

# c) New passwords must be stored as SCRAM
sudo -u postgres psql -Atc 'SHOW password_encryption'
#    expected: scram-sha-256

# d) Back up, then change only those two lines
sudo cp -p "$HBA" "$HBA.bak.$(date +%Y%m%d%H%M%S)"
sudo sed -i -E 's/^(host\s+all\s+all\s+(127\.0\.0\.1\/32|::1\/128)\s+)ident\s*$/\1scram-sha-256/' "$HBA"
sudo grep -nE '^\s*host\s+all\s+all' "$HBA"
#    expected: both lines now end in scram-sha-256

# e) Check the file parses BEFORE applying it (must print no rows)
sudo -u postgres psql -Atc "SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL"

# f) Apply without restarting
sudo systemctl reload postgresql
```

To undo: copy the `.bak.*` file back over `$HBA` and run `sudo systemctl reload postgresql`.

### 2. Create the role and databases

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE aaharvatika WITH LOGIN NOSUPERUSER NOCREATEROLE NOREPLICATION CREATEDB;
ALTER ROLE aaharvatika SET timezone = 'UTC';

CREATE DATABASE aaharvatika_dev  OWNER aaharvatika ENCODING 'UTF8' TEMPLATE template0;
CREATE DATABASE aaharvatika_test OWNER aaharvatika ENCODING 'UTF8' TEMPLATE template0;

REVOKE CONNECT ON DATABASE aaharvatika_dev  FROM PUBLIC;
REVOKE CONNECT ON DATABASE aaharvatika_test FROM PUBLIC;

-- Tests ERASE this database; they refuse any database without this mark.
COMMENT ON DATABASE aaharvatika_test IS 'aaharvatika:disposable-test-database';
SQL
```

### 3. Set the role's password

Generate a password with no special characters (so it needs no URL-encoding), then set it.
`\password` asks for it twice and never shows it on screen or stores it in shell history.

```bash
openssl rand -hex 24          # copy the output
sudo -u postgres psql -c '\password aaharvatika'
```

### 4. Configure the backend

```bash
cp backend/.env.example backend/.env
chmod 600 backend/.env
```

Edit `backend/.env` and replace both `CHANGE_ME` values with the password.

### 5. Verify

```bash
# Password login over TCP works; role is not a superuser; session time zone is UTC
psql "postgresql://aaharvatika@127.0.0.1:5432/aaharvatika_dev" -c "select current_user, current_database(), (select rolsuper from pg_roles where rolname = current_user) as superuser, current_setting('TimeZone') as tz"

# Application check
npm test                                  # unit + integration tests (uses aaharvatika_test)
npm run dev -w @aaharvatika/backend       # then: curl http://localhost:4000/api/v1/health/ready
```

`/api/v1/health/ready` must return `{"status":"ok","checks":{"database":"up"}}`.

---

## Production role setup (reference)

Run by an administrator on the production server, adapted to the hosting provider (managed
PostgreSQL services may restrict some statements). Passwords are set separately with `\password`.

```sql
CREATE ROLE aaharvatika_owner WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE aaharvatika_app   WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE aaharvatika_owner SET timezone = 'UTC';
ALTER ROLE aaharvatika_app   SET timezone = 'UTC';

CREATE DATABASE aaharvatika OWNER aaharvatika_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE CONNECT ON DATABASE aaharvatika FROM PUBLIC;
GRANT  CONNECT ON DATABASE aaharvatika TO aaharvatika_app;

\connect aaharvatika
-- PostgreSQL 15+: the public schema is owned by the database owner and PUBLIC cannot create in it.
GRANT USAGE ON SCHEMA public TO aaharvatika_app;
-- Every table/sequence the owner creates later (via migrations) is automatically usable by the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE aaharvatika_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aaharvatika_app;
ALTER DEFAULT PRIVILEGES FOR ROLE aaharvatika_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO aaharvatika_app;
```

Then: `MIGRATION_DATABASE_URL` → `aaharvatika_owner` (used only by `npm run db:deploy`),
`DATABASE_URL` → `aaharvatika_app` (used by the running API).

**After the first `npm run db:deploy`, run once as `aaharvatika_owner`:**

```sql
REVOKE ALL ON TABLE public._prisma_migrations FROM aaharvatika_app;
-- Audit log: the app may only add and read entries (second layer behind the append-only trigger).
REVOKE UPDATE, DELETE ON TABLE public.audit_logs FROM aaharvatika_app;
-- Memberships are deactivated, never deleted.
REVOKE DELETE ON TABLE public.mess_members FROM aaharvatika_app;
```

**After deploying `*_menu_management` and `*_meal_collection`, run once as `aaharvatika_owner`:**

```sql
-- Menu history and meal collections are append-only (second layer behind the *_append_only triggers).
REVOKE UPDATE, DELETE ON TABLE
  public.menu_publications, public.published_meals, public.published_meal_items, public.meal_service_windows,
  public.meal_collections, public.meal_collection_voids
FROM aaharvatika_app;
-- Belt and braces: TRUNCATE skips row triggers. The default privileges above never grant it, so this is a no-op
-- unless someone granted it by hand.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM aaharvatika_app;
```

`meal_passes` keeps `UPDATE` and `DELETE` for the app role: revoking and using a pass are updates, and the
retention job deletes. Both are limited by the `meal_passes_before_change` trigger, which applies to every
role. These revokes do not change application behaviour (the triggers already refuse the same statements).

| Table | App role (`aaharvatika_app`) |
|---|---|
| `meal_passes` | `SELECT, INSERT, UPDATE, DELETE`, all trigger-limited |
| `meal_collections`, `meal_collection_voids` | `SELECT, INSERT` |
| `audit_logs` | `SELECT, INSERT` |

**What the database cannot stop:** the table owner (`aaharvatika_owner`) or a superuser can disable triggers
or drop constraints. Keep the owner credentials for migrations only, out of the running API and out of
everyday use.

The default privileges above also cover Prisma's migration-history table, which would let the
app role delete or alter migration records (tested: deleting them makes the next deploy re-run
old migrations and fail). Prisma creates that table only once, so this single `REVOKE` is
permanent; later migrations still deploy, and new tables remain usable by the app role.
