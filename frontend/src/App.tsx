import { Navigate, Route, Routes } from "react-router";
import { KitchenLayout } from "./layouts/KitchenLayout/KitchenLayout";
import { MesswalaLayout } from "./layouts/MesswalaLayout/MesswalaLayout";
import { KitchenCollectPage } from "./pages/kitchen/KitchenCollectPage";
import { KitchenMenuPage } from "./pages/kitchen/KitchenMenuPage";
import { LoginPage } from "./pages/LoginPage";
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
import { HomeRedirect } from "./routes/HomeRedirect";
import { NotFound } from "./routes/NotFound";
import { RequireAuth } from "./routes/RequireAuth";
import { RequireMess } from "./routes/RequireMess";

/** All screens. The mess is always part of the address (/m/<messId>/…) and is checked by the server on every call. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route index element={<HomeRedirect />} />
        {/* Kitchen Staff Interface: no mess in the URL (the server derives it from the kitchen membership). */}
        <Route path="kitchen" element={<KitchenLayout />}>
          <Route index element={<Navigate to="menu" replace />} />
          <Route path="menu" element={<KitchenMenuPage />} />
          <Route path="collect" element={<KitchenCollectPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="m/:messId" element={<RequireMess />}>
          <Route element={<MesswalaLayout />}>
            <Route index element={<Navigate to="students" replace />} />
            <Route path="students" element={<StudentsPage />} />
            <Route path="students/:studentId" element={<StudentDetailPage />} />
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
            <Route path="collections/:collectionId" element={<MealCollectionDetailPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
