import { Navigate, Route, Routes } from "react-router";
import { MesswalaLayout } from "./layouts/MesswalaLayout/MesswalaLayout";
import { LoginPage } from "./pages/LoginPage";
import { StudentDetailPage } from "./pages/messwala/StudentDetailPage";
import { StudentsPage } from "./pages/messwala/StudentsPage";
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
        <Route path="m/:messId" element={<RequireMess />}>
          <Route element={<MesswalaLayout />}>
            <Route index element={<Navigate to="students" replace />} />
            <Route path="students" element={<StudentsPage />} />
            <Route path="students/:studentId" element={<StudentDetailPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
