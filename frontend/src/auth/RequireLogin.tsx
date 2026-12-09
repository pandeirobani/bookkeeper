import { Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "./AuthContext.ts";
import { loginPath } from "./nextPath.ts";

/** ログインが必要な画面を囲む。ログインしていなければ、ログインの画面に移る */
function RequireLogin() {
  const { auth } = useAuth();
  const location = useLocation();

  if (auth.status === "checking") {
    return <p role="status">ログインの状態を確かめています…</p>;
  }
  if (auth.status === "unauthenticated") {
    return <Navigate to={loginPath(location.pathname + location.search)} replace />;
  }
  return <Outlet />;
}

export default RequireLogin;
