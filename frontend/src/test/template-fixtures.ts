import type { MealTypeListResponse, MealTypeResponse, TemplateListResponse, TemplateResponse, TemplateSummaryResponse } from "@aaharvatika/shared";
import { MESS_A } from "./fake-api";

const id = (n: number) => `0190ffff-0000-7000-8000-${String(n).padStart(12, "0")}`;
export const [T1, T2, T3] = [id(1), id(2), id(3)] as [string, string, string];
export const BREAKFAST = "0190aaaa-0000-7000-8000-0000000000b1";
export const LUNCH = "0190aaaa-0000-7000-8000-0000000000b2";
export const DINNER = "0190aaaa-0000-7000-8000-0000000000b3";
export const SNACK = "0190aaaa-0000-7000-8000-0000000000b9";

export const TEMPLATES = `/messes/${MESS_A}/menu-templates`;
export const TEMPLATE = (templateId = T1) => `${TEMPLATES}/${templateId}`;
export const MEAL_TYPES = `/messes/${MESS_A}/meal-types`;
export const templatesPage = `/m/${MESS_A}/menus/templates`;
export const editorPage = (templateId = T1) => `${templatesPage}/${templateId}`;

export const summary = (o: Partial<TemplateSummaryResponse> = {}): TemplateSummaryResponse => ({
  id: T1,
  name: "Standard week",
  description: null,
  revision: 2,
  archived: false,
  isDefault: false,
  mealCount: 0,
  createdAt: "2026-12-01T05:00:00.000Z",
  updatedAt: "2026-12-02T05:00:00.000Z",
  ...o,
});

export const template = (o: Partial<TemplateResponse> = {}): TemplateResponse => {
  const meals = o.meals ?? [];
  return { ...summary(o), mealCount: meals.length, meals, ...o };
};

export const templateList = (items: TemplateSummaryResponse[], defaultTemplateId: string | null = null): TemplateListResponse => ({
  defaultTemplateId,
  items,
});

const mealType = (idValue: string, name: string, sortOrder: number): MealTypeResponse => ({
  id: idValue,
  name,
  defaultKey: null,
  sortOrder,
  archived: false,
  currentWindow: null,
  upcomingWindows: [],
});

export const activeMealTypes = (items: MealTypeResponse[] = [mealType(BREAKFAST, "Breakfast", 1), mealType(LUNCH, "Lunch", 2), mealType(DINNER, "Dinner", 3)]): MealTypeListResponse => ({
  timeZone: "Asia/Kolkata",
  now: "2026-12-04T05:00:00.000Z",
  businessDate: "2026-12-04",
  items,
});
