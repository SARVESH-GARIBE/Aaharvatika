import type {
  MealTypeListResponse,
  MealVersionResponse,
  MealVersionSummary,
  PreviewDayView,
  PreviewMealView,
  PreviewResponse,
  PublicationDetailResponse,
  PublicationSummaryResponse,
  PublishedMenusResponse,
  PublishResponse,
} from "@aaharvatika/shared";
import { MESS_A } from "./fake-api";
import { DAY, NOW, TODAY, TZ } from "./menu-day-fixtures";
import { BREAKFAST, DINNER, LUNCH, summary, T1, T2, templateList } from "./template-fixtures";

export { BREAKFAST, DAY, DINNER, LUNCH, T1, T2, TODAY };

export const PUBLICATIONS = `/messes/${MESS_A}/menu-publications`;
export const PREVIEW = `${PUBLICATIONS}/preview`;
export const WITHDRAW = `${PUBLICATIONS}/withdraw`;
export const PUBLICATION = (id: string) => `${PUBLICATIONS}/${id}`;
export const PUBLISHED = `/messes/${MESS_A}/published-menus`;
export const VERSIONS = (date: string, mealTypeId: string) => `${PUBLISHED}/${date}/meals/${mealTypeId}/versions`;
export const MEAL_TYPES_ALL = `/messes/${MESS_A}/meal-types`;
export const TEMPLATES_API = `/messes/${MESS_A}/menu-templates`;

export const publishPage = `/m/${MESS_A}/menus/publish`;
export const withdrawPage = `/m/${MESS_A}/menus/withdraw`;
export const publicationsPage = `/m/${MESS_A}/menus/publications`;
export const publicationPage = (id: string) => `${publicationsPage}/${id}`;
export const historyPage = (date: string, mealTypeId: string, version?: number) => `/m/${MESS_A}/menus/history/${date}/${mealTypeId}${version ? `/${version}` : ""}`;

export const P1 = "0190abcd-0000-7000-8000-000000000001";
export const P2 = "0190abcd-0000-7000-8000-000000000002";
export const DIGEST = "a".repeat(64);
export const DIGEST_2 = "b".repeat(64);

/** Every meal type (archived included), with the mess's zone and the server's today. */
export const allMealTypes = (): MealTypeListResponse => ({
  timeZone: TZ,
  now: NOW,
  businessDate: TODAY,
  items: [
    { id: BREAKFAST, name: "Breakfast", defaultKey: "BREAKFAST", sortOrder: 1, archived: false, currentWindow: null, upcomingWindows: [] },
    { id: LUNCH, name: "Lunch", defaultKey: "LUNCH", sortOrder: 2, archived: false, currentWindow: null, upcomingWindows: [] },
    { id: DINNER, name: "Dinner", defaultKey: "DINNER", sortOrder: 3, archived: true, currentWindow: null, upcomingWindows: [] },
  ],
});

export const templates = () => templateList([summary({ id: T1, name: "Standard week", isDefault: true, revision: 3 }), summary({ id: T2, name: "Exam week" })], T1);

const items = (...names: string[]) => names.map((name) => ({ name, description: null, note: null }));

export const previewMeal = (o: Partial<PreviewMealView> = {}): PreviewMealView => ({
  mealTypeId: LUNCH,
  name: "Lunch",
  status: "NEW",
  source: "TEMPLATE",
  currentVersion: null,
  nextVersion: 1,
  phase: "OPEN",
  locksAt: `${DAY}T06:00:00.000Z`,
  note: null,
  items: items("Dal", "Rice"),
  changes: ["ITEMS_CHANGED"],
  warnings: [],
  ...o,
});

/** Breakfast final with a change that did not apply, Lunch new, Dinner without a service time. */
export const previewDay = (o: Partial<PreviewDayView> = {}): PreviewDayView => ({
  date: DAY,
  weekday: 2,
  closure: null,
  meals: [
    previewMeal({
      mealTypeId: BREAKFAST,
      name: "Breakfast",
      status: "LOCKED",
      source: "OVERRIDE",
      currentVersion: 1,
      nextVersion: null,
      phase: "LOCKED",
      locksAt: `${DAY}T01:30:00.000Z`,
      items: [],
      changes: [],
      published: true,
      wouldDiffer: true,
    }),
    previewMeal(),
    previewMeal({ mealTypeId: DINNER, name: "Dinner", status: "NO_WINDOW", source: "TEMPLATE", nextVersion: null, phase: null, locksAt: null, items: [], changes: [] }),
  ],
  ignored: [],
  ...o,
});

export const preview = (o: Partial<PreviewResponse> = {}): PreviewResponse => ({
  now: NOW,
  businessDate: TODAY,
  timeZone: TZ,
  digest: DIGEST,
  template: { id: T1, name: "Standard week", revision: 3 },
  closedDays: "skip",
  days: [previewDay()],
  totals: { new: 1, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 1, noWindow: 1 },
  ...o,
});

export const publishResult = (o: Partial<PublishResponse> = {}): PublishResponse => ({
  publicationId: P1,
  created: [{ date: DAY, mealTypeId: LUNCH, version: 1 }],
  unchanged: [],
  skipped: [
    { date: DAY, mealTypeId: BREAKFAST, reason: "LOCKED" },
    { date: DAY, mealTypeId: DINNER, reason: "NO_WINDOW" },
  ],
  ...o,
});

export const publication = (o: Partial<PublicationSummaryResponse> = {}): PublicationSummaryResponse => ({
  id: P1,
  kind: "PUBLISH",
  from: DAY,
  to: "2026-12-14",
  templateId: T1,
  templateName: "Standard week",
  closedDays: "skip",
  changeNote: "Winter menu",
  createdCount: 5,
  unchangedCount: 2,
  skippedCount: 3,
  publishedByName: "Asha",
  createdAt: "2026-12-07T08:32:00.000Z",
  ...o,
});

export const publicationDetail = (o: Partial<PublicationDetailResponse> = {}): PublicationDetailResponse => ({
  ...publication(),
  meals: [
    { date: DAY, mealTypeId: BREAKFAST, mealTypeName: "Breakfast", version: 2, state: "PUBLISHED" },
    { date: DAY, mealTypeId: LUNCH, mealTypeName: "Lunch", version: 1, state: "PUBLISHED" },
  ],
  ...o,
});

export const versionSummary = (o: Partial<MealVersionSummary> = {}): MealVersionSummary => ({
  version: 1,
  previousVersion: null,
  state: "PUBLISHED",
  source: "TEMPLATE",
  publishedAt: "2026-12-06T10:00:00.000Z",
  publishedByName: "Asha",
  publicationId: P1,
  changeNote: null,
  contentHash: "c".repeat(64),
  itemCount: 2,
  ...o,
});

export const versionDetail = (o: Partial<MealVersionResponse> = {}): MealVersionResponse => ({
  ...versionSummary(),
  date: DAY,
  mealTypeId: LUNCH,
  mealTypeName: "Lunch",
  mealTypeKey: "LUNCH",
  note: "Served with pickle",
  items: [
    { id: "0190cafe-0000-7000-8000-000000000001", name: "Dal", description: "Yellow lentils", note: null },
    { id: "0190cafe-0000-7000-8000-000000000002", name: "Rice", description: null, note: null },
  ],
  ...o,
});

export const publishedMenus = (o: Partial<PublishedMenusResponse> = {}): PublishedMenusResponse => ({
  mess: { id: MESS_A, name: "Annapurna Mess" },
  now: NOW,
  businessDate: TODAY,
  timeZone: TZ,
  days: [
    {
      date: DAY,
      closure: null,
      meals: [
        {
          mealTypeId: BREAKFAST,
          name: "Breakfast",
          key: "BREAKFAST",
          version: 1,
          publishedAt: "2026-12-06T10:00:00.000Z",
          note: null,
          items: [{ id: "0190cafe-0000-7000-8000-000000000003", name: "Poha", description: null, note: null }],
          service: { phase: "LOCKED", startsAt: `${DAY}T02:00:00.000Z`, endsAt: `${DAY}T04:00:00.000Z`, locksAt: `${DAY}T01:30:00.000Z` },
        },
        {
          mealTypeId: LUNCH,
          name: "Lunch",
          key: "LUNCH",
          version: 2,
          publishedAt: "2026-12-06T10:00:00.000Z",
          note: null,
          items: [{ id: "0190cafe-0000-7000-8000-000000000004", name: "Dal", description: null, note: null }],
          service: { phase: "OPEN", startsAt: `${DAY}T06:30:00.000Z`, endsAt: `${DAY}T09:00:00.000Z`, locksAt: `${DAY}T06:00:00.000Z` },
        },
      ],
    },
  ],
  ...o,
});
