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
