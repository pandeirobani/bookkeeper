import { z } from "zod";
import { apiRequest, apiRequestWithoutContent } from "./client.ts";

const meResponseSchema = z.object({
  /** ログイン機能が有効か（手元の環境では無効） */
  auth_enabled: z.boolean(),
  /** API を使えるか。ログイン機能が無効なら、いつも true */
  authenticated: z.boolean(),
  username: z.string().nullable(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

/** ログイン機能が有効か、ログインしているかを確かめる */
export function fetchMe(): Promise<MeResponse> {
  return apiRequest("/auth/me", meResponseSchema);
}

/** ログインする。成功するとサーバーが Cookie を設定する */
export function login(username: string, password: string): Promise<void> {
  return apiRequestWithoutContent("/auth/login", {
    method: "POST",
    body: { username, password },
  });
}

export function logout(): Promise<void> {
  return apiRequestWithoutContent("/auth/logout", { method: "POST" });
}
