# Architecture

This document will describe how Aaharvatika is built: the monorepo layout, the modular
monolith backend, the single multi-dashboard frontend, authentication and role-based
access, and multi-tenant data isolation.

_Status: in progress. Sections are added as decisions are made._

---

## Repository and workspaces

_Decided 2026-11-30._

Aaharvatika is **one Git repository** and **one npm-workspaces monorepo**:

- one root `package.json` (workspace list, engines, cross-workspace scripts — no app dependencies),
- one root `package-lock.json`,
- one root `node_modules`.

| Workspace | Folder | Role |
|---|---|---|
| `@aaharvatika/shared` | `shared/` | Contracts used by backend **and** frontend |
| `@aaharvatika/backend` | `backend/` | Express API, modular monolith |
| `@aaharvatika/frontend` | `frontend/` | React app with all four dashboards |

`shared` is listed first in the root `workspaces` array, so `npm run build --workspaces`
always builds it before the apps that import it.

### Rules

1. **Dependencies live in the workspace that uses them.** Install with
   `npm install <pkg> -w @aaharvatika/<workspace>` from the root. The root `package.json`
   only gets a dependency if a tool genuinely serves the whole repository.
2. **Feature naming is mirrored.** A feature named `x` uses the same name everywhere:
   `backend/src/modules/x/`, `frontend/src/features/x/`, `shared/src/contracts/x/`.
   Frontend and shared folders are created **when the feature is implemented**, not in advance.
3. **Pages vs features (frontend).** `frontend/src/pages/<role>/` holds route-level screens for a
   role; `frontend/src/features/<x>/` holds that feature's API calls, hooks and components.
   Pages compose features.
4. **`shared` holds contracts only:** Zod schemas and inferred types for API requests and
   responses, enums, and permission keys. **Never** business rules, secrets, Prisma/database
   types, or Node-only code — everything in `shared` can end up in the browser bundle.
5. **The backend is the authority.** Sharing a Zod schema gives the frontend the same validation
   for user feedback; the backend always re-validates and re-authorizes every request.

### TypeScript

- `tsconfig.base.json` (root) holds the strict compiler settings; each workspace's
  `tsconfig.json` extends it and adds only its own paths, `types` and output options.
- TypeScript **6.0.x** is used (pinned `~6.0.3`). TypeScript 7 is not used yet because it ships
  no JavaScript compiler API, and `typescript-eslint` supports only `<6.1`.
- Backend and shared are native **ES modules** (`"type": "module"`, `module: nodenext`):
  relative imports use the `.js` extension (e.g. `import { createApp } from "./app.js"`).
- `shared` compiles to `shared/dist` (JavaScript + `.d.ts`); other workspaces import the built
  output through the workspace link. Build `shared` first (`npm run typecheck` and
  `npm run build` at the root already do this).

---

## Backend foundation

_Decided 2026-11-30 (Phase 1)._

### Composition

`src/server.ts` is the only file that reads configuration and creates real resources:

```
server.ts ─ loadEnv() ──► createLogger() ──► createPrismaClient() ──► createDatabaseHealthCheck()
                                    └──────────────────────────────► createApp({ logger, checkDatabase })
```

`createApp` receives its dependencies instead of importing them, so tests build the app with
fakes or a test database and nothing is read from the environment at import time.

### Request pipeline (`src/app.ts`)

| Order | Middleware | Purpose |
|---|---|---|
| 1 | `requestLogger` (pino-http) | Assigns a request ID (reuses a safe incoming `X-Request-Id`, otherwise a UUID), echoes it in the `X-Request-Id` response header, logs one JSON line per request |
| 2 | `helmet` | Security response headers |
| 3 | `express.json({ limit: "100kb" })` | JSON body parsing with a size limit |
| 4 | Module routers under `/api/v1/<module>` | e.g. `/api/v1/health` |
| 5 | `notFoundHandler` | Unmatched route → 404 |
| 6 | `errorHandler` | The only place errors become HTTP responses |

### Errors

- Throw `AppError(status, code, message, details?)` for expected client errors. For invalid
  request input, convert the Zod error: `throw AppError.validation(result.error)` → 400 with
  field paths and rule messages (never submitted values).
- Anything else is a bug: the client gets `500 INTERNAL_ERROR "Something went wrong"`; the real
  error is logged with the request ID. This deliberately includes a raw `ZodError` — one that
  was not converted comes from internal data, not from the client.
- Every error response has the same shape — see [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

### Configuration

- `src/config/env.ts` validates all variables with Zod at startup; the process exits with a list
  of problems (never the values) if anything is wrong.
- `backend/.env` is loaded with Node's built-in `process.loadEnvFile` (no `dotenv`). Real
  environment variables take precedence.

### Logging

- Structured JSON (pino), one object per line, ISO timestamps.
- Never logged: query strings, `Authorization`, `Cookie`, `Set-Cookie`, and fields named
  `password`, `passwordHash`, `token`, `accessToken`, `refreshToken`, `otp`, `databaseUrl`
  (redacted at the top level and up to two objects deep — `SENSITIVE_KEYS` in
  `src/config/logger.ts`). Deeper nesting is not covered: never log whole request bodies or
  user records; log only the fields you need.
- `/api/v1/health/live` is not logged (probe noise).

### Database

- Prisma 7 with the `pg` driver adapter; one client per process; pool of 10 with a 5 s
  connection timeout (pg's default is to wait forever).
- `prisma`, `@prisma/client` and `@prisma/adapter-pg` are pinned to the **same exact version**
  and must always be upgraded together. `pg` is not declared directly: it is a regular
  dependency of `@prisma/adapter-pg` and our code never imports it. Declare it only if code
  starts importing `pg`.
- Migrations use `MIGRATION_DATABASE_URL` when set (privileged owner role), otherwise
  `DATABASE_URL`. See [DATABASE.md → Database roles](DATABASE.md#database-roles).
- `prisma.config.ts` holds the connection settings (Prisma 7 no longer reads them from the schema).
- The generated client (`src/generated/prisma`) is git-ignored and regenerated by `build`,
  `typecheck` and `test`. `build` empties `dist/` first so deleted source files cannot leave
  stale compiled code behind.
- The readiness check is flood-protected: concurrent requests share one in-flight
  `SELECT 1` and the result is reused for 1 s, so the public `/ready` endpoint can never use
  more than one pooled connection.

### Shutdown

`SIGTERM`/`SIGINT` → stop accepting connections → finish in-flight requests → disconnect
Prisma → exit 0. Forced exit after 10 s. Unhandled rejections and uncaught exceptions are logged
as `fatal` and trigger the same shutdown with exit code 1.

### Tests

| Folder | Scope | Database |
|---|---|---|
| `tests/unit/` | Pure logic and single middleware (env parsing, error mapping, health check) | none |
| `tests/integration/` | Full app over HTTP (supertest); real PostgreSQL via Prisma; the real `server.ts` process (startup, bad config, port conflict, SIGTERM) | `TEST_DATABASE_URL`, name must end in `_test` |

Integration tests **fail** (they do not skip) if `TEST_DATABASE_URL` is missing. Only
`TEST_DATABASE_URL` is read from `backend/.env`; the development `DATABASE_URL` is never loaded
into the test process.

---

## Dependency overrides

Root `package.json` → `overrides`. Each entry is temporary and must have a removal condition.

| Override | Why | Scope | Remove when |
|---|---|---|---|
| `@prisma/config` → `effect@3.22.1` | `@prisma/config@7.10.1` pins `effect@3.20.0`, affected by [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) (ReDoS, fixed in 3.22.1). `npm audit fix --force` would instead downgrade Prisma to 6.x. Prisma's own 8.0 release candidate already depends on `effect@3.22.1`. Exposure was low: `@prisma/config` only parses our own `prisma.config.ts` at CLI time | Only `effect` as used by `@prisma/config` | The Prisma version we upgrade to depends on `effect >= 3.22.1` |

**Removal procedure** (when upgrading Prisma):

```bash
npm view @prisma/config@<new-version> dependencies.effect   # must be >= 3.22.1
# delete the entry from root package.json "overrides", then:
npm install -w @aaharvatika/backend prisma@<new-version> @prisma/client@<new-version> @prisma/adapter-pg@<new-version> --save-exact
npm ls effect          # must NOT say "overridden"
npm audit              # must report 0 vulnerabilities
npm test
```
