import { Route, Routes } from "react-router";
import AuthProvider from "./auth/AuthProvider.tsx";
import RequireLogin from "./auth/RequireLogin.tsx";
import Layout from "./components/Layout.tsx";
import AuthorPage from "./pages/AuthorPage.tsx";
import BookCreatePage from "./pages/BookCreatePage.tsx";
import BookDetailPage from "./pages/BookDetailPage.tsx";
import BookEditPage from "./pages/BookEditPage.tsx";
import BookListPage from "./pages/BookListPage.tsx";
import ExpensesPage from "./pages/ExpensesPage.tsx";
import LoginPage from "./pages/LoginPage.tsx";
import NotFoundPage from "./pages/NotFoundPage.tsx";
import TsundokuPage from "./pages/TsundokuPage.tsx";

// <BrowserRouter> は main.tsx で囲む。テストでは <MemoryRouter> に差し替える
function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route path="login" element={<LoginPage />} />
          {/* ログイン機能が有効なときは、ほかの画面はすべてログインが必要 */}
          <Route element={<RequireLogin />}>
            <Route index element={<BookListPage />} />
            <Route path="books/new" element={<BookCreatePage />} />
            <Route path="books/:bookId" element={<BookDetailPage />} />
            <Route path="books/:bookId/edit" element={<BookEditPage />} />
            <Route path="authors/:authorId" element={<AuthorPage />} />
            <Route path="tsundoku" element={<TsundokuPage />} />
            <Route path="expenses" element={<ExpensesPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthProvider>
  );
}

export default App;
