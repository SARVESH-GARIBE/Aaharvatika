# Feature 02 — Menu Management

|                          |                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------- |
| **Status**         | Specification — not implemented                                                 |
| **Interface**      | Messwala Panel (manage) · read-only published menu for kitchen staff             |
| **Backend module** | `backend/src/modules/menus` (new)                                                |
| **Shared contract**| `shared/src/contracts/menu/menu.contract.ts` (new)                               |
| **Frontend**       | `frontend/src/features/menus/`, `frontend/src/pages/messwala/` (new)             |
| **Depends on**     | Identity and tenancy (Phase 2), Student Management conventions, audit log        |
| **Last updated**   | 2026-12-03 (revision 4: separate kitchen routes, shortage-workflow boundary) |

> **Two ideas run through the whole design.**
>
> 1. ***What is planned* is editable, *what was published* is not.** Templates and per-day
>    overrides are working copies. Publishing copies the result into an immutable, versioned
>    snapshot. Everything downstream (kitchen, dashboard, future meal operations, future WhatsApp
>    messages) reads snapshots only.
> 2. ***A meal's menu is final 30 minutes before its service starts.*** Until that **lock instant**
>    the messwala may edit, replace, withdraw and republish freely. At the lock instant and from then
>    on, nothing about that meal's published menu can change: no edit, republish, withdrawal, late
>    first publication or correction, ever. Everyone who reads it afterwards, kitchen staff, students
>    (later, through WhatsApp) and operations, reads the same thing.

### How this document maps to the request

| Requested item                                        | Section |
| ----------------------------------------------------- | ------- |
| 1. Data model and relationships                       | 3       |
| 2. API endpoints and contracts                        | 6       |
| 3. Authorization and tenant isolation                 | 7       |
| 4. Template-to-daily-menu resolution                  | 4       |
| 5. Publishing, versioning, history                    | 5.4 – 5.7 |
| 6. Validation and conflict handling                   | 8       |
| 7. Audit events                                       | 9       |
| 8. Frontend screens and workflows                     | 10      |
| 9. Testing strategy                                   | 11      |
| 10. Migration and compatibility                       | 12      |
| Service start/end times per mess and meal             | 5.1     |
| 30-minute lock and concurrency at the boundary        | 5.2, 5.3, 5.8 |
| Kitchen staff published-menu routes (separate family) | 5.7, 6.1, 7 |
| Boundary with future Meal Operations / WhatsApp QR / shortages | 13 |
| Decisions made and decisions still open               | 17      |

---

## 1. Scope

### 1.1 In scope

- Per-mess **meal types**, three by default (**Breakfast, Lunch, Dinner**), configurable. Any other
  meal (for example "Evening snacks") is created by the messwala as a custom type; none is a default.
- Per-meal **service windows** (start and end time of day) in the mess's business time zone.
- Reusable **weekly templates** (Monday–Sunday × meal type).
- **Daily overrides** that win over the template for one date and one meal type.
- Meals with **multiple food items**, each with a description and an optional note, plus an optional meal-level note.
- **Preview**, then **publish** for one date or a date range, as **immutable versioned snapshots**.
- **Permanent lock** of a meal's published menu **30 minutes before its service starts**.
- Republishing (before the lock), overlapping ranges, withdrawal (before the lock), and full version history.
- **Two separate read-only published-menu route families**: one under the mess for messwalas, one under `/api/v1/kitchen` for kitchen staff. Both call the same read function and return the same allow-listed shape.
- A **closure lookup port** (owned by the future Holidays feature) so holidays and closed days are respected.

### 1.2 Out of scope (explicit)

Meal skips, payments, inventory, WhatsApp integration, student meal preferences, student dashboards,
subscriptions, meal counts, **Meal Operations (prepared portions, collection, shortages, actual-served
records) and QR collection**. Nothing here may add a student login or dashboard, and this feature adds
**no** collection, QR or shortage tables, endpoints, permissions or dependencies. It only has to stay
**compatible** with them (section 13).

### 1.3 Vocabulary

| Term               | Meaning                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Meal type          | A named service of the day, per mess (Breakfast, Lunch, …). Never deleted, only archived.     |
| Service window     | The time of day a meal type is served: start and end, as wall-clock times in `Mess.timeZone`. |
| Lock instant       | **`service start − 30 minutes`** (the constant `LOCK_LEAD`). From this instant the meal's menu is permanently immutable. |
| Phase              | Where one meal on one date stands in time: `OPEN`, `LOCKED`, `IN_SERVICE`, `ENDED` (5.2).      |
| Template           | A named weekly plan: for each weekday and meal type, the items served. Mutable.               |
| Override           | A mutable per-date, per-meal-type replacement of the template (content, or "not served").     |
| Resolved menu      | What a date would be, computed from template + overrides. Computed, never stored as such.     |
| Published meal version | An immutable snapshot of **one meal on one date**. Versions count up per (mess, date, meal type). |
| Current version    | The highest version for a (mess, date, meal type). If it is `WITHDRAWN`, that meal has no published menu. |
| Publication        | One publish or withdraw operation, covering a date range; owns the versions it created.       |
| Business date      | Today in the mess's time zone, derived on the server from the database clock.                 |

---

## 2. Product behaviour

### 2.1 Roles

| Role            | Can                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `MESSWALA`      | Everything: meal types, service windows, templates, overrides, preview, publish, withdraw, history, and the published-menu reads under `/messes/:messId` |
| `KITCHEN_STAFF` | **Read published menus and their service status only**, through the separate `/api/v1/kitchen/published-menus` routes (5.7). No drafts, templates, overrides, previews, meal-type or window configuration, history or unpublished data, and no `/messes/:messId/…` menu route at all |
| `STUDENT`       | Nothing. No login, no dashboard. Future WhatsApp reads through a server-side function, not a route |

This also settles the standing rule that *kitchen-staff permissions are defined per feature before
implementation*: for menus, kitchen staff get exactly `menus:view`, which opens only the two kitchen
published-menu routes (5.7).

### 2.2 Main workflows (messwala)

1. **Set up meal types and service windows.** Breakfast, Lunch and Dinner exist from the start;
   rename, reorder, add (up to 12 active), archive. Each meal type needs a service window before
   anything of that type can be published. A mess that is still `PENDING` can do all of this.
2. **Build a weekly template.** A grid of 7 weekdays × meal types; each cell holds items. Several
   templates may exist; one may be the mess default.
3. **Publish a range.** Choose dates and a template → **preview** (per date and meal: new, unchanged,
   changed, empty, closed, locked, no window) → **publish**. Atomic.
4. **Adjust one day.** Open the date; each meal shows where it comes from (Template, Override,
   Published) and when its edits close. Edit, mark "not served", or revert to the template; preview;
   republish. The meal gets version *n + 1*; version *n* is kept.
5. **Change the template later.** Nothing published changes.
6. **The lock instant passes.** 30 minutes before the meal's service starts, its published menu becomes
   permanently immutable. There is no way back and no exception route.
7. **Review history.** For any date and meal: every version, who published it, when, and what changed.
8. **Withdraw** (before the lock instant only): a new `WITHDRAWN` version; nothing is deleted.

### 2.3 Behaviour rules in one place

| Situation                                              | Result                                                                                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Template edited after publishing                       | Published versions untouched. Only a later publish uses the new template                 |
| Publishing identical content again                     | No new version (`UNCHANGED`)                                                             |
| Publishing changed content, meal `OPEN`                | New version, old one kept                                                                |
| Meal not `OPEN` (at or after `service start − 30 min`) | **No edit, override, replacement, republish, first publish, withdrawal or correction.** Reported as `LOCKED`, never applied |
| Meal never published and its lock instant has passed   | Stays unpublished permanently                                                            |
| Meal type has no service window                        | Cannot be published (`NO_WINDOW`); previewing and drafting still work                    |
| Overlapping or repeated ranges                         | Decided **per date and meal**, independently (5.5)                                       |
| A date with an override and a template                 | Override wins for that meal type only                                                    |
| Override "not served" over a template meal             | That meal is omitted from the snapshot                                                   |
| Date before the business date                          | Cannot be published, changed or withdrawn                                                |
| Closed day (holiday, weekly off, emergency)            | Range publish **skips** it by default and **reports** it; the closure is never baked into a snapshot |
| Mess `PENDING`                                         | Setup allowed (reading and editing meal types, windows, templates, overrides, preview); **publishing is not** |
| Mess `SUSPENDED`                                       | Everything refused                                                                       |

---

## 3. Data model

Conventions follow the existing schema: UUIDv7 ids, snake_case, `timestamptz(3)`, `mess_id` on every
tenant-owned row, `ON DELETE RESTRICT`. Calendar facts (`date`) are SQL `DATE` with no time zone;
moments are `timestamptz`; times of day are `time`.

```
Mess ─┬─< MealType ─< MealServiceWindow (append-only, effective-dated)
      ├─< MenuTemplate ─< MenuTemplateMeal >── MealType
      ├─1 MenuSettings ── default_template_id
      ├─< MenuDayOverride >── MealType
      ├─< MenuPublication ─< PublishedMeal ─< PublishedMealItem      (PublishedMeal >── MealType)
      └─< AuditLog (existing)
```

### 3.1 Mutable working data

**`meal_types`**

| Column        | Type             | Notes                                                                                 |
| ------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `id`          | uuid PK          |                                                                                       |
| `mess_id`     | uuid FK          | `UNIQUE (mess_id, id)` — target of composite foreign keys (3.4)                       |
| `name`        | varchar(60)      | trimmed, not blank. Unique per mess, case-insensitive, among non-archived              |
| `default_key` | varchar(20) null | `BREAKFAST` · `LUNCH` · `DINNER` · null (custom); `CHECK` in that list. `UNIQUE (mess_id, default_key)` where not null. Survives renaming; gives future meal operations a stable meaning |
| `sort_order`  | int              | display order                                                                         |
| `archived_at` | timestamptz null | archived types keep their history and can be restored                                 |
| `created_at`, `updated_at` |     |                                                                                       |

**`menu_templates`** — `id`, `mess_id`, `name` varchar(80) (unique per mess among non-archived,
case-insensitive), `description` varchar(300) null, **`revision`** int (starts at 1, +1 on every
change: optimistic concurrency), `archived_at`, `created_at`, `updated_at`; `UNIQUE (mess_id, id)`.

**`menu_template_meals`** — one row per (template, weekday, meal type) that serves something.

| Column         | Type               | Notes                                                                          |
| -------------- | ------------------ | ------------------------------------------------------------------------------ |
| `id`           | uuid PK            |                                                                                |
| `mess_id`      | uuid               |                                                                                |
| `template_id`  | uuid               | composite FK `(mess_id, template_id)`                                          |
| `weekday`      | smallint           | ISO: 1 = Monday … 7 = Sunday; `CHECK 1..7`                                     |
| `meal_type_id` | uuid               | composite FK `(mess_id, meal_type_id)`                                         |
| `note`         | varchar(500) null  | meal-level note                                                                |
| `items`        | jsonb              | array of `{ name, description?, note? }`, 1–30 entries; `CHECK jsonb_typeof = 'array'` |

`UNIQUE (template_id, weekday, meal_type_id)`. **No row means nothing is planned** for that cell.

**`menu_settings`** — one row per mess: `mess_id` PK, `default_template_id` null (composite FK),
`updated_at`. A convenience for the publish dialog; never applied automatically.

**`menu_day_overrides`** — mutable, durable until cleared.

| Column         | Type               | Notes                                                                           |
| -------------- | ------------------ | ------------------------------------------------------------------------------- |
| `id`, `mess_id`| uuid               |                                                                                 |
| `date`         | DATE               |                                                                                 |
| `meal_type_id` | uuid               | composite FK                                                                    |
| `kind`         | enum               | `CONTENT` or `NOT_SERVED`                                                       |
| `note`, `items`| as above           | required for `CONTENT`; **must be null** for `NOT_SERVED` (`CHECK`)             |
| `updated_by`   | uuid FK users      |                                                                                 |
| `created_at`, `updated_at` |        |                                                                                 |

`UNIQUE (mess_id, date, meal_type_id)`; index `(mess_id, date)`. Overrides persist across
publications. Overrides of a meal that is no longer `OPEN` are **inert**: they cannot be set or
cleared (`MEAL_LOCKED`) and are ignored by preview and publish.

### 3.2 Service windows (append-only, effective-dated)

**`meal_service_windows`**

| Column           | Type          | Notes                                                                                   |
| ---------------- | ------------- | --------------------------------------------------------------------------------------- |
| `id`, `mess_id`  | uuid          | `UNIQUE (mess_id, id)`                                                                  |
| `meal_type_id`   | uuid          | composite FK                                                                            |
| `starts_at`      | time          | local wall-clock time in the mess's time zone, e.g. `12:00`                              |
| `ends_at`        | time          | local, `CHECK ends_at > starts_at` (**no overnight service**, decision #4)               |
| `effective_from` | DATE          | first date this window applies to                                                       |
| `created_by`, `created_at` |     | `created_at` orders changes that share an `effective_from`                              |

Rows are **never updated or deleted** (trigger). The window for a date `D` is the row with the
greatest `effective_from ≤ D` (ties: latest `created_at`). Index `(mess_id, meal_type_id, effective_from DESC, created_at DESC)`.
A meal type with no row for `D` has **no window** and cannot be published for `D`.

Why effective-dated and append-only: changing a meal's time must never reopen a meal whose menu is
already locked, and the window that applied to any past date must always be recoverable.

### 3.3 Immutable published data

**`menu_publications`** — one row per publish or withdraw operation.
`id`, `mess_id`, `kind` (`PUBLISH` | `WITHDRAW`), `from_date`, `to_date` (`CHECK from ≤ to`),
`template_id` null, `template_name` null (copied, so it survives archiving), `closed_days_policy`,
`change_note` varchar(300) null, `digest` char(64) (what was previewed), `created_count`,
`unchanged_count`, `skipped_count`, `published_by` uuid FK, `created_at`. `UNIQUE (mess_id, id)`.
The natural **event source** for a future "menu updated" message.

**`published_meals`** — one row per (mess, date, meal type, version). *This is the unit of
versioning, locking and history.*

| Column           | Type          | Notes                                                                                |
| ---------------- | ------------- | ------------------------------------------------------------------------------------ |
| `id`, `mess_id`  | uuid          | `UNIQUE (mess_id, id)`                                                               |
| `date`           | DATE          |                                                                                      |
| `meal_type_id`   | uuid          | composite FK, so a type with history can never be deleted                            |
| `version`        | int ≥ 1       | `UNIQUE (mess_id, date, meal_type_id, version)`; index `(mess_id, date, meal_type_id, version DESC)` |
| `previous_version` | int null    | the version this one replaced (null for the first)                                   |
| `state`          | enum          | `PUBLISHED` or `WITHDRAWN` (a withdrawn row has `item_count = 0` and no `source`, `CHECK`) |
| `source`         | enum null     | `TEMPLATE` · `OVERRIDE` · null when withdrawn                                        |
| `publication_id` | uuid          | composite FK                                                                         |
| `meal_type_name`, `meal_type_key`, `sort_order` | | **copies** taken at publish time                                          |
| `note`           | varchar(500) null |                                                                                  |
| `content_hash`   | char(64)      | SHA-256 of the canonical content (5.4)                                               |
| `item_count`     | int           | proves completeness (3.5)                                                            |
| `published_by`, `created_at` | | `created_at` *is* the published time (`clock_timestamp()`)                           |

**`published_meal_items`** — `id`, `mess_id`, `published_meal_id` (composite FK), `position` int,
`name` varchar(120), `description` varchar(500) null, `note` varchar(500) null.
`UNIQUE (published_meal_id, position)`.

Items are **rows with their own ids** in snapshots (unlike the JSON in working data) because later
features reference them: a student preference or a future shortage record must keep pointing at the
exact dish that was published. **Versioning per meal** (not per date) keeps those ids stable: a change
to Dinner never creates new rows for Lunch. Because a meal's final version is fixed at its lock
instant, **a meal's item ids are fixed for good from 30 minutes before service starts**.

### 3.4 Tenant isolation enforced by the database

Every child row carries `mess_id`, and every foreign key between menu tables is **composite**
`(mess_id, id)`. A template of mess B can never be linked to a meal type of mess A, even by a buggy
query or hand-written SQL. Application checks remain the first line; this is the second.

### 3.5 Immutability and timing enforced by the database

- Triggers on `published_meals`, `published_meal_items`, `menu_publications` and
  `meal_service_windows` **reject `UPDATE` and `DELETE`** (same pattern as `audit_logs`). In production
  the app role also loses `UPDATE, DELETE` on them (added to the post-deploy `REVOKE` list in `DATABASE.md`).
- **Nothing can be added to an old version.** A deferred constraint trigger checks at commit that the
  number of item rows equals the meal row's `item_count`.
- **Timing backstop.** A deferred constraint trigger on `published_meals`, evaluated **at commit** with
  `clock_timestamp()`, rejects the transaction unless **both** `clock_timestamp()` **and** the row's own
  `created_at` are **before the lock instant** of that meal. It applies to every insert, publish and
  withdrawal alike, because there is no other kind of insert. The lock instant comes from a single SQL
  function (5.1), so even a buggy service or a hand-written `INSERT` cannot publish into a locked meal.
- `content_hash` allows an integrity check at any time: recompute from the rows, compare.

### 3.6 Limits (enforced in the contract and, where cheap, by `CHECK`)

| Limit                              | Value        |
| ---------------------------------- | ------------ |
| Active meal types per mess         | 12           |
| Templates per mess (non-archived)  | 50           |
| Items per meal                     | 30           |
| Name / description / note lengths  | 120 / 500 / 500 (item); 500 (meal note); 300 (change note) |
| Days per preview or publish        | 62           |
| How far ahead a date may be        | 365 days from the business date |
| Lock lead (`LOCK_LEAD`)            | 30 minutes before service start; a constant, not configurable (decision #5) |

---

## 4. Template-to-daily-menu resolution

A **pure function** (no database, no clock), used by preview, publish, the day editor and the calendar,
so all of them always agree.

```
resolve(date, template | null, overrides[date], mealTypes[active], closure) → ResolvedDay

weekday = ISO weekday of `date`          // calendar arithmetic only: no time zone involved
for each ACTIVE meal type M, ordered by sort_order:
    o = overrides[date][M]
    if o exists:
        if o.kind = NOT_SERVED  → no meal for M           (source: OVERRIDE, served = false)
        else                    → meal from o             (source: OVERRIDE)
    else if template has a row (weekday, M):
        → meal from that row                              (source: TEMPLATE)
    else:
        → no meal for M
```

Rules that follow from it:

- **Granularity is one meal type on one date.** An override for Lunch never touches Dinner.
- **Overrides win even with no template.** `template = null` is valid.
- **Archived meal types are skipped**; their old snapshots keep their names. Overrides and template
  rows that refer to an archived type are ignored and reported as warnings.
- **Empty result is not publishable.** A meal that resolves to nothing is `EMPTY` and is skipped.
- **Resolution knows nothing about time.** Whether a resolved meal may be *published* is decided
  afterwards from its phase (5.2). A meal that is not `OPEN` is never re-resolved into a new version.
- The result carries **provenance per meal** (`TEMPLATE` / `OVERRIDE`) for the messwala's screens.

### 4.1 Holidays and closed days

Closures belong to the future **Holidays** feature, which **owns** the data. This feature depends only
on a **port**:

```ts
interface ClosureLookup {
  forDates(messId: string, dates: string[]): Promise<Map<string, Closure>>;
}
interface Closure { kind: "HOLIDAY" | "WEEKLY_OFF" | "EMERGENCY"; wholeDay: boolean; mealTypeIds?: string[]; reason?: string }
```

- Phase 4 ships a `NoClosures` implementation and a **fake provider in tests**; the real module plugs
  in later with no menu migration.
- **Range publish:** whole-day closed dates are **skipped by default and reported**, per meal, in the
  preview and in the result (`closedDays: "skip" | "include"`; `include` publishes on purpose).
  Meal-level closures only produce a warning.
- **Reads** attach the **live** closure for each date, because an emergency closure can be declared
  after publishing. The closure is **never** copied into a snapshot and never changes a published menu.
- Consumers (future meal counts, WhatsApp) must treat a closure as **overriding** a published menu.
- **Changed in Batch B (Closures and holidays):** the real lookup (`modules/closures`, SQL `mess_closed_meals`)
  replaces `NoClosures`. A closed meal — whole day **or** meal-level — is now always `CLOSED` and never
  published; `closedDays: "include"` no longer publishes closed days, and meal-level closures skip the meal
  instead of only warning.

---

## 5. Service windows, locking, publishing and versioning

### 5.1 Configuring service times

- **Where.** Messwala Panel → Menus → Meal types: each meal type row has *Service from / to*. Times
  are entered as wall-clock times (`12:00`–`14:30`) and interpreted in **`Mess.timeZone`** (an IANA
  zone fixed per mess; nothing uses the browser's or the server's zone).
- **One window per meal type, every weekday** (weekday-specific windows: decision #4).
  `ends_at > starts_at` on the same calendar day; overnight service is not supported.
- **Nothing is assumed.** No window is created by default or by the migration. A meal type without a
  window cannot be published (`NO_WINDOW` in preview, `409 SERVICE_WINDOW_MISSING` on publish). The
  form pre-fills typical times (07:30–09:30, 12:00–14:30, 19:00–21:30) as *suggestions only*; nothing is
  stored until the messwala saves.
- **Changes are effective-dated and append-only.** Saving writes a new row with an `effective_from`
  date `E`. The change is accepted only if, at the in-lock time `t` (5.3), **the meal of that type on
  `E` is still `OPEN` under the old window (if any) and would still be `OPEN` under the new one**, i.e.
  both lock instants are after `t`. Otherwise `409 SERVICE_WINDOW_EFFECTIVE_DATE`.
  Consequences: a window change can never reopen a locked meal, never lock a meal "by surprise", and the
  window that applied to every past date remains recoverable. Dates after `E` are later in time and
  therefore also still open.
- **Permission** `menus:manage` (messwala), allowed while the mess is `PENDING`. Audited
  (`meal_service_window.set`). Takes the mess lock.
- **Time conversion is one SQL function**, `meal_window(mess_id, meal_type_id, date) → (starts_at,
  ends_at)` as instants, computed as `date + local time AT TIME ZONE mess.time_zone`, and
  **`lock_instant = starts_at − interval '30 minutes'`** (an absolute subtraction, so it is correct
  across daylight-saving changes). The application, the preview and the timing trigger all call it, so
  they cannot disagree. Daylight-saving gaps and folds follow PostgreSQL's rule and are covered by tests
  for several zones (the default zone, India, has no daylight saving).
- A meal's lock instant can fall on the **previous calendar day** (service starts at 00:10, lock at
  23:40). This is expected and always decided per meal.

### 5.2 Phases and the lock

For one meal on one date, with window `[start, end)`, lock instant `L = start − 30 min`, and a clock
reading `t`:

| Phase        | Condition              | Edit, republish, withdraw, first publish | Menu |
| ------------ | ---------------------- | :--------------------------------------: | ---- |
| `OPEN`       | `t < L`                | ✔                                        | may still change |
| `LOCKED`     | `L ≤ t < start`        | ✘                                        | final, service not started |
| `IN_SERVICE` | `start ≤ t < end`      | ✘                                        | final, being served |
| `ENDED`      | `t ≥ end` (and any date before the business date) | ✘             | final, history |

- **Only `OPEN` permits any write.** `LOCKED`, `IN_SERVICE` and `ENDED` behave identically for writes;
  they differ only as *service status* shown to readers. At `t = L` exactly the meal is `LOCKED`.
- **There is no correction, override, emergency edit or administrative bypass**, in the API, the
  service, the database or the UI. If a published menu turns out to be wrong after the lock, the
  published history is not changed (what happens operationally belongs to Meal Operations, section 13).
- Everything is evaluated **per meal**: Breakfast being locked does not lock Dinner.
- "Locked" covers every write: setting or clearing an override, republishing, publishing a meal that was
  never published, and withdrawing. A meal never published by its lock instant stays unpublished.
- Every phase function takes `t` as an **argument**. Only the single place that opens a request's
  transaction reads the clock (5.3).

### 5.3 Concurrency and the lock boundary

Races that matter: two publishes of the same meal; a publish racing the lock instant; a window change
racing a publish; a preview that goes stale; a transaction that waits for a lock and then acts on an old
timestamp.

1. **One writer at a time per mess.** Every write that can change a published meal or a window (publish,
   withdraw, window change) takes `SELECT … FOR UPDATE` on the mess row first, as membership changes
   already do. Inside the lock the actor's membership and the mess status are re-read.
2. **One clock, read after the lock.** The transaction sets `lock_timeout = 3 s`, then, **after the lock is
   granted**, reads `t = clock_timestamp()` **from the database**. It is *not* `now()` (the transaction's
   start time, stale after waiting) and *not* the application server's clock (several instances would
   disagree). `t` is used for the business date and for every phase decision in that request. Date and
   phase checks done before the transaction are advisory only; the in-lock check decides.
3. **Re-resolve and re-check inside the lock.** Statuses, phases and the digest are recomputed with `t`.
   If the digest differs from the one previewed (including because a meal reached its lock instant),
   the request fails with `409 PREVIEW_STALE` and writes nothing.
4. **Last check before COMMIT.** The final statement re-reads `clock_timestamp()` and verifies that every
   written row is still before its lock instant; otherwise `ROLLBACK`.
5. **Database backstop at COMMIT** (3.5): the deferred timing trigger evaluates the same rule when the
   transaction commits. Together, 4 and 5 mean **no version can exist whose `created_at`, or whose
   commit-time check, is at or after the lock instant**. The only residual is the commit's own
   milliseconds of latency after that last check; it cannot matter operationally because the lock
   instant is 30 minutes before service starts, and a reader's "final" status is decided by the database
   clock, never by a client.
6. **Unique key as a last resort.** `UNIQUE (mess_id, date, meal_type_id, version)` makes duplicate or
   skipped version numbers impossible; the next version is computed under the mess lock.
7. **Window changes** take the same lock and the same `t`, so a change cannot interleave with a publish
   that is deciding the same meal's phase.
8. **Overrides** are working data: the `MEAL_LOCKED` check on set/clear is a courtesy. Because publish
   re-checks under the lock, an override accepted a moment before the lock instant cannot leak into a
   locked meal; it simply stays inert.
9. **Idempotency.** Repeating a publish after it succeeded finds every meal `UNCHANGED` and writes nothing.
10. **Bounded work.** `statement_timeout = 10 s`; ranges capped at 62 days; hashing and diffing happen
    in-process, so the lock is held only for the queries.

### 5.4 Canonical content and `content_hash`

The hash covers **what is served** for one meal: its note and each item's `name`, `description`, `note`
in `position` order. Text is normalized (Unicode NFC, trimmed, internal spaces collapsed) before hashing
and storing. It deliberately **excludes** meal type names, provenance and timestamps, so renaming
"Lunch" does not create new versions by itself.

### 5.5 Preview, status per meal, and overlapping ranges

`preview` computes, for each (date, meal type) in the range, the resolved menu, the phase at the server's
`t`, and compares with the current version. **It changes nothing and writes nothing** (not even audit).

| Status       | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| `NEW`        | Nothing published yet; would become version 1                                   |
| `CHANGED`    | Differs from the current version; would become version *n + 1*                  |
| `UNCHANGED`  | Same content as the current version; nothing would happen                       |
| `EMPTY`      | Resolves to no meal; skipped                                                    |
| `CLOSED`     | Whole-day closure and policy is `skip`; skipped **and reported**                |
| `LOCKED`     | Phase is not `OPEN`; skipped **and reported**, with `wouldDiffer: true` when the resolved menu differs from what is published (or `published: false` when nothing was ever published), so a messwala is never left believing it changed |
| `NO_WINDOW`  | The meal type has no service window for that date; cannot be published          |

If the current version is `WITHDRAWN`, the meal counts as "nothing published": a non-empty result is `NEW`.
A date **before the business date** is not a per-meal status: the request is refused whole
(`409 DATE_IN_PAST`).

The response ends with a **digest**: SHA-256 over every (date, meal type)'s status, resulting
`content_hash`, current version number **and lock instant**.

**Overlapping ranges** are decided per (date, meal), independently:

| Request                                                    | Per-meal result                                            |
| --------------------------------------------------------- | ---------------------------------------------------------- |
| Range covers meals never published                         | `NEW` → version 1                                          |
| Range overlaps an earlier range, same content              | `UNCHANGED` → nothing                                      |
| Range overlaps an earlier range, content differs           | `CHANGED` → next version; earlier version kept             |
| Narrower range inside an earlier one                       | Only the meals inside it are considered; the rest untouched |
| Different template over meals already published            | `CHANGED` where results differ                             |
| Range includes a date before today                         | Whole request refused (`DATE_IN_PAST`), nothing published  |
| Range includes meals whose lock instant has passed         | Those meals `LOCKED` (skipped, reported); the rest publish |
| Two publishes of the same meal at the same time            | Serialized by the mess lock; the second sees the first's result → `PREVIEW_STALE` or `UNCHANGED` |

There is **no "replace" or "delete range"**: history is only ever appended to.

### 5.6 Publish and withdraw

1. Validate input, permission and that the mess is `ACTIVE` (advisory).
2. **Transaction** per 5.3: lock → read `t` → re-resolve → compare digest → insert the publication row, then
   every `NEW`/`CHANGED` meal's `published_meals` row and items → audit → final clock check → commit.
3. **Atomic over the whole range.** If anything fails or goes stale, nothing is written: no half-published
   range. Skipped meals (`UNCHANGED`, `EMPTY`, `CLOSED`, `LOCKED`, `NO_WINDOW`) are not failures; they are
   returned in the result with their reason.
4. **Withdraw** creates a `WITHDRAWN` version for each meal in the range whose current version is
   `PUBLISHED` and which is `OPEN`; everything else is skipped and reported. Same transaction rules.
5. **Restore an old version** copies it into the overrides (`from-version`) → preview → publish: a *new*
   version with the old content, so history reads straight through.
6. Optional `changeNote` (≤ 300 characters) records why.

### 5.7 Reading published menus (one shared read path)

A single server-side function in the menus module,

```ts
getPublishedMenus(prisma, messId, dates, { now }): Promise<PublishedMenuView[]>
```

holds **all** logic for "what is the published menu": current version per meal, withdrawn meals
excluded, live closure, phase and service instants from `meal_window`. The HTTP routes below, the
future dashboard, Meal Operations and WhatsApp all call it; **no caller reimplements or re-derives any
of it**. Routes only authorize, parse dates and serialize.

- **Two separate route families, one implementation.**
  - *Messwala:* `GET /api/v1/messes/:messId/published-menus` and `…/published-menus/:date`, permission
    `menus:manage`, mess taken from the URL and confirmed by `requireMessAccess`.
  - *Kitchen:* `GET /api/v1/kitchen/published-menus` and `…/published-menus/:date`, permission
    `menus:view`. **The route has no mess parameter.** A dedicated gate, `requireKitchenMess`, derives the
    mess **only** from the authenticated user's own current `KITCHEN_STAFF` membership, read fresh from the
    database on each request. A `messId` supplied in the path, query, header or body is **ignored**
    (and a test proves it cannot change the result). Rules: no active kitchen membership in an `ACTIVE`
    mess → `404`; a `PENDING` mess → `403 MESS_NOT_ACTIVE`; a `SUSPENDED` mess → `403 MESS_SUSPENDED`;
    **more than one** active kitchen membership → `409 KITCHEN_MESS_AMBIGUOUS` (the client is never asked
    to choose; see decision #1). Only `KITCHEN_STAFF` memberships count: a messwala's membership never
    makes the kitchen routes work.
  - Both families do nothing but authorize, resolve the mess, parse dates and call the **same**
    `getPublishedMenus()` and the **same** response serializer. There is no second implementation and no
    kitchen-specific business logic. Kitchen staff can call **no other menu route**: `/messes/:messId/…`
    menu routes answer them `403` or `404` as for any non-messwala.
- **What the read shape contains** (the `PublishedMenuView`, section 6.2, identical for both families): the
  mess's `id` and `name`, and per meal its meal type id,
  name and key, `version`, `publishedAt`, note, items (with their stable ids), and **service status**:
  `phase`, `startsAt`, `endsAt` and `locksAt` ("menu final from"). Plus the live closure, if any, and the
  server's `now` and `businessDate`.
- **What it never contains:** templates, overrides, provenance, publisher identity, publication ids,
  content hashes, earlier versions, withdrawn or unpublished meals, meal-type configuration, or anything
  from another mess.
- A meal in the `OPEN` phase is returned with its current published menu, marked as one that **may still
  change until `locksAt`** (decision #2).
- History and snapshots of old versions are available only through the management routes, to messwalas;
  the kitchen family exposes no history.
- `getMealWindows(prisma, messId, dates)` is the sibling function for future cut-off logic.

### 5.8 Boundary scenarios (all must be tested)

| Scenario                                                              | Required outcome                                                     |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Publish whose lock wait spans the lock instant                        | Re-evaluated with the post-lock `t`; `PREVIEW_STALE`, nothing written |
| Request at exactly `L`                                                | Meal is `LOCKED`; refused/skipped                                    |
| Request at `L − 1 ms`                                                 | Allowed, provided it commits before `L`; otherwise rolled back by the final check or the commit trigger |
| Hand-written `INSERT` into a locked meal                              | Rejected by the commit-time trigger                                  |
| Two publishes racing at the lock instant                              | Serialized; each is decided by its own post-lock `t`; never two versions with one number |
| Window moved later while a publish is deciding                        | Serialized; either the old window applies fully or the new one fully |
| Window change after the lock instant (old or new)                     | `SERVICE_WINDOW_EFFECTIVE_DATE`                                      |
| Meal never published, lock instant passed                             | Publish reports `LOCKED`; stays unpublished                          |
| Range with some meals past their lock instant                         | Those reported `LOCKED`; the rest publish atomically                 |
| Business date rolls over at midnight in `Mess.timeZone` mid-request    | Decided by the in-lock `t`, never by pre-lock validation             |
| Service starting just after midnight (lock on the previous day)       | Locked per meal at the right instant                                 |
| App instances with skewed clocks                                      | Irrelevant: only the database clock is used                          |
| Mess row lock wait exceeds `lock_timeout`                             | Retryable `503`; nothing written                                     |

---

## 6. API

Base: `/api/v1/messes/:messId`. JSON only; mutations need `Content-Type: application/json`. The mess
in the URL is a request only: `requireMessAccess` confirms membership and permission and is the sole
source of the mess id. Errors use the existing shape. Dates are `YYYY-MM-DD`; times of day `HH:mm`;
moments ISO-8601 UTC.

### 6.1 Endpoints

**Management** (messwala only, `menus:manage`). Reads and writes that setup needs are allowed while the
mess is `PENDING`.

| Method & path                                           | Mess status | Purpose |
| ------------------------------------------------------- | ----------- | ------- |
| `GET /meal-types?includeArchived=`                      | PENDING ok  | List meal types (ordered) with their current and upcoming service windows |
| `POST /meal-types`                                      | PENDING ok  | Create `{ name }` → `201` |
| `PATCH /meal-types/:id`                                 | PENDING ok  | Rename `{ name }` |
| `PUT /meal-types/order`                                 | PENDING ok  | Reorder `{ ids: [...] }` (must list every active type) |
| `POST /meal-types/:id/archive` · `/restore`             | PENDING ok  | Archive or restore |
| `PUT /meal-types/:id/service-window`                    | PENDING ok  | `{ startsAt, endsAt, effectiveFrom }` → `201`, appends a window row |
| `GET /meal-types/:id/service-windows`                   | PENDING ok  | Full window history |
| `GET /menu-templates?includeArchived=`                  | PENDING ok  | List |
| `POST /menu-templates`                                  | PENDING ok  | Create `{ name, description?, copyFromTemplateId? }` → `201` |
| `GET /menu-templates/:id`                               | PENDING ok  | The whole weekly grid and `revision` |
| `PUT /menu-templates/:id`                               | PENDING ok  | Replace name, description and grid; needs `expectedRevision` |
| `POST /menu-templates/:id/archive` · `/restore`         | PENDING ok  | Archive or restore |
| `GET /menu-settings` · `PUT /menu-settings`             | PENDING ok  | Read or set the default template `{ defaultTemplateId \| null }` |
| `GET /menu-days?from&to`                                | PENDING ok  | Calendar: server `now` and `businessDate`, then per date and meal: status, current version, phase, `locksAt`, override flag, pending changes, closure |
| `GET /menu-days/:date`                                  | PENDING ok  | One date: resolved meals with provenance, overrides, current versions, phase and lock instant per meal, closure |
| `PUT /menu-days/:date/overrides/:mealTypeId`            | PENDING ok  | Set `{ kind: "CONTENT", note?, items } \| { kind: "NOT_SERVED" }`; `409 MEAL_LOCKED` when not `OPEN` |
| `DELETE /menu-days/:date/overrides/:mealTypeId`         | PENDING ok  | Revert that meal to the template; `409 MEAL_LOCKED` when not `OPEN` |
| `POST /menu-days/:date/overrides/from-version`          | PENDING ok  | Copy a version into the overrides `{ mealTypeId, version }`; `409 MEAL_LOCKED` when not `OPEN` |
| `POST /menu-publications/preview`                       | PENDING ok  | Preview, no side effects |
| `POST /menu-publications`                               | **ACTIVE**  | Publish → `201` |
| `POST /menu-publications/withdraw`                      | **ACTIVE**  | Withdraw `{ from, to, changeNote? }` → `201` |
| `GET /menu-publications` · `/:id`                       | ACTIVE      | Operation history (publish and withdraw) |
| `GET /published-menus/:date/meals/:mealTypeId/versions` | ACTIVE      | Version list: number, state, who, when, note, hash |
| `GET /published-menus/:date/meals/:mealTypeId/versions/:version` | ACTIVE | One full historical snapshot |

**Published-menu reads, messwala family** (base `/api/v1/messes/:messId`, permission `menus:manage`).
Read-only; shared read function (5.7).

| Method & path                                           | Mess status | Purpose |
| ------------------------------------------------------- | ----------- | ------- |
| `GET /published-menus?from&to`                          | ACTIVE      | Current published menus for ≤ 31 days, with service status, live closure, server `now` and `businessDate` |
| `GET /published-menus/:date`                            | ACTIVE      | The same for one date |

**Published-menu reads, kitchen family** (base `/api/v1/kitchen`, permission `menus:view`, **no mess in the
path**; the mess comes from the caller's own kitchen membership, 5.7). Read-only; same function, same shape.

| Method & path                                           | Mess status | Purpose |
| ------------------------------------------------------- | ----------- | ------- |
| `GET /api/v1/kitchen/published-menus?from&to`           | ACTIVE      | The same data and shape as the messwala route, for the caller's kitchen mess |
| `GET /api/v1/kitchen/published-menus/:date`             | ACTIVE      | The same for one date |

"PENDING ok" routes opt in with `allowPending`; every other route keeps the existing deny-by-default for
a `PENDING` mess. A `SUSPENDED` mess refuses all. **There is no menu route for students, and no
management route reachable with `menus:view` alone.** Kitchen staff can call **only** the two
`/api/v1/kitchen/published-menus` routes; they cannot call `GET /meal-types`, windows, templates,
settings, days, previews, publications, version history, or the messwala `published-menus` routes.

### 6.2 Contracts (abridged; Zod schemas live in `shared`)

```jsonc
// MealContent — used by templates and overrides
{ "note": "Served with pickle", "items": [
    { "name": "Poha", "description": "Flattened rice with peanuts", "note": "Contains peanuts" },
    { "name": "Tea" } ] }

// PUT /meal-types/:id/service-window
{ "startsAt": "12:00", "endsAt": "14:30", "effectiveFrom": "2026-12-08" }

// PUT /menu-templates/:id
{ "expectedRevision": 4, "name": "Standard week", "description": "Term time",
  "meals": [ { "weekday": 1, "mealTypeId": "0193…", "note": null, "items": [ { "name": "Poha" } ] } ] }

// POST /menu-publications/preview   and   POST /menu-publications
{ "from": "2026-12-07", "to": "2026-12-13", "templateId": "0193…",   // null = overrides only
  "closedDays": "skip",
  "digest": "9f2c…", "changeNote": "Winter menu" }                  // digest + note: publish only

// Preview response  (Lunch is 12:00–14:30 IST = 06:30Z–09:00Z, so it locks at 11:30 IST = 06:00Z)
{ "now": "2026-12-07T05:30:12.431Z", "businessDate": "2026-12-07", "digest": "9f2c…",
  "template": { "id": "0193…", "name": "Standard week", "revision": 4 },
  "days": [
    { "date": "2026-12-07", "weekday": 1, "closure": null, "meals": [
        { "mealTypeId": "0193…", "name": "Lunch", "status": "CHANGED", "source": "OVERRIDE",
          "currentVersion": 2, "nextVersion": 3, "phase": "OPEN", "locksAt": "2026-12-07T06:00:00Z",
          "note": null, "items": [ { "name": "Dal" } ], "changes": [ "ITEMS_CHANGED" ], "warnings": [] },
        { "mealTypeId": "0194…", "name": "Breakfast", "status": "LOCKED", "phase": "ENDED",
          "currentVersion": 1, "wouldDiffer": true } ] },
    { "date": "2026-12-08", "closure": { "kind": "HOLIDAY", "wholeDay": true, "reason": "Festival" },
      "meals": [ { "mealTypeId": "0193…", "name": "Lunch", "status": "CLOSED" } ] } ],
  "totals": { "new": 3, "changed": 1, "unchanged": 2, "empty": 0, "closed": 3, "locked": 1, "noWindow": 0 } }

// Publish response (201)
{ "publicationId": "0193…",
  "created": [ { "date": "2026-12-07", "mealTypeId": "0193…", "version": 3 } ],
  "unchanged": [ { "date": "2026-12-09", "mealTypeId": "0193…" } ],
  "skipped": [ { "date": "2026-12-08", "mealTypeId": "0193…", "reason": "CLOSED" },
               { "date": "2026-12-07", "mealTypeId": "0194…", "reason": "LOCKED" } ] }

// GET /api/v1/messes/:messId/published-menus/2026-12-07   (messwala)
// GET /api/v1/kitchen/published-menus/2026-12-07            (kitchen staff; mess from membership)
//   → the same PublishedMenuView from the same getPublishedMenus()
{ "mess": { "id": "0190…", "name": "Annapurna Mess" },
  "now": "2026-12-07T05:30:12.431Z", "businessDate": "2026-12-07",
  "date": "2026-12-07", "closure": null,
  "meals": [ {
    "mealTypeId": "0193…", "name": "Lunch", "key": "LUNCH",
    "version": 3, "publishedAt": "2026-12-06T14:02:51Z", "note": null,
    "items": [ { "id": "0193…", "name": "Dal", "description": null, "note": null } ],
    "service": { "phase": "OPEN", "startsAt": "2026-12-07T06:30:00Z", "endsAt": "2026-12-07T09:00:00Z",
                 "locksAt": "2026-12-07T06:00:00Z" } } ] }
```

The published read shape is an **allow-list**: it contains no template, override, provenance, author,
publication, hash or history data, and no unpublished or withdrawn meal. Item `id`s are the stable
references future features use. Instants are absolute so no client does time-zone math.

---

## 7. Authorization and tenant isolation

### 7.1 Permissions

New keys in `shared/src/permissions.ts`:

| Key              | MESSWALA | KITCHEN_STAFF | STUDENT |
| ---------------- | :------: | :-----------: | :-----: |
| `menus:view`     | —        | ✔             | —       |
| `menus:manage`   | ✔        | —             | —       |

- `menus:view` is the **kitchen read permission**. It opens **only** the two
  `/api/v1/kitchen/published-menus` routes.
- `menus:manage` is the **messwala** permission. It opens every `/api/v1/messes/:messId/…` menu route,
  including the messwala `published-menus` reads.
- The two are deliberately disjoint, so neither role can reach the other's route family by permission.
  The frontend may use the keys only to decide what to show; **every route re-checks on the server.**

### 7.2 Layers of isolation

1. **Route gate.** `requireMessAccess(prisma, permission[, { allowPending }])` reads membership fresh
   on each request; a non-member (or deactivated member) gets `404`, identical to a mess that does not
   exist. The service takes the mess id only from `req.tenant`. **Kitchen routes use `requireKitchenMess`
   instead**, which derives `req.tenant` solely from the caller's own `KITCHEN_STAFF` membership; it
   accepts no mess id from the client and applies the same `PENDING` and `SUSPENDED` rules.
2. **Every query is scoped by `messId`**, including ids taken from the URL or body. Another mess's id is
   `404`, never `403`.
3. **Composite foreign keys** (3.4) make cross-mess links impossible in the database.
4. **Transactions lock the mess row** and re-read the actor's membership inside the lock.
5. **Immutability and timing triggers** (3.5) protect history from application bugs, not only from users.
6. **Responses never mix tenants**: lists are filtered by `messId` in SQL.
7. **Response allow-lists.** The published read shape is built field by field, so a new internal column
   can never leak to kitchen staff by accident.

### 7.3 Behaviour matrix (to be tested route by route)

`/messes/:messId/…` = management and messwala published reads; `/kitchen/…` = kitchen published reads.

| Caller                                    | `/messes/:messId/…` (all menu routes) | `/kitchen/published-menus…` |
| ----------------------------------------- | ----------------- | --------------- |
| Not signed in                             | `401`             | `401`           |
| Member of another mess / not a member     | `404`             | `404` (no kitchen membership) |
| Messwala of this mess                     | allowed           | `404` (no kitchen membership), unless they also hold one |
| Kitchen staff of this mess                | `403`             | allowed         |
| Kitchen staff, client sends another `messId` | `403` / `404` as above | allowed, **for their own mess only** (the id is ignored) |
| Kitchen staff in more than one mess       | `403`             | `409 KITCHEN_MESS_AMBIGUOUS` |
| Deactivated member                        | `404`             | `404`           |
| Messwala, mess `PENDING`                  | setup routes allowed (including every `GET` setup needs); publish, withdraw and published reads `403 MESS_NOT_ACTIVE` | `404` |
| Kitchen staff, mess `PENDING`             | `403`             | `403 MESS_NOT_ACTIVE` |
| Anyone, mess `SUSPENDED`                  | `403 MESS_SUSPENDED` | `403 MESS_SUSPENDED` |

### 7.4 Non-HTTP readers (future WhatsApp, meal operations)

Other modules call `getPublishedMenus` and `getMealWindows` (5.7), never an HTTP route and never with a
mess id taken from a message. The caller derives `messId` from a confirmed membership
(`findStudentMemberships`), exactly as the existing student boundary works. Students still have no
login or dashboard.

---

## 8. Validation and conflict handling

### 8.1 Validation (Zod in `shared`, re-run on the server; the client only gets earlier feedback)

- **Dates** are real calendar dates (`2026-02-30` is rejected), within `[business date, business date + 365]` for writes.
  Reads may look at the past.
- **Service window:** `HH:mm` 24-hour; `endsAt > startsAt`; `effectiveFrom` a real date not before the business date.
- **Text** (names, descriptions, notes): Unicode NFC, trimmed, internal whitespace collapsed; control
  characters and text-direction overrides rejected; Indic scripts and zero-width joiners allowed.
- **Items:** `CONTENT` needs 1–30 items; names non-blank; duplicate item names within one meal rejected (case-insensitive).
- **Weekday** 1–7; **ids** UUIDs; unknown fields ignored (a `messId` in a body is discarded).
- Meal types: unique active names, ≤ 12 active; `PUT …/order` must contain exactly the active ids.
- Template grid: only active meal types; at most one cell per (weekday, meal type).

### 8.2 Conflict handling

| Situation                                                    | Response                                      |
| ------------------------------------------------------------ | --------------------------------------------- |
| Template saved with an old `expectedRevision`                | `409 REVISION_CONFLICT` (returns current revision) |
| Publish digest does not match the recomputed one (including a meal that reached its lock instant) | `409 PREVIEW_STALE` |
| Override set/cleared/copied for a meal that is not `OPEN`    | `409 MEAL_LOCKED`                             |
| Publish or withdraw touching a meal that is not `OPEN`       | Reported as `LOCKED` and skipped; never applied, never an error |
| Publishing a meal type with no window                        | `409 SERVICE_WINDOW_MISSING` (preview: `NO_WINDOW`) |
| Window change touching a meal already locked (old or new window) | `409 SERVICE_WINDOW_EFFECTIVE_DATE`       |
| Invalid window (`end ≤ start`, bad time)                     | `400 VALIDATION_ERROR`                        |
| Range longer than 62 days                                    | `400 RANGE_TOO_LARGE`                         |
| `from` after `to`                                            | `400 VALIDATION_ERROR`                        |
| Any date before the business date                            | `409 DATE_IN_PAST` (nothing is written)       |
| Nothing to publish (every meal `EMPTY`/`UNCHANGED`/`CLOSED`/`LOCKED`) | `201` with an empty `created` list. Not an error |
| Publishing/withdrawing in a `PENDING` mess                   | `403 MESS_NOT_ACTIVE`                         |
| Template archived or from another mess                       | `404` (other mess) · `409 TEMPLATE_ARCHIVED`  |
| Duplicate meal type or template name                         | `409 MEAL_TYPE_EXISTS` · `409 TEMPLATE_NAME_EXISTS` |
| More than 12 active meal types                               | `409 MEAL_TYPE_LIMIT`                         |
| Override on an archived meal type                            | `409 MEAL_TYPE_ARCHIVED`                      |
| Withdraw a meal with no published menu                       | skipped and reported, not an error            |
| Two messwalas edit the same override                         | last write wins (per-meal, small); the audit trail shows both |
| Two messwalas publish together                               | serialized by the mess lock (5.3)             |
| Mess lock not acquired within 3 s                            | retryable `503`; nothing written              |

---

## 9. Audit events

Written **in the same transaction** as the change (existing rule), never containing food text or
personal data, only ids, dates, versions, counts and hashes. `AuditAction` and `targetType` gain the new values.

| Action                     | Target type        | Metadata                                                       |
| -------------------------- | ------------------ | -------------------------------------------------------------- |
| `meal_type.created`        | `meal_type`        | `mealTypeId`, `defaultKey`                                     |
| `meal_type.renamed`        | `meal_type`        | `mealTypeId`                                                   |
| `meal_type.reordered`      | `meal_type`        | ordered ids                                                    |
| `meal_type.archived` / `meal_type.restored` | `meal_type` | `mealTypeId`                                              |
| `meal_service_window.set`  | `meal_type`        | `mealTypeId`, `windowId`, `effectiveFrom`, `startsAt`, `endsAt`, previous window times |
| `menu_template.created` / `.updated` / `.archived` / `.restored` | `menu_template` | `templateId`, `revision` |
| `menu_settings.changed`    | `mess`             | `from`, `to` template ids                                      |
| `menu_override.set`        | `menu_day`         | `date`, `mealTypeId`, `kind`                                   |
| `menu_override.cleared`    | `menu_day`         | `date`, `mealTypeId`                                           |
| `menu.published`           | `menu_publication` | `publicationId`, range, `templateId`, `created: [{date, mealTypeId, version}]`, skipped counts by reason (`LOCKED`, `CLOSED`, …), `digest` |
| `menu.withdrawn`           | `menu_publication` | `publicationId`, range, `withdrawn: [{date, mealTypeId, version}]` |

Previews and refused requests are not audited, as elsewhere. Versions carry `published_by` and time, so
history is answerable from the data alone; the audit log adds the *operation* view and survives any
future retention decision.

---

## 10. Frontend

Inside the existing Messwala Panel: `MesswalaLayout`, `MessSwitcher`, URL-based state, TanStack Query
keys that start with `["mess", messId, …]`, the shared Zod schemas for instant feedback, and
`describeError` for plain-language errors.

### 10.1 Screens and routes

| Route                                  | Screen                                  | Who                   |
| -------------------------------------- | --------------------------------------- | --------------------- |
| `/m/:messId/menus`                     | **Menu calendar** (week and month)       | messwala              |
| `/m/:messId/menus/days/:date`          | **Day editor**                           | messwala              |
| `/m/:messId/menus/templates`           | Template list (default marker, archive)  | messwala              |
| `/m/:messId/menus/templates/:id`       | **Template editor** (7 × meal-type grid) | messwala              |
| `/m/:messId/menus/meal-types`          | Meal types **and service times** (rename, reorder, archive, windows) | messwala |
| `/m/:messId/menus/history/:date`       | **Version history** per meal and comparison | messwala           |
| `/m/:messId/menu`                      | **Published menu**, read-only: today and the next days (calls the messwala route) | messwala |
| `/kitchen/menu`                        | **Published menu**, read-only, same component (calls the kitchen route; **no mess id in the URL**) | kitchen staff |

"Publish" is a dialog, not a route, so the preview lives next to the dates it affects.

### 10.2 Workflows

**Meal types and service times.** One row per meal type with *Service from / to* time inputs, the zone
in words ("India Standard Time — Asia/Kolkata"), upcoming scheduled changes, the rule in plain words
("A meal's menu is final 30 minutes before it starts"), and a clear message when a change cannot apply
("Lunch is already final for today; the new time applies from tomorrow"). A banner lists meal types
without a window ("Set service times before publishing Lunch"). Works in a `PENDING` mess.

**Calendar.** Each date shows per-meal chips — *Not published*, *v3*, *Withdrawn*, *Closed*, *Final*
(locked), *In service* — plus an overrides dot and a "pending changes" warning when the resolved menu
differs from what is published for an `OPEN` meal. A meal not yet published shows when its edits close
("No menu — edits close 11:30"), so a forgotten meal is visible before it becomes permanent.

**Preview & publish dialog.** Range and template → *Preview* → a row per date, expandable per meal with
its status; closed, locked and no-window meals are **listed and explained**, never hidden ("Lunch is
final: its menu locked at 11:30, 30 minutes before service; your template change was not applied"). The
primary button states exactly what happens ("Publish 3 new and 1 changed meal; 1 final meal and 2
closed days skipped"). If the server answers `PREVIEW_STALE` the dialog says why (including "Lunch just
became final") and re-runs the preview.

**Day editor.** One card per active meal type with a **source badge**, a **phase badge with countdown**
("Edits close in 12 min — 11:30"), an items editor, a meal note, *Not served* and *Revert to template*.
When a meal is not `OPEN` the card is **read-only**, shows the published version and the reason ("Final
since 11:30. Published menus cannot be changed once locked."); there is no override, correction or
"unlock" control anywhere. The countdown uses the server's `now` offset, not the browser clock.

**Template editor.** Weekday × meal-type grid; saving sends `expectedRevision`; on conflict the user can
reload. Notice: *"Saving a template does not change anything already published, and cannot change a
meal that is already final."*

**History.** Per date and meal, a timeline (version, state, who, when, note); open one for the full
snapshot; *Compare*; *Use this version* (only when the meal is `OPEN`).

**Published menu (read-only; messwala and kitchen).** One shared component, two thin data sources.
Today first, then upcoming days, grouped by meal. Each meal shows its service status ("Final · serves
12:00–14:30", or "May still change until 11:30" while `OPEN`) and a closure banner when the mess is
closed.
- *Messwala* (`/m/:messId/menu`) calls `GET /api/v1/messes/:messId/published-menus`, with query keys
  `["mess", messId, "published-menus", …]` (so mess switching keeps isolating caches).
- *Kitchen* (`/kitchen/menu`) calls `GET /api/v1/kitchen/published-menus` and shows the mess name from
  the response; keys `["kitchen", "published-menus", …]`, cleared on sign-out and `401` like all other
  data. A sign-in as kitchen staff redirects to `/kitchen/menu`. It lives in a minimal kitchen shell
  (`frontend/src/pages/kitchen/`) with **no mess switcher, no management navigation and no link to any
  `/m/:messId/…` route**; a kitchen user who types an `/m/…` URL is redirected back. The existing layout's
  "kitchen interface not available" notice is replaced by this shell for this one screen.
- On `409 KITCHEN_MESS_AMBIGUOUS` the screen explains that the account is linked to more than one mess and
  to contact the messwala; it does not let the user pick a mess.
- Refreshes every minute while open so a status change appears without a manual reload.

**States everywhere:** loading skeletons, empty states, retryable errors, double-submit protection,
accessible dialogs and live regions; mobile-first.

### 10.3 Client rules

- Permissions hide controls only; the server decides. **Kitchen staff never request a management route**
  (no meal types, templates, days, previews or history).
- "Now" and the business date come from server responses, never the browser clock. Phases and instants
  are server-provided; the client only formats them in `Mess.timeZone`.
- Unsaved edits are kept per mess and date, discarded on mess switch. If a meal locks while the user is
  editing, the next save returns `MEAL_LOCKED` and the editor turns read-only with the explanation; the
  user's text stays on screen so nothing is lost.

---

## 11. Testing strategy

All time logic takes `t` as an argument, so unit tests need no clock. Boundary tests in the database
suite derive windows from the real clock (a window starting 30 minutes plus a few seconds from now locks
a few seconds later) and wait for the instant to pass.

### 11.1 Unit (no database)

- **Resolution function**: every row of 4 (override over template, `NOT_SERVED`, no template, missing
  cell, archived types, ordering, provenance, weekdays across month, year and leap boundaries).
- **Phase function**: every boundary of the 30-minute rule (`L − 1 ms`, `L`, `L + 1 ms`, `start − 1 ms`,
  `start`, `end − 1 ms`, `end`), including a lock instant on the previous calendar day.
- **Window → instant conversion** for IST, UTC, a zone with daylight saving including the gap and the
  fold (lock instant is an absolute subtraction), and midnight business-date rollover
  (`23:59:59` / `00:00:00` IST = `18:29:59` / `18:30:00` UTC).
- **Window-change rules** (5.1) as a pure function: old and new lock instants both after `t`.
- **Canonical content and hash**: stable, sensitive to item changes, insensitive to meal-type renames
  and provenance, NFC-stable.
- **Diff, status classification and digest** (digest changes when a lock instant or phase changes).
- **Published-menu view builder**: output contains exactly the allow-listed fields.
- **Contract schemas**: every limit and rejection in 8.1.

### 11.2 Integration (real PostgreSQL, as in the existing suite)

**Authorization and isolation**
- The full matrix of 7.3 for **every** route (table-driven, so a new route cannot be forgotten).
- **Kitchen staff:** `200` on the two `/api/v1/kitchen/published-menus` routes; `403` (or `404`) on **every**
  `/api/v1/messes/:messId/…` menu route, including the messwala `published-menus` reads, `GET /meal-types`,
  windows, templates, settings, days, previews, publications and version history; the response contains no
  field outside the allow-list (checked by key walk, not by sampling).
- **Kitchen mess derivation:** the mess always comes from the caller's membership. A `messId` in the path,
  query, header or body (including another mess's real id) changes nothing and never leaks that mess's
  data. No kitchen membership → `404`; deactivated membership → `404`; `PENDING` → `MESS_NOT_ACTIVE`;
  `SUSPENDED` → `MESS_SUSPENDED`; two active kitchen memberships → `409 KITCHEN_MESS_AMBIGUOUS`; a
  messwala-only user → `404`. Membership changes take effect on the next request.
- **One implementation, one shape:** for the same mess, date and instant, the messwala route and the
  kitchen route return **identical bodies**, and both equal the output of `getPublishedMenus()` called
  directly. A mutation test (the kitchen route made to bypass the shared function or add a field) must fail.
- **`PENDING` mess:** a messwala can `GET`/write meal types, windows, templates, settings, days and
  previews, and gets `MESS_NOT_ACTIVE` only for publish, withdraw and published reads.
- **Cross-tenant:** mess B's template, meal type, window, publication and version ids through mess A's
  URL → `404`, no change; lists never contain B's rows; identical dates and names in two messes do not
  interfere; a deactivated messwala is cut off immediately, including mid-publish.
- **Database-level isolation:** direct `INSERT`s linking a template, window or published meal to another
  mess's meal type fail (composite FK), with the application bypassed.
- **Shared read path:** the HTTP routes return exactly what `getPublishedMenus` returns (no second implementation).

**Historical integrity**
- Publish, then edit template, override, meal type names and windows: **the published snapshot is
  byte-for-byte identical** (rows and hash).
- Republish creates version 2; version 1 stays readable and unchanged; Dinner changes never touch Lunch's
  rows or item ids.
- Identical republish creates nothing; same request twice is idempotent.
- Overlap table of 5.5 date by date and meal by meal.
- Direct `UPDATE`/`DELETE` on any published table or on `meal_service_windows`, and `INSERT` of an extra
  item into an old version, are rejected by the database even for the table owner.
- **Integrity verifier:** recompute every `content_hash`; all match; a corrupted row in a throwaway
  database is detected.
- Withdraw then republish; restore-from-version creates a *new* version.

**Locking and boundaries (30 minutes)**
- Before the lock instant: override, republish and withdraw succeed. At and after it: override
  `MEAL_LOCKED`; publish and withdraw report `LOCKED` and write nothing; other meals of the same date are
  unaffected.
- A never-published meal past its lock instant cannot be published, by any route.
- A range with locked meals: they are skipped and reported, the rest publish atomically; the result and
  the preview agree. A range with a past date → `DATE_IN_PAST`, nothing written.
- Window rules: no window → cannot publish; changes accepted only while both lock instants are in the
  future; a change after the lock → `SERVICE_WINDOW_EFFECTIVE_DATE`; moving a start later cannot reopen a
  locked meal; window history kept.
- Hand-written `INSERT` of a version at or after the lock instant is rejected by the commit-time trigger;
  a delayed transaction that crosses the lock instant is rolled back by the final check or the trigger.
- **Concurrency** (barrier-started, many runs): parallel publishes of one meal → sequential versions, no
  gaps or duplicates; publish vs window change vs publish racing at the lock instant → never a version
  created at or after the lock instant; a request that waits on the mess lock past the lock instant is
  rejected using the post-lock time; clock-skewed application instances do not matter (only the database
  clock is read); lock timeout → retryable error with nothing written.
- Preview, then change an override/template/window, then publish → `PREVIEW_STALE`, nothing written.
- Template saved with a stale revision → `REVISION_CONFLICT`.
- Injected audit failure rolls the whole publication back; a failed range leaves no version.

**Business rules**
- `SUSPENDED`: all refused. Closures via a fake provider: skipped and **reported** by default, `include`
  publishes, live closure on reads, never stored in snapshots.
- Archived meal types: skipped in new resolutions, old snapshots keep their names.
- Default meal types are exactly Breakfast, Lunch, Dinner (no snacks), for new and existing messes.
- Limits and duplicate-name rules.
- Audit entries for every action in 9, with no food text and no personal data.
- No route, permission, contract, table or audit action for corrections, collection, QR or shortages exists
  (a guard test over the route table and permission list).

### 11.3 Migration tests

- Applying the migration to a database that already has messes backfills exactly **three** default meal
  types per mess, idempotently, and **no** service windows.
- Existing data and tests are unaffected; `migrate diff` reports no drift; the hand-written triggers and
  constraints (immutability, completeness, timing) exist (compare with a reference schema built from the
  migration file, as done for `identity_and_tenancy`).

### 11.4 Frontend

- Calendar chips for every phase and status; "edits close at" text for unpublished meals; range
  selection; preview for every status including `LOCKED` and `NO_WINDOW`; `PREVIEW_STALE` re-preview with
  the "just became final" message.
- Day editor: source and phase badges, countdown from server time, read-only locked state with no
  override or unlock control, text kept when a save hits `MEAL_LOCKED`, unsaved-change warning.
- Meal types: window form, effective-date messaging, "no window" banner, works for a `PENDING` mess.
- Template editor conflict dialog; history compare; "use this version" only when `OPEN`.
- Published menu: service status text, periodic refresh. **A kitchen user sees only `/kitchen/menu` and
  every request the harness records is `GET /api/v1/kitchen/published-menus…`**: no `/messes/…` request,
  no mess id sent, no management request. A kitchen user opening `/m/…` is redirected; the messwala screen
  uses only the messwala route. Ambiguity (`409`) renders the explanatory state.
- Tenant: switching messes shows no menu data from the previous mess, cancels its requests, clears its
  cache and editor state.
- Accessibility basics.

### 11.5 Quality gates

Mutation-style checks on the isolation, immutability, digest, versioning, **30-minute lock, post-lock
clock, commit-time trigger and kitchen allow-list** rules (break each on purpose in a copy; a test must
fail), typecheck, build, `npm audit`, and a live smoke test through the Vite proxy, as for the previous
features.

---

## 12. Migration and compatibility

### 12.1 Database

- **One additive migration** (`*_menu_management`): new tables, composite foreign keys, partial unique
  indexes, `CHECK`s, immutability triggers, the completeness trigger, the timing trigger and the
  `meal_window` function. **No existing table is altered.**
- **No new PostgreSQL extension.**
- **Backfill** in the same migration: **three** default meal types (Breakfast, Lunch, Dinner) for every
  existing mess, idempotent. **No service windows are backfilled**: each mess sets its own before
  publishing. New messes get their three types in `createMess`, in the same transaction.
- **Write the migration as one explicit transaction** (`BEGIN … COMMIT`): Prisma sends migration
  statements one at a time, so an interrupted run otherwise leaves a half-applied migration, as already
  happened once on the Neon development database. Apply on the **direct** connection and do not interrupt it.
- Never edit the migration after it is committed; later changes are new migrations.
- `DATABASE.md` documents the tables, the timing rule, and extends the production `REVOKE UPDATE, DELETE` list.
- Rollback is forward-only in production; in development, drop and recreate the database.

### 12.2 Backend and shared code

- Additive: `shared` gets `menus:view` / `menus:manage` and the menu contract. `KITCHEN_STAFF` gains
  `menus:view` and `MESSWALA` gains `menus:manage`, so the **existing role-policy test that pins kitchen
  staff to `mess:view` only must be updated** deliberately; new assertions pin `menus:view` to kitchen
  staff only and `menus:manage` to messwala only.
- A new `requireKitchenMess` middleware sits beside `requireMessAccess`; it reuses the same membership
  and mess-status checks and changes neither. The new `/api/v1/kitchen` router is mounted next to the
  existing mess router.
- `AuditAction` and `AuditEntry.targetType` are extended; existing values are unchanged.
- `createMess` gains meal-type seeding; its behaviour and tests are otherwise unchanged.
- No existing endpoint, response or error code changes. The student, member and auth APIs are untouched.
- The seed gains default meal types, sample service windows and a sample template (development only, under
  the existing guards).

### 12.3 Frontend

- New feature folder and routes. `MesswalaLayout` gains a "Menus" navigation item for messwalas. Kitchen
  staff get the minimal `/kitchen/menu` shell (`pages/kitchen/`) and a post-sign-in redirect. Existing
  screens, tests and the switcher are unchanged.

### 12.4 Differences from the Messwala Dashboard specification (not edited here)

The dashboard specification was written before this feature and assumes a simpler menu. When the
dashboard is implemented it should be aligned as follows:

| Dashboard specification assumes                              | This specification provides / requires                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------- |
| `Menu(messId, date, slot, publishedAt)`, `UNIQUE(messId, date, slot)` | `published_meals` (versioned **per date and meal type**) → items; "slot" becomes a **meal type id** |
| Slots include evening snacks by default                       | Defaults are Breakfast, Lunch, Dinner; other meals are custom meal types |
| S2 shows "lunch & dinner" items                               | Shows the published meals of the day with their service status; which types count for operations is open decision #6 |
| "Menu not published" warning                                 | No current `PUBLISHED` version for that meal on that date           |
| `MealReplacement.menuItemId`                                 | `published_meal_items.id` (stable; versions never removed). A replacement is a separate operational fact owned by Meal Operations; it never edits a published menu (section 13) |
| `holidays` module owns closures (S7)                         | Consumed through the `ClosureLookup` port (4.1)                     |
| Dashboard reads menus through the owner module's function    | `getPublishedMenus(prisma, messId, dates, { now })` — the single read function behind the messwala and kitchen routes, the dashboard, meals and WhatsApp |
| Quick action "update menu"                                   | Deep link to `/m/:messId/menus/days/:date`; disabled with the reason once the meal is final |

---

## 13. Compatibility with future work, and the Meal Operations boundary

**Nothing in this section is built by Menu Management.** It records where this feature stops so later
features can attach without changing it. No collection, QR or shortage table, endpoint, permission or
dependency is introduced here.

### 13.1 Ownership

| Owner                           | Owns                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Menu Management** (this feature) | Meal types, service windows, templates, overrides; **immutable published menu snapshots**, their versions and the 30-minute lock; the read function `getPublishedMenus` |
| **Meal Operations** (future)    | Prepared portions, **student meal collection**, shortages and **actual-served records**       |
| **Holidays** (future)           | Closures behind `ClosureLookup`                                                                |
| **WhatsApp integration** (future) | Student-facing messages, **meal-specific QR verification**                                   |

### 13.2 What Meal Operations and WhatsApp QR collection will do (for compatibility only)

- **Kitchen staff** will eventually use a **separate, restricted workflow** to record meal collection and
  report shortages. It will have its own permissions and endpoints; `menus:view` will never grow into it,
  and the published-menu read routes (both families) stay read-only.
- A **WhatsApp message can give a student a QR code specific to one meal** (student, mess, date, meal
  type). A **successful scan creates an auditable, idempotent collection record** tied to that student,
  mess, date and meal: scanning twice cannot create two records, and a record can be audited back to the
  scan.
- A **shortage notification targets only eligible students who have not collected that specific
  meal.** Students already marked as collected never receive it (13.3).
- **A shortage never modifies or replaces the published menu.** It is recorded as a separate operational
  fact that may *reference* published item ids ("item X ran out"); the snapshot, its versions and its
  hash stay exactly as published. What students were told and what was actually served remain two
  different records.

### 13.3 Shortage workflow (future scope; requirements only)

This describes how a later feature must behave so that it can attach to Menu Management safely. **Nothing
here is built, named in the schema, routed or permissioned by this feature.** Words such as "report",
"authorization" and "claim" are concepts for that future specification, not tables or endpoints of
Menu Management.

**Source of truth.** The **QR collection record** is the only source of truth for whether a student
collected a specific meal. Kitchen opinion, counts or messages never override it. It is keyed by student
(member), mess, date and meal type, is created idempotently (a second scan cannot create a second
record), and refers to the published meal version that was final at the time (final since the lock
instant).

**Flow.**
1. *Kitchen staff report* a shortage for one meal, through their restricted workflow. The report may
   reference published item ids. It is a recorded fact; it changes no published data.
2. *A messwala authorizes* a shortage notification for that meal. This is an explicit, separately
   permissioned and audited decision; a kitchen report alone never triggers any message.
3. *Targeting* is computed from the students eligible for that meal (enrolled, confirmed, not skipped
   under whatever rules the meals feature defines), **minus every student who has a collection record for
   that meal**.
4. *Dispatch* sends the notice (through the future WhatsApp integration) to that target list.
5. The published menu, its versions and hashes are **never** modified, replaced or annotated by any step.

**Concurrency: collection versus dispatch.** A student may scan their QR at the moment a notification is
being prepared or sent. The future feature must make that safe, with these requirements:
- *Decide per recipient, at the last moment.* Eligibility is not trusted from step 3 alone. Each
  recipient has its own dispatch state (for example pending → sending → sent, or cancelled), and the
  transition into "sending" is a **single conditional update that includes "no collection record exists
  for this student and meal"**.
- *Collection cancels pending notices in the same transaction.* Recording a collection also cancels that
  student's pending notice for that meal, atomically. Both sides touch the same per-recipient row, so row
  locking serializes them: either the collection commits first and the notice is cancelled and never
  sent, or the notice is already "sending" and the collection record is still stored.
- *One serialization point per meal.* Targeting and "authorize" snapshots are taken under a lock shared
  with collection writes for that (mess, date, meal), so the target list never includes a student whose
  collection committed earlier.
- *Idempotent dispatch.* A unique key per (notification, student) means retries and crashes cannot send
  twice or send after a cancellation.
- *The database clock orders events*, as in 5.3; application clocks are not used to decide who collected
  first.
- *Honest residual.* A message that has already been handed to the messaging provider cannot be recalled;
  a student who collects in the seconds between hand-off and delivery may still see it. The wording must
  therefore be conditional ("if you have not yet collected…"). The guarantee is: **no student whose
  collection was committed before their notice moved to "sending" is ever notified.**
- All of it is audited (report, authorization, target count, per-recipient outcome) without storing more
  personal data than the messaging feature already holds.

### 13.4 What this design already provides for them

| Future need                                      | Provided by Menu Management                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| A stable thing to point at                       | `published_meals.id` (one meal, one version) and `published_meal_items.id`, never reused     |
| A guarantee that the menu will not move          | A meal's final version is fixed **30 minutes before service starts**, so QR codes, counts and preparation lists can safely bind to it from that instant; nothing can later change under them |
| Knowing when a meal is final or being served     | `phase`, `startsAt`, `endsAt`, `locksAt` from `getPublishedMenus` / `getMealWindows`          |
| Reading menus without HTTP or a login            | The server-side read function, with `messId` taken from a confirmed membership               |
| Detecting that a sent menu was replaced          | `version` on every read; `menu_publications` as the event source (all changes happen before the lock) |
| Respecting closures                              | `ClosureLookup`; closures override a published menu without editing it                       |
| Per-meal cut-offs for skips                      | Service windows per meal type; a future skip cut-off can be set freely relative to start     |
| Student preferences, inventory, recipes          | Reference item ids; new tables later, no change here                                         |
| Weekday-specific service times                   | Add a nullable `weekday` to `meal_service_windows` (additive)                                |
| Dietary tags, translations                       | Nullable columns or sibling tables on `published_meal_items`                                 |
| Platform operations                              | No platform role exists; nothing here assumes one                                            |

---

## 14. Risks

| Risk                                                       | Mitigation                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A template edit silently changing what was published       | Snapshots are copies, DB-immutable; test compares rows byte for byte                             |
| **Different students getting different meals**             | The menu is final 30 minutes before service; there is no later change path; every reader uses the same read function |
| **Menu changed at or after the lock**                      | Lock enforced in the service **and** by a commit-time database trigger on the database clock     |
| **Race at the lock instant**                               | Mess lock, post-lock database clock, final pre-commit check, commit-time trigger, boundary tests |
| **Window edited to reopen a locked meal**                  | Append-only, effective-dated windows; a change needs both lock instants in the future            |
| **A meal forgotten before its lock** (stays unpublished)   | Accepted by design. Mitigated by calendar chips showing "edits close at …", preview warnings and the dashboard's "menu not published" warning |
| Wrong service times locking a menu too early or too late   | No default times; explicit setup; the lock time is shown with a countdown; effective-dated changes |
| **Kitchen staff reading management data**                  | Separate `/kitchen` route family and `menus:view` permission, no mess id from the client, allow-listed response shape, `403`/`404` on every `/messes/…` menu route, table-driven tests, frontend request assertions |
| **Kitchen route trusting a client mess id**                | `requireKitchenMess` derives the mess from the caller's own membership; an id sent by the client is ignored and tested |
| **Notifying a student who already collected** (future)     | Collection record as source of truth, per-recipient conditional send and same-transaction cancellation (13.3); no change to Menu Management |
| **Duplicated read logic drifting between consumers**       | One `getPublishedMenus`; routes only authorize and serialize; a test compares them               |
| Menu Management growing into operations                    | Hard non-goals in 1.2; boundary in 13; guard test for forbidden routes, permissions and tables   |
| Publishing something different from what was previewed     | Digest (including lock instants) checked inside the lock; `PREVIEW_STALE`                        |
| Half-published range                                       | One transaction for the whole range; audit failure rolls back                                    |
| Cross-mess data through a forged id                        | Scoped queries, `404` for foreign ids, composite foreign keys, table-driven tests               |
| History rewritten by a bug or a script                     | Triggers reject `UPDATE`/`DELETE`/late `INSERT`; production role loses the privileges; hash verifier |
| Lost updates on templates                                  | `revision` + `expectedRevision`                                                                  |
| Time-zone and daylight-saving mistakes                     | `DATE` columns; one SQL conversion function; only the database clock; zone-matrix tests          |
| Closed days publishing menus nobody serves                 | Skipped by default **and reported**; closure shown live, never baked in                          |
| Interrupted migration leaving a partial schema             | Single explicit transaction; direct connection; do not interrupt; read-only verification after  |
| Long lock waits blocking the mess                          | `lock_timeout` 3 s, `statement_timeout` 10 s, 62-day cap                                         |

---

## 15. Implementation sequence

Each step ends with tests, typecheck, build and a stop for review.

1. **Contracts and permissions** — `menus:view/manage`, menu Zod schemas, pure code: date utilities,
   text normalization, canonical content and hash, resolution, **phase function (30-minute lock) and
   window-change rules**, diff and digest, the published-menu view builder (all unit-tested).
2. **Migration and schema** — tables, composite FKs, immutability, completeness and timing triggers,
   `meal_window` function, backfill; migration tests and drift check.
3. **Meal types and service windows** — service, routes (all `PENDING`-capable), seeding in `createMess`,
   audit, isolation tests.
4. **Templates and settings** — CRUD with `revision`, archive, duplicate.
5. **Overrides and day view** — upsert, clear (with `MEAL_LOCKED`), copy-from-version, calendar and day
   endpoints with phases.
6. **Preview, publish, withdraw** — transactional publish with the post-lock database clock, digest,
   per-meal versions, audit; integrity, concurrency and boundary tests; closure port with the fake provider.
7. **Published reads and history** — `getPublishedMenus` / `getMealWindows`, the allow-listed serializer,
   the messwala routes (`menus:manage`), `requireKitchenMess` and the separate kitchen routes
   (`menus:view`), kitchen isolation tests, version-history routes.
8. **Frontend** — meal types and windows, templates, day editor, calendar and publish dialog, history,
   the shared read-only published-menu component with its messwala and kitchen data sources, and the
   minimal kitchen shell.
9. **Documentation and hardening** — `API_DOCUMENTATION.md`, `ARCHITECTURE.md`, `DATABASE.md`, seed,
   mutation checks, live smoke test; align the dashboard specification when it is implemented.

---

## 16. Acceptance criteria

- [ ] Default meal types are Breakfast, Lunch and Dinner (no snacks); more can be added per mess.
- [ ] Each meal type has an explicit, configurable service window in the mess's time zone; nothing can be published for a meal type without one.
- [ ] A messwala can build weekly templates, override single days, preview and publish a date or range; ranges are atomic and closed dates are reported.
- [ ] Before `service start − 30 minutes` the messwala can edit, replace, withdraw and republish a meal normally.
- [ ] At that instant and afterwards, the meal's published menu cannot be edited, replaced, republished, withdrawn, first-published or corrected, in the service **and** in the database; there is no bypass.
- [ ] The lock decision uses the database clock read after the mess lock; concurrent publishes and window changes never create a duplicate or skipped version, nor a version at or after the lock instant.
- [ ] Other meals of the same date follow their own lock instants.
- [ ] Publishing creates immutable, versioned snapshots; editing templates, overrides, meal type names or windows never changes any published version; published history is never updated or deleted.
- [ ] Identical republish creates nothing; changed content creates a new version; overlapping ranges behave per meal as in 5.5.
- [ ] A stale preview (including one made stale by a meal locking) cannot be published; a stale template cannot be saved.
- [ ] Kitchen staff have genuinely separate read-only routes, `GET /api/v1/kitchen/published-menus` and its date route, and messwalas have `GET /api/v1/messes/:messId/published-menus` and its date route; both families call the same `getPublishedMenus()` and return the same allow-listed shape, including service status.
- [ ] The kitchen routes derive the mess from the caller's own kitchen membership and ignore any client-supplied mess id; kitchen staff cannot reach any `/messes/:messId/…` menu route, drafts, templates, overrides, previews, meal-type or window configuration, history or unpublished data; students have no access. All enforced by the backend.
- [ ] The frontend routes kitchen users to `/kitchen/menu`, which makes only kitchen-route requests.
- [ ] A `PENDING` mess can read and write the configuration it needs (meal types, windows, templates, overrides, preview) but cannot publish or read published menus; a `SUSPENDED` mess is closed entirely.
- [ ] No request can read or change another mess's menu data, and the database refuses cross-mess links.
- [ ] Past dates cannot be published or changed.
- [ ] Closed days are skipped by default, reported, shown live and never stored in snapshots.
- [ ] Every state change writes its audit entry in the same transaction, without food text or personal data.
- [ ] The migration is additive, backfills three meal types and no windows idempotently, and leaves existing tests passing; the one deliberate permission-test update is made explicitly.
- [ ] No correction workflow, meal skips, payments, inventory, WhatsApp, QR, collection, shortage handling, student preferences or student login or dashboard exist in this feature.
- [ ] Tests cover the isolation, kitchen allow-list, historical-integrity, locking, concurrency/boundary and migration cases in section 11; typecheck, build and `npm audit` are clean.

---

## 17. Business decisions

### 17.1 Decided

| #  | Decision                                                                                          |
| -- | ------------------------------------------------------------------------------------------------- |
| D1 | Default meal types are **Breakfast, Lunch, Dinner**; no default snacks. Other meals are custom types |
| D2 | Weekly templates plus daily overrides; immutable published snapshots and permanent version history |
| D3 | A meal's published menu is **permanently immutable from 30 minutes before its configured service start**. Before that, edit, replace, withdraw and republish normally. At and after it: no changes, no corrections, no withdrawals, no late first publications |
| D4 | **No correction mechanism** and no in-service exception. The database clock decides the lock        |
| D5 | Service start and end are configured **explicitly per mess and per meal type**, in the mess's business time zone; no default times are stored; changes are effective-dated and append-only |
| D6 | Closures are owned by the future **Holidays** feature; this feature uses only the `ClosureLookup` port |
| D7 | Kitchen staff use **separate read-only routes** (`/api/v1/kitchen/published-menus…`, mess derived from their membership) and a shared read-only page component; messwalas use the mess-scoped route; both call one `getPublishedMenus()`; no management access for kitchen; students have no access |
| D8 | Strict tenant isolation, enforced by the backend and by the database                               |
| D9 | Date-range publishing is **atomic**; closed dates (and locked or window-less meals) are **reported**, not silently applied |
| D10| Past dates are never changed                                                                      |
| D11| Publishing is refused while the mess is `PENDING`; setup (including reading configuration) is allowed |
| D12| Unpublishing is a `WITHDRAWN` version (before the lock only); nothing is ever hard-deleted         |
| D13| Meal Operations, QR collection, shortage handling and actual-served records are **future features** that never modify published menus. Collection records decide who collected; a messwala authorizes any shortage notification; collected students are excluded (section 13) |

### 17.2 Still open

Each has a **recommended default**, used if no answer is given. ★ = settle before implementation starts.

| #  | Decision                                                                                   | Recommended default                                                        | Effect if different |
| -- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------- |
| 1 ★ | Can one kitchen account be active in **more than one mess**? The kitchen routes take no mess id, so more than one is ambiguous | **No: one active kitchen membership per account**, enforced when kitchen staff are added (a small member-management rule, to be agreed and implemented before or with this feature). Until then the route answers `409 KITCHEN_MESS_AMBIGUOUS` | Allowing several needs a server-side "active mess" for the session (not a client-supplied id) |
| 2 ★ | Should kitchen staff see a published menu that is still `OPEN` (may change until the lock), or only final menus? | **Show it, clearly marked** "may still change until 11:30"; kitchen can plan early | "Final only" hides menus until 30 minutes before service, which is probably too late to prepare |
| 3 ★ | A meal nobody published before its lock stays **unpublished permanently** (decided). Is a visible safeguard wanted, such as a dashboard warning at a set time before the lock? | **Calendar chip and dashboard warning**, no automatic action | A reminder channel belongs to WhatsApp or the dashboard feature |
| 4  | One service window for **every weekday**, or per-weekday times? Overnight service?          | **Every weekday; no overnight service**; both are additive later           | More UI and a precedence rule now |
| 5  | Should the 30-minute lock lead be configurable per mess?                                   | **No**: a fixed constant keeps behaviour and tests simple                  | A per-mess column and validation (for example 15 to 120 minutes) |
| 6  | Which meal types count for operations and the dashboard (all, or some)?                    | Decide in the meals feature; menus store all and expose `default_key`      | Possible flag column on `meal_types` |
| 7  | Range and horizon limits (62 days / 365 days ahead)                                        | As stated                                                                   | Constants only |
| 8  | Default for closed days in a range publish                                                 | **Skip and report**, with an explicit "include" option                      | Simpler API if always skip |
| 9  | Template history (not only a revision counter)?                                            | **No**: published snapshots already record what was used                    | A `menu_template_revisions` table |
| 10 | One default template, or several named templates (seasonal)?                               | Several, with an optional default                                           | Simpler UI if a single template |
| 11 | Who may publish                                                                            | Any messwala (all have equal authority, as decided for Phase 2)             | An approval step would need a new state and role rules |
| 12 | Cap on meal types (12) and templates (50)                                                  | As stated                                                                   | Constants only |
| 13 | Retention of published history                                                             | **Keep forever** (menus hold no personal data)                              | A retention policy would need a documented, audited archival path |
