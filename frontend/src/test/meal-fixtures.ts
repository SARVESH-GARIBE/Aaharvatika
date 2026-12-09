import type { CollectResponse, KitchenCollectionSummary, MealCollectionListResponse, MealCollectionView } from "@aaharvatika/shared";
import { MESS_A, MESS_K } from "./fake-api";
import { TODAY, TZ } from "./menu-day-fixtures";
import { BREAKFAST, DINNER, LUNCH } from "./template-fixtures";

export { BREAKFAST, DINNER, LUNCH, MESS_K, TODAY, TZ };

/** Well-formed pass tokens (AHV1. + 22 base64url characters). */
export const TOKEN_A = "AHV1.AAAAAAAAAAAAAAAAAAAAAA";
export const TOKEN_B = "AHV1.BBBBBBBBBBBBBBBBBBBBBB";

export const COLLECT_API = "/kitchen/collections";
export const SUMMARY_API = "/kitchen/collections/summary";
export const COLLECTIONS_API = `/messes/${MESS_A}/meal-collections`;
export const COLLECTION_API = (id: string) => `${COLLECTIONS_API}/${id}`;
export const VOID_API = (id: string) => `${COLLECTION_API(id)}/void`;
export const collectionsPage = `/m/${MESS_A}/collections`;
export const collectionPage = (id: string) => `${collectionsPage}/${id}`;

export const C1 = "0190c011-0000-7000-8000-000000000001";
export const C2 = "0190c011-0000-7000-8000-000000000002";

export const kitchenSummary = (o: Partial<KitchenCollectionSummary> = {}): KitchenCollectionSummary => ({
  now: `${TODAY}T07:00:00.000Z`,
  businessDate: TODAY,
  timeZone: TZ,
  date: TODAY,
  meals: [
    { mealTypeId: BREAKFAST, name: "Breakfast", collected: 41, closed: false },
    { mealTypeId: LUNCH, name: "Lunch", collected: 12, closed: false },
  ],
  ...o,
});

/** 12:41 in Asia/Kolkata. */
export const collected = (o: Partial<CollectResponse["collection"]> = {}): CollectResponse => ({
  status: "COLLECTED",
  collection: { id: C1, studentName: "Ravi K.", date: TODAY, mealTypeId: LUNCH, mealName: "Lunch", collectedAt: `${TODAY}T07:11:00.000Z`, ...o },
});

export const collection = (o: Partial<MealCollectionView> = {}): MealCollectionView => ({
  id: C1,
  attempt: 1,
  memberId: "0190dddd-0000-7000-8000-000000000001",
  studentName: "Ravi Kumar",
  date: TODAY,
  mealTypeId: LUNCH,
  mealName: "Lunch",
  publishedVersion: 2,
  collectedAt: `${TODAY}T07:11:00.000Z`,
  collectedByName: "Kiran (kitchen)",
  void: null,
  ...o,
});

export const collectionList = (items: MealCollectionView[], o: Partial<MealCollectionListResponse> = {}): MealCollectionListResponse => ({
  date: TODAY,
  timeZone: TZ,
  items,
  totals: { active: items.filter((i) => i.void === null).length, voided: items.filter((i) => i.void !== null).length },
  ...o,
});
