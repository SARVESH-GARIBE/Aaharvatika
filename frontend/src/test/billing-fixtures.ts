import type {
  AccountDetailResponse,
  AccountListResponse,
  BillingCycleView,
  BillingItemView,
  BillingPlanView,
  ClosePreviewResponse,
  CycleListResponse,
  CycleSummaryResponse,
  LedgerEntryView,
  MealAdjustmentView,
  PaymentView,
  ReconciliationResponse,
  RenewalsResponse,
  StatementTotals,
  SubscriptionView,
} from "@aaharvatika/shared";
import { MESS_A, ok, signedIn, type FakeApi } from "./fake-api";
import { allMealTypes, LUNCH, MEAL_TYPES_ALL, TODAY } from "./publishing-fixtures";

export { LUNCH, TODAY };

/** API paths of mess A's billing. */
export const B = `/messes/${MESS_A}/billing`;
export const RAVI = "0190dddd-0000-7000-8000-0000000000a1";
export const PRIYA = "0190dddd-0000-7000-8000-0000000000a2";
export const DEC = "0190cccc-1111-7000-8000-000000000012";
export const JAN = "0190cccc-1111-7000-8000-000000000001";
export const PLAN = "0190cccc-2222-7000-8000-000000000001";
export const PLAN_V1 = "0190cccc-2222-7000-8000-000000000101";
export const ROTI = "0190cccc-3333-7000-8000-000000000001";
export const THALI = "0190cccc-3333-7000-8000-000000000002";
export const page = (path = "") => `/m/${MESS_A}/billing${path}`;

export const cycle = (o: Partial<BillingCycleView> = {}): BillingCycleView => ({
  id: DEC,
  month: "2026-12",
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  state: "OPEN",
  policyId: "0190cccc-4444-7000-8000-000000000001",
  openedAt: "2026-12-01T03:00:00.000Z",
  openedByName: "Asha",
  closedAt: null,
  closedByName: null,
  ...o,
});

export const cycleList = (cycles: BillingCycleView[] = [cycle()], nextMonthToOpen: string | null = "2027-01"): CycleListResponse => ({
  timeZone: "Asia/Kolkata",
  businessDate: TODAY,
  cycles,
  nextMonthToOpen,
});

export const totals = (o: Partial<StatementTotals> = {}): StatementTotals => ({
  openingBalancePaise: 0,
  feesPaise: 300_000,
  mealCreditsPaise: 0,
  addonChargesPaise: 0,
  paymentsPaise: -250_000,
  refundsPaise: 0,
  correctionsPaise: 0,
  closingBalancePaise: 50_000,
  entryCount: 2,
  ...o,
});

export const summary = (o: Partial<CycleSummaryResponse> = {}): CycleSummaryResponse => ({
  cycle: cycle(),
  basis: "LIVE",
  accounts: [{ memberId: RAVI, studentName: "Ravi Kumar", statementId: null, ...totals() }],
  totals: totals(),
  ...o,
});

export const closePreview = (o: Partial<ClosePreviewResponse> = {}): ClosePreviewResponse => ({
  cycle: cycle(),
  blockers: ["CYCLE_NOT_OVER", "NEXT_CYCLE_NOT_OPEN"],
  pendingEvents: 0,
  failedEvents: 0,
  toPost: { count: 7, chargesPaise: 8_600, creditsPaise: -14_325, reversals: 0 },
  accounts: 2,
  ...o,
});

export const reconciliation = (o: Partial<ReconciliationResponse> = {}): ReconciliationResponse => ({
  cycle: cycle(),
  uncoveredPolicy: "FLAG",
  uncoveredCollections: [],
  openUncoveredCount: 0,
  byType: [{ type: "PLAN_FEE", count: 1, amountPaise: 300_000 }],
  lateCorrections: [],
  pendingEvents: [],
  balanced: true,
  openingTotalPaise: 0,
  postedTotalPaise: 300_000,
  closingTotalPaise: 300_000,
  ...o,
});

export const accounts = (): AccountListResponse => ({
  accounts: [
    { memberId: RAVI, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 50_000 },
    { memberId: PRIYA, studentName: "Priya Sharma", memberStatus: "ACTIVE", balancePaise: -20_000 },
  ],
  totals: { duePaise: 50_000, creditPaise: 20_000 },
});

export const entry = (o: Partial<LedgerEntryView> = {}): LedgerEntryView => ({
  id: "0190eeee-0000-7000-8000-000000000001",
  memberId: RAVI,
  type: "PLAN_FEE",
  amountPaise: 300_000,
  postedOn: "2026-12-01",
  sourceKey: "fee:x:y",
  reversesEntryId: null,
  reversedByEntryId: null,
  paymentId: null,
  refundId: null,
  reason: null,
  recordedBy: "Asha",
  postedCycleId: DEC,
  serviceDate: null,
  mealTypeId: null,
  createdAt: "2026-12-01T03:00:00.000Z",
  ...o,
});

export const payment = (o: Partial<PaymentView & { refundablePaise: number }> = {}): PaymentView & { refundablePaise: number } => ({
  id: "0190ffff-0000-7000-8000-000000000001",
  memberId: RAVI,
  amountPaise: 250_000,
  method: "UPI",
  reference: "UPI-1",
  receivedOn: "2026-12-05",
  possibleDuplicateOf: null,
  entryId: "0190eeee-0000-7000-8000-000000000002",
  reversed: false,
  reversalEntryId: null,
  refundedPaise: 0,
  recordedBy: "Asha",
  createdAt: "2026-12-05T05:00:00.000Z",
  refundablePaise: 0,
  ...o,
});

export const account = (o: Partial<AccountDetailResponse> = {}): AccountDetailResponse => ({
  account: { memberId: RAVI, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 50_000 },
  duePaise: 50_000,
  creditPaise: 0,
  entries: [entry(), entry({ id: "0190eeee-0000-7000-8000-000000000002", type: "PAYMENT", amountPaise: -250_000, paymentId: payment().id, postedOn: "2026-12-05", sourceKey: "payment:p" })],
  payments: [payment()],
  refunds: [],
  ...o,
});

export const plan = (o: Partial<BillingPlanView> = {}): BillingPlanView => ({
  id: PLAN,
  name: "Full tiffin",
  archivedAt: null,
  currentVersion: {
    id: PLAN_V1,
    version: 1,
    pricingMode: "FLAT",
    pricePaise: 300_000,
    maxMealPartPaise: 296_050,
    meals: [{ mealTypeId: LUNCH, mealName: "Lunch", ratePaise: 5_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }],
    createdAt: "2026-11-20T05:00:00.000Z",
  },
  currentSubscriptions: 1,
  ...o,
});

export const item = (o: Partial<BillingItemView> = {}): BillingItemView => ({
  id: ROTI,
  name: "Roti",
  kind: "PORTION",
  archivedAt: null,
  currentVersion: { id: "0190cccc-3333-7000-8000-0000000000a1", version: 1, unitPricePaise: 800, reductionCreditPaise: 500, mealTypes: [{ mealTypeId: LUNCH, mealName: "Lunch" }], createdAt: "2026-11-20T05:00:00.000Z" },
  ...o,
});

export const subscription = (o: Partial<SubscriptionView> = {}): SubscriptionView => ({
  id: "0190cccc-5555-7000-8000-000000000001",
  memberId: RAVI,
  studentName: "Ravi Kumar",
  plan: { planId: PLAN, planName: "Full tiffin", planVersionId: PLAN_V1, version: 1, pricePaise: 300_000 },
  startsOn: "2026-12-01",
  endsOn: null,
  status: "ACTIVE",
  replacesSubscriptionId: null,
  replacedBySubscriptionId: null,
  createdAt: "2026-11-30T05:00:00.000Z",
  endedAt: null,
  itemChanges: [],
  ...o,
});

export const adjustment = (o: Partial<MealAdjustmentView> = {}): MealAdjustmentView => ({
  id: "0190cccc-6666-7000-8000-000000000001",
  memberId: RAVI,
  studentName: "Ravi Kumar",
  kind: "SKIP",
  date: "2026-12-09",
  mealTypeId: LUNCH,
  mealName: "Lunch",
  quantity: 1,
  itemVersionId: null,
  itemName: null,
  unitPricePaise: null,
  requestedVia: "PHONE",
  requestedAt: null,
  recordedByName: "Asha",
  createdAt: "2026-12-07T03:00:00.000Z",
  cutoffAt: "2026-12-09T04:30:00.000Z",
  timeliness: "ON_TIME",
  overrideReason: null,
  cancellation: null,
  ...o,
});

export const renewals = (o: Partial<RenewalsResponse> = {}): RenewalsResponse => ({
  businessDate: TODAY,
  windowDays: 7,
  summary: { activeStudents: 3, activeSubscriptions: 1, withoutSubscription: 2, withoutSubscriptionSample: [{ memberId: PRIYA, studentName: "Priya Sharma" }, { memberId: "0190dddd-0000-7000-8000-0000000000a3", studentName: "Kiran Patil" }] },
  endingSoon: [],
  endedRecently: [],
  ...o,
});

/** A signed-in messwala of mess A with every billing read answered. Tests override what they need. */
export function billingApi(): FakeApi {
  const api = signedIn();
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on("GET", `${B}/cycles`, ok(cycleList()));
  api.on("GET", `${B}/accounts`, ok(accounts()));
  api.on("GET", `${B}/ledger/recent`, ok({ entries: [{ ...entry(), studentName: "Ravi Kumar" }] }));
  api.on("GET", `${B}/summary`, ok(summary()));
  api.on("POST", `${B}/cycles/${DEC}/preview-close`, ok(closePreview()));
  api.on("GET", `${B}/cycles/${DEC}/reconciliation`, ok(reconciliation()));
  api.on("GET", `${B}/accounts/${RAVI}`, ok(account()));
  api.on("GET", `${B}/subscriptions`, ok({ businessDate: TODAY, subscriptions: [subscription()] }));
  api.on("GET", `${B}/plans`, ok({ plans: [plan()] }));
  api.on("GET", `${B}/items`, ok({ items: [item(), item({ id: THALI, name: "Guest thali", kind: "MEAL", currentVersion: { ...item().currentVersion, id: "0190cccc-3333-7000-8000-0000000000a2", unitPricePaise: 7_000, reductionCreditPaise: null } })] }));
  api.on("GET", `${B}/meal-adjustments`, ok({ timeZone: "Asia/Kolkata", from: "2026-11-01", to: "2027-01-31", items: [] }));
  api.on("GET", `${B}/payments/today`, ok({ businessDate: TODAY, timeZone: "Asia/Kolkata", payments: { count: 2, amountPaise: 400_000 }, refunds: { count: 0, amountPaise: 0 } }));
  api.on("GET", `${B}/renewals`, ok(renewals()));
  return api;
}
