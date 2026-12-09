import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { fetchMe, login, logout, type MeResponse } from "../api/auth.ts";
import { setUnauthorizedHandler } from "../api/client.ts";
import { AuthContext, type AuthContextValue, type AuthStatus } from "./AuthContext.ts";

function toAuthStatus(me: MeResponse): AuthStatus {
  if (!me.auth_enabled) return { status: "disabled" };
  if (me.authenticated && me.username !== null) {
    return { status: "authenticated", username: me.username };
  }
  return { status: "unauthenticated" };
}

/** ログインの状態をアプリ全体で共有する。画面を開いたときに 1 回だけサーバーに確かめる */
function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<AuthStatus>({ status: "checking" });

  useEffect(() => {
    let ignore = false;
    fetchMe().then(
      (me) => {
        if (!ignore) setAuth(toAuthStatus(me));
      },
      () => {
        if (!ignore) setAuth({ status: "unknown" });
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  // どの画面の API でも、401 が返ったらログインが切れたとみなす
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth({ status: "unauthenticated" });
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    await login(username, password);
    setAuth(toAuthStatus(await fetchMe()));
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logout();
    } finally {
      // サーバーに届かなくても、画面はログアウトした状態にする
      setAuth({ status: "unauthenticated" });
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ auth, signIn, signOut }),
    [auth, signIn, signOut],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

export default AuthProvider;
