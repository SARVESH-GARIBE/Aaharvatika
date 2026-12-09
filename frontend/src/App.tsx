import { Navigate, Route, Routes } from "react-router";
import { ClosuresPage } from "./pages/messwala/ClosuresPage";
import { TodayPage } from "./pages/messwala/TodayPage";
import { WhatsAppPage } from "./pages/messwala/WhatsAppPage";
import { ShortagesPage } from "./pages/messwala/ShortagesPage";
import { KitchenTodayPage } from "./pages/kitchen/KitchenTodayPage";
import { KitchenLayout } from "./layouts/KitchenLayout/KitchenLayout";
import { MesswalaLayout } from "./layouts/MesswalaLayout/MesswalaLayout";
import { KitchenCollectPage } from "./pages/kitchen/KitchenCollectPage";
import { KitchenMenuPage } from "./pages/kitchen/KitchenMenuPage";
import { LoginPage } from "./pages/LoginPage";
import { NewMessPage, SignupPage } from "./pages/OnboardingPages";
import { MessSetupPage, StaffPage, StudentImportPage } from "./pages/messwala/SetupPages";
import { MealCollectionDetailPage, MealCollectionsPage } from "./pages/messwala/MealCollectionsPage";
import { MenuCalendarPage } from "./pages/messwala/MenuCalendarPage";
import { MealHistoryPage } from "./pages/messwala/MealHistoryPage";
import { MenuDayPage } from "./pages/messwala/MenuDayPage";
import { PublicationDetailPage, PublicationsPage } from "./pages/messwala/PublicationsPage";
import { PublishPage } from "./pages/messwala/PublishPage";
import { StudentDetailPage } from "./pages/messwala/StudentDetailPage";
import { StudentsPage } from "./pages/messwala/StudentsPage";
import { TemplateEditorPage } from "./pages/messwala/TemplateEditorPage";
import { TemplatesPage } from "./pages/messwala/TemplatesPage";
import { WithdrawPage } from "./pages/messwala/WithdrawPage";
import { AccountPage, AccountsPage } from "./pages/messwala/billing/AccountsPages";
import { BillingOverviewPage } from "./pages/messwala/billing/BillingOverviewPage";
import { ItemsPage, PlanDetailPage, PlansPage, PolicyPage } from "./pages/messwala/billing/CatalogPages";
import { CycleDetailPage, CyclesPage, StatementPage } from "./pages/messwala/billing/CyclesPages";
import { MealAdjustmentsPage, SubscriptionsPage } from "./pages/messwala/billing/OperationsPages";
import { HomeRedirect } from "./routes/HomeRedirect";
import { NotFound } from "./routes/NotFound";
import { RequireAuth } from "./routes/RequireAuth";
import { RequireMess } from "./routes/RequireMess";

/** All screens. The mess is always part of the address (/m/<messId>/…) and is checked by the server on every call. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route element={<RequireAuth />}>
        <Route index element={<HomeRedirect />} />
        <Route path="new-mess" element={<NewMessPage />} />
        {/* Kitchen Staff Interface: no mess in the URL (the server derives it from the kitchen membership). */}
        <Route path="kitchen" element={<KitchenLayout />}>
          <Route index element={<Navigate to="menu" replace />} />
          <Route path="menu" element={<KitchenMenuPage />} />
          <Route path="collect" element={<KitchenCollectPage />} />
          <Route path="today" element={<KitchenTodayPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="m/:messId" element={<RequireMess />}>
          <Route element={<MesswalaLayout />}>
            <Route index element={<Navigate to="students" replace />} />
            <Route path="today" element={<TodayPage />} />
            <Route path="students" element={<StudentsPage />} />
            <Route path="students/import" element={<StudentImportPage />} />
            <Route path="students/:studentId" element={<StudentDetailPage />} />
            <Route path="setup" element={<MessSetupPage />} />
            <Route path="staff" element={<StaffPage />} />
            <Route path="closures" element={<ClosuresPage />} />
            <Route path="whatsapp" element={<WhatsAppPage />} />
            <Route path="menus" element={<MenuCalendarPage />} />
            <Route path="menus/days/:date" element={<MenuDayPage />} />
            <Route path="menus/publish" element={<PublishPage />} />
            <Route path="menus/withdraw" element={<WithdrawPage />} />
            <Route path="menus/publications" element={<PublicationsPage />} />
            <Route path="menus/publications/:publicationId" element={<PublicationDetailPage />} />
            <Route path="menus/history/:date/:mealTypeId" element={<MealHistoryPage />} />
            <Route path="menus/history/:date/:mealTypeId/:version" element={<MealHistoryPage />} />
            <Route path="menus/templates" element={<TemplatesPage />} />
            <Route path="menus/templates/:templateId" element={<TemplateEditorPage />} />
            <Route path="collections" element={<MealCollectionsPage />} />
            <Route path="shortages" element={<ShortagesPage />} />
            <Route path="collections/:collectionId" element={<MealCollectionDetailPage />} />
            <Route path="billing" element={<BillingOverviewPage />} />
            <Route path="billing/accounts" element={<AccountsPage />} />
            <Route path="billing/accounts/:memberId" element={<AccountPage />} />
            <Route path="billing/subscriptions" element={<SubscriptionsPage />} />
            <Route path="billing/adjustments" element={<MealAdjustmentsPage />} />
            <Route path="billing/cycles" element={<CyclesPage />} />
            <Route path="billing/cycles/:cycleId" element={<CycleDetailPage />} />
            <Route path="billing/statements/:statementId" element={<StatementPage />} />
            <Route path="billing/plans" element={<PlansPage />} />
            <Route path="billing/plans/:planId" element={<PlanDetailPage />} />
            <Route path="billing/items" element={<ItemsPage />} />
            <Route path="billing/policy" element={<PolicyPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
