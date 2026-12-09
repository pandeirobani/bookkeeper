import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import HealthStatus from "./HealthStatus.tsx";

describe("HealthStatus", () => {
  it("応答を待っている間は確認中と表示する", () => {
    render(<HealthStatus health={{ status: "loading" }} />);

    expect(screen.getByRole("status")).toHaveTextContent("バックエンド：確認中…");
  });

  it("疎通に成功したら接続OKと表示する", () => {
    render(<HealthStatus health={{ status: "success", data: { status: "ok", demo: false } }} />);

    expect(screen.getByRole("status")).toHaveTextContent("バックエンド：接続OK");
  });

  it("疎通に失敗したら接続できませんと表示する", () => {
    const error = new ApiError(0, [{ type: "network_error", loc: [], msg: "接続できません" }]);
    render(<HealthStatus health={{ status: "error", error }} />);

    expect(screen.getByRole("status")).toHaveTextContent("バックエンド：接続できません");
  });
});
