/**
 * ログインの後に戻る先（/login?next=...）を、アプリの中のパスに限る。
 *
 * next は URL から来るので、誰でも好きな値を入れたリンクを作れる。
 * そのまま移ると、ほかのサイトに飛ばせてしまう（オープンリダイレクト）。
 * 「/」で始まり、「//」や「/\」で始まらない（ほかのサイトを指さない）ものだけを受け付ける
 */
export function safeNextPath(next: string | null): string {
  if (
    next === null ||
    !next.startsWith("/") ||
    next.startsWith("//") ||
    next.startsWith("/\\") ||
    next.startsWith("/login")
  ) {
    return "/";
  }
  return next;
}

/** 今の画面に戻るための、ログインの画面の URL */
export function loginPath(currentPath: string): string {
  if (currentPath === "/") return "/login";
  return `/login?next=${encodeURIComponent(currentPath)}`;
}
