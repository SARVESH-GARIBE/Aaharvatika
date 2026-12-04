# Aaharvatika

A mess management platform connecting **Messwalas** (mess owners), **Kitchen Staff** and **Students**.

Messwalas use the Messwala Panel and kitchen staff use the Kitchen Staff Interface. Students use
WhatsApp; there is no Student dashboard.

> **Status:** Backend foundation, identity, tenancy and Student Management (API and Messwala Panel screens). The Kitchen Staff Interface and other business features are not started.

## Repository layout

| Path        | Workspace               | Purpose                                                                |
|-------------|-------------------------|------------------------------------------------------------------------|
| `shared/`   | `@aaharvatika/shared`   | API contracts used by both apps: Zod schemas, types, enums, permission keys |
| `backend/`  | `@aaharvatika/backend`  | One Express + TypeScript API (modular monolith) with Prisma/PostgreSQL |
| `frontend/` | `@aaharvatika/frontend` | One React + TypeScript + Vite app: Messwala Panel (sign-in, students) and Kitchen Staff Interface (not started) |
| `docs/`     | —                       | Product, architecture, database and API documentation                  |

This is a single **npm workspaces** monorepo: one root `package.json`, one `package-lock.json`
and one `node_modules`. Each workspace declares its own dependencies. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the workspace rules.

## Tech stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, React Router, TanStack Query
- **Backend:** Node.js, Express, TypeScript, REST, Zod
- **Database:** PostgreSQL, Prisma ORM

## Prerequisites

- Node.js 22 (>= 22.12)
- npm >= 10
- PostgreSQL (running locally)

## Getting started

1. Set up PostgreSQL once per machine: [docs/DATABASE.md → Local setup](docs/DATABASE.md#local-setup-fedora-postgresql-from-dnf).
2. Create `backend/.env` from `backend/.env.example` and fill in the database password.
3. Install and run:

```bash
npm ci                 # install all workspaces from the lockfile (run at the repo root)
npm run typecheck      # type-check every workspace
npm test               # unit + integration tests (integration uses aaharvatika_test)
npm run build          # build shared → backend → frontend (in that order)
npm run dev -w @aaharvatika/backend   # backend with auto-reload (http://localhost:4000)
npm run dev -w @aaharvatika/frontend  # Messwala Panel (http://localhost:5173, proxies /api to the backend)
```

Check it: `curl http://localhost:4000/api/v1/health/ready` → `{"status":"ok","checks":{"database":"up"}}`.

Add a dependency to the workspace that uses it, from the repo root:

```bash
npm install <package> -w @aaharvatika/backend
npm install -D <package> -w @aaharvatika/frontend
```

The frontend needs the backend running: it reaches it through the Vite proxy so that the session cookie
works. Its tests need no backend or database (`npm test -w @aaharvatika/frontend`). Sign in with an
account that is a messwala of an active mess.

## Documentation

- [Product Requirements](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
