import { Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import { lazyPage, RouteFallback } from "./routes/lazy-page";
import { TodayPage } from "./pages/messwala/TodayPage";
import { KitchenTodayPage } from "./pages/kitchen/KitchenTodayPage";
import { KitchenLayout } from "./layouts/KitchenLayout/KitchenLayout";
import { MesswalaLayout } from "./layouts/MesswalaLayout/MesswalaLayout";
import { KitchenMenuPage } from "./pages/kitchen/KitchenMenuPage";
import { DemoBar } from "./features/demo/DemoBar";
import { AuthLayout } from "./features/auth/AuthShell";
import { LoginPage } from "./pages/LoginPage";
import { ForgotPasswordPage, ResetPasswordPage } from "./pages/PasswordPages";
import { NewMessPage, SignupPage } from "./pages/OnboardingPages";
import { StudentsPage } from "./pages/messwala/StudentsPage";
import { HomeRedirect } from "./routes/HomeRedirect";
import { NotFound } from "./routes/NotFound";
import { RequireAuth } from "./routes/RequireAuth";
import { RequireMess } from "./routes/RequireMess";


// Screens off the first-load path are fetched when first opened (route-level code splitting).
const StudentDetailPage = lazyPage(() => import("./pages/messwala/StudentDetailPage"), "StudentDetailPage");
const FeesPage = lazyPage(() => import("./pages/messwala/FeesPage"), "FeesPage");
const MenuDayPage = lazyPage(() => import("./pages/messwala/MenuDayPage"), "MenuDayPage");
const MenuCalendarPage = lazyPage(() => import("./pages/messwala/MenuCalendarPage"), "MenuCalendarPage");
const ClosuresPage = lazyPage(() => import("./pages/messwala/ClosuresPage"), "ClosuresPage");
const WhatsAppPage = lazyPage(() => import("./pages/messwala/WhatsAppPage"), "WhatsAppPage");
const InboxPage = lazyPage(() => import("./pages/messwala/InboxPage"), "InboxPage");
const MealRequestsPage = lazyPage(() => import("./pages/messwala/MealRequestsPage"), "MealRequestsPage");
const AnnouncementsPage = lazyPage(() => import("./pages/messwala/AnnouncementsPage"), "AnnouncementsPage");
const ShortagesPage = lazyPage(() => import("./pages/messwala/ShortagesPage"), "ShortagesPage");
const ActivityPage = lazyPage(() => import("./pages/messwala/ActivityPage"), "ActivityPage");
const ReportsPage = lazyPage(() => import("./pages/messwala/ReportsPage"), "ReportsPage");
const AnalyticsPage = lazyPage(() => import("./pages/messwala/AnalyticsPage"), "AnalyticsPage");
const NotificationsPage = lazyPage(() => import("./pages/messwala/NotificationsPage"), "NotificationsPage");
const KitchenNotificationsPage = lazyPage(() => import("./pages/kitchen/KitchenNotificationsPage"), "KitchenNotificationsPage");
const AttendancePage = lazyPage(() => import("./pages/messwala/AttendancePage"), "AttendancePage");
const loadInventoryPage = () => import("./pages/messwala/InventoryPages");
const InventoryPage = lazyPage(loadInventoryPage, "InventoryPage");
const InventoryItemPage = lazyPage(loadInventoryPage, "InventoryItemPage");
const PublishedMenuPage = lazyPage(() => import("./pages/messwala/PublishedMenuPage"), "PublishedMenuPage");
const StudentMenuLinkPage = lazyPage(() => import("./pages/messwala/StudentMenuLinkPage"), "StudentMenuLinkPage");
const JoinStaffPage = lazyPage(() => import("./pages/public/JoinStaffPage"), "JoinStaffPage");
const StudentJoiningPage = lazyPage(() => import("./pages/messwala/StudentJoiningPage"), "StudentJoiningPage");
const JoinPage = lazyPage(() => import("./pages/public/JoinPage"), "JoinPage");
const PublicMenuPage = lazyPage(() => import("./pages/public/PublicMenuPage"), "PublicMenuPage");
const TrackPage = lazyPage(() => import("./pages/public/TrackPage"), "TrackPage");
const DeliveryAddressPage = lazyPage(() => import("./pages/public/DeliveryAddressPage"), "DeliveryAddressPage");
const DeliveryPage = lazyPage(() => import("./pages/messwala/DeliveryPage"), "DeliveryPage");
const DeliveryTripPage = lazyPage(() => import("./pages/messwala/DeliveryTripPage"), "DeliveryTripPage");
const BillPage = lazyPage(() => import("./pages/public/BillPage"), "BillPage");
const KitchenCollectPage = lazyPage(() => import("./pages/kitchen/KitchenCollectPage"), "KitchenCollectPage");
const DemoImportPage = lazyPage(() => import("./pages/messwala/DemoImportPage"), "DemoImportPage");
const loadExpensePages = () => import("./pages/messwala/ExpensePages");
const ExpensesPage = lazyPage(loadExpensePages, "ExpensesPage");
const ExpenseDetailPage = lazyPage(loadExpensePages, "ExpenseDetailPage");
const ProfilePage = lazyPage(() => import("./pages/messwala/ProfilePage"), "ProfilePage");
const loadMessSetupPage = () => import("./pages/messwala/SetupPages");
const MessSetupPage = lazyPage(loadMessSetupPage, "MessSetupPage");
const StaffPage = lazyPage(loadMessSetupPage, "StaffPage");
const StudentImportPage = lazyPage(loadMessSetupPage, "StudentImportPage");
const loadMealCollectionDetailPage = () => import("./pages/messwala/MealCollectionsPage");
const MealCollectionDetailPage = lazyPage(loadMealCollectionDetailPage, "MealCollectionDetailPage");
const MealCollectionsPage = lazyPage(loadMealCollectionDetailPage, "MealCollectionsPage");
const MealHistoryPage = lazyPage(() => import("./pages/messwala/MealHistoryPage"), "MealHistoryPage");
const loadPublicationDetailPage = () => import("./pages/messwala/PublicationsPage");
const PublicationDetailPage = lazyPage(loadPublicationDetailPage, "PublicationDetailPage");
const PublicationsPage = lazyPage(loadPublicationDetailPage, "PublicationsPage");
const PublishPage = lazyPage(() => import("./pages/messwala/PublishPage"), "PublishPage");
const TemplateEditorPage = lazyPage(() => import("./pages/messwala/TemplateEditorPage"), "TemplateEditorPage");
const TemplatesPage = lazyPage(() => import("./pages/messwala/TemplatesPage"), "TemplatesPage");
const WithdrawPage = lazyPage(() => import("./pages/messwala/WithdrawPage"), "WithdrawPage");
const loadAccountPage = () => import("./pages/messwala/billing/AccountsPages");
const AccountPage = lazyPage(loadAccountPage, "AccountPage");
const AccountsPage = lazyPage(loadAccountPage, "AccountsPage");
const PlatformBillingPage = lazyPage(() => import("./pages/messwala/billing/PlatformBillingPage"), "PlatformBillingPage");
const BillingOverviewPage = lazyPage(() => import("./pages/messwala/billing/BillingOverviewPage"), "BillingOverviewPage");
const loadItemsPage = () => import("./pages/messwala/billing/CatalogPages");
const ItemsPage = lazyPage(loadItemsPage, "ItemsPage");
const PlanDetailPage = lazyPage(loadItemsPage, "PlanDetailPage");
const PlansPage = lazyPage(loadItemsPage, "PlansPage");
const PolicyPage = lazyPage(loadItemsPage, "PolicyPage");
const loadCycleDetailPage = () => import("./pages/messwala/billing/CyclesPages");
const CycleDetailPage = lazyPage(loadCycleDetailPage, "CycleDetailPage");
const CyclesPage = lazyPage(loadCycleDetailPage, "CyclesPage");
const StatementPage = lazyPage(loadCycleDetailPage, "StatementPage");
const loadMealAdjustmentsPage = () => import("./pages/messwala/billing/OperationsPages");
const MealAdjustmentsPage = lazyPage(loadMealAdjustmentsPage, "MealAdjustmentsPage");
const SubscriptionsPage = lazyPage(loadMealAdjustmentsPage, "SubscriptionsPage");

const KitchenQrEntryPage = lazyPage(() => import("./pages/public/KitchenQrEntryPage"), "KitchenQrEntryPage");
const StudentLinkPage = lazyPage(() => import("./pages/student/StudentLinkPage"), "StudentLinkPage");
const KitchenQrPage = lazyPage(() => import("./pages/messwala/KitchenQrPage"), "KitchenQrPage");
const KitchenStaffQrPage = lazyPage(() => import("./pages/kitchen/KitchenQrPage"), "KitchenQrPage");
const StudentHomePage = lazyPage(() => import("./pages/student/StudentHomePage"), "StudentHomePage");
const DemoEntryPage = lazyPage(() => import("./pages/demo/DemoEntryPage"), "DemoEntryPage");
const DemoStudentPage = lazyPage(() => import("./pages/demo/DemoStudentPage"), "DemoStudentPage");

/** All screens. The mess is always part of the address (/m/<messId>/…) and is checked by the server on every call. */
export function AppRoutes() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <DemoBar />
      <Routes>
        {/* One shared frame, so switching between sign-in and sign-up never reloads the background photo. */}
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          {/* Demo Mode: fictional data held in this tab; no account and no requests to the server. */}
          <Route path="/demo" element={<DemoEntryPage />} />
        </Route>
        <Route path="/demo/student" element={<DemoStudentPage />} />
        {/* Students have no password and no sign-in form (three login roles). They arrive by the mess's Kitchen QR (/k/:token, a
            one-time code) or by the personal link on WhatsApp (/s#…). A student session opens no staff screen. An old bookmark goes to /login. */}
        <Route path="/k/:token" element={<KitchenQrEntryPage />} />
        <Route path="/s" element={<StudentLinkPage />} />
        <Route path="/student/sign-in" element={<Navigate to="/login" replace />} />
        <Route path="/student" element={<StudentHomePage />} />
        <Route path="/student/*" element={<Navigate to="/student" replace />} />
        {/* Students: published menus by the mess's shared link; no account or sign-in. */}
        <Route path="/menu/:token" element={<PublicMenuPage />} />
        {/* Kitchen staff: accepting an invitation from their messwala. Reading needs no account; joining does. */}
        <Route path="/join-staff/:token" element={<JoinStaffPage />} />
        {/* Students: asking to join a mess, from its QR code. */}
        <Route path="/join/:token" element={<JoinPage />} />
        {/* Students: their bill and the UPI QR to pay it, by the link their mess sends; the token is after the #. */}
        <Route path="/pay" element={<BillPage />} />
        {/* Students: following a delivery, and setting their delivery address, by private links. No account. */}
        <Route path="/track/:token" element={<TrackPage />} />
        <Route path="/delivery-address/:token" element={<DeliveryAddressPage />} />
        <Route element={<RequireAuth />}>
          <Route index element={<HomeRedirect />} />
          <Route path="new-mess" element={<NewMessPage />} />
          {/* Kitchen Staff Interface: no mess in the URL (the server derives it from the kitchen membership). */}
          <Route path="kitchen" element={<KitchenLayout />}>
            <Route index element={<Navigate to="menu" replace />} />
            <Route path="menu" element={<KitchenMenuPage />} />
            <Route path="collect" element={<KitchenCollectPage />} />
            <Route path="qr" element={<KitchenStaffQrPage />} />
            <Route path="today" element={<KitchenTodayPage />} />
            <Route path="notifications" element={<KitchenNotificationsPage />} />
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
              <Route path="profile" element={<ProfilePage />} />
              <Route path="demo-import" element={<DemoImportPage />} />
              <Route path="expenses" element={<ExpensesPage />} />
              <Route path="expenses/:expenseId" element={<ExpenseDetailPage />} />
              <Route path="join" element={<StudentJoiningPage />} />
              <Route path="kitchen-qr" element={<KitchenQrPage />} />
              <Route path="staff" element={<StaffPage />} />
              <Route path="delivery" element={<DeliveryPage />} />
              <Route path="delivery/:tripId" element={<DeliveryTripPage />} />
              <Route path="closures" element={<ClosuresPage />} />
              <Route path="whatsapp" element={<WhatsAppPage />} />
              <Route path="whatsapp/inbox" element={<InboxPage />} />
              <Route path="menu" element={<PublishedMenuPage />} />
              <Route path="attendance" element={<AttendancePage />} />
              <Route path="inventory" element={<InventoryPage />} />
              <Route path="inventory/:itemId" element={<InventoryItemPage />} />
              <Route path="fees" element={<FeesPage />} />
              <Route path="menus" element={<MenuCalendarPage />} />
              <Route path="menus/days/:date" element={<MenuDayPage />} />
              <Route path="menus/publish" element={<PublishPage />} />
              <Route path="menus/share" element={<StudentMenuLinkPage />} />
              <Route path="menus/withdraw" element={<WithdrawPage />} />
              <Route path="menus/publications" element={<PublicationsPage />} />
              <Route path="menus/publications/:publicationId" element={<PublicationDetailPage />} />
              <Route path="menus/history/:date/:mealTypeId" element={<MealHistoryPage />} />
              <Route path="menus/history/:date/:mealTypeId/:version" element={<MealHistoryPage />} />
              <Route path="menus/templates" element={<TemplatesPage />} />
              <Route path="menus/templates/:templateId" element={<TemplateEditorPage />} />
              <Route path="collections" element={<MealCollectionsPage />} />
              <Route path="shortages" element={<ShortagesPage />} />
              <Route path="announcements" element={<AnnouncementsPage />} />
              <Route path="meal-requests" element={<MealRequestsPage />} />
              <Route path="activity" element={<ActivityPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="analytics" element={<AnalyticsPage />} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="collections/:collectionId" element={<MealCollectionDetailPage />} />
              <Route path="billing" element={<BillingOverviewPage />} />
              <Route path="billing/platform" element={<PlatformBillingPage />} />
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
    </Suspense>
  );
}
