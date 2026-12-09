import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchMe, login, logout } from "./auth.ts";

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("auth API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetchMe はログインの状態を返す", async () => {
    const me = { auth_enabled: true, authenticated: true, username: "demo" };
    const fetchMock = stubFetch(Response.json(me));

    await expect(fetchMe()).resolves.toEqual(me);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/me", expect.anything());
  });

  it("login は ID とパスワードを POST する", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));

    await login("demo", "secret password");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ username: "demo", password: "secret password" }),
      }),
    );
  });

  it("logout は POST する", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));

    await logout();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
