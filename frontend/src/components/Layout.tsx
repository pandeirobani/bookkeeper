import { NavLink, Outlet } from "react-router";
import { fetchHealth } from "../api/health.ts";
import { useAuth } from "../auth/AuthContext.ts";
import { useApiData } from "../hooks/useApiData.ts";
import HealthStatus from "./HealthStatus.tsx";
import styles from "./Layout.module.css";

function navLinkClassName({ isActive }: { isActive: boolean }): string {
  return isActive ? `${styles.navLink} ${styles.active}` : styles.navLink;
}

/** 全画面に共通のヘッダー・フッター。各画面は <Outlet /> の位置に表示する */
function Layout() {
  const { auth, signOut } = useAuth();
  // ログインしていないときは、メニューを出さない（どの画面もログインが必要なため）
  const showNav = auth.status !== "unauthenticated" && auth.status !== "checking";
  // /api/health はログインなしで使えるので、ログイン画面でも注意書きを出せる
  const health = useApiData(fetchHealth);
  const isDemo = health.status === "success" && health.data.demo;

  return (
    <>
      {isDemo && (
        <p role="note" className={styles.demoNotice}>
          デモ環境です。登録したデータは、平日の毎朝初期化されます
        </p>
      )}
      <header className={styles.header}>
        <h1 className={styles.title}>BookKeeper</h1>
        {showNav && (
          <nav aria-label="メインメニュー">
            <ul className={styles.nav}>
              <li>
                {/* end を付けないと、/books/new などでも「本の一覧」が選択中になる */}
                <NavLink to="/" end className={navLinkClassName}>
                  本の一覧
                </NavLink>
              </li>
              <li>
                <NavLink to="/books/new" className={navLinkClassName}>
                  本を登録
                </NavLink>
              </li>
              <li>
                <NavLink to="/tsundoku" className={navLinkClassName}>
                  積読
                </NavLink>
              </li>
              <li>
                <NavLink to="/expenses" className={navLinkClassName}>
                  書籍費
                </NavLink>
              </li>
            </ul>
          </nav>
        )}
        {auth.status === "authenticated" && (
          <div className={styles.account}>
            <span>{auth.username} でログイン中</span>
            <button type="button" className={styles.logout} onClick={() => void signOut()}>
              ログアウト
            </button>
          </div>
        )}
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
      <footer className={styles.footer}>
        <HealthStatus health={health} />
      </footer>
    </>
  );
}

export default Layout;
