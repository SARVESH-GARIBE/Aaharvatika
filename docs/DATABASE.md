# Database

This document will describe the PostgreSQL data model managed through Prisma: entities,
relationships, keys, constraints, indexes, tenant-scoped data, and the migration process.

_Status: in progress. No application tables exist yet (models start in Phase 2)._

---

## Conventions

| Topic | Rule |
|---|---|
| Engine | PostgreSQL 18 |
| Access | Prisma 7 (`backend/prisma/schema.prisma`) through the `@prisma/adapter-pg` driver |
| Schema changes | Only through Prisma migrations (`npm run db:migrate -w @aaharvatika/backend`), never by hand |
| Roles | See [Database roles](#database-roles). The app never connects as a superuser |
| Databases (local) | `aaharvatika_dev` (development), `aaharvatika_test` (integration tests only — name must end in `_test`) |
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
```

The default privileges above also cover Prisma's migration-history table, which would let the
app role delete or alter migration records (tested: deleting them makes the next deploy re-run
old migrations and fail). Prisma creates that table only once, so this single `REVOKE` is
permanent; later migrations still deploy, and new tables remain usable by the app role.
