import type { HealthResponse } from "../api/health.ts";
import type { ApiDataState } from "../hooks/useApiData.ts";

const messages: Record<ApiDataState<unknown>["status"], string> = {
  loading: "バックエンド：確認中…",
  success: "バックエンド：接続OK",
  error: "バックエンド：接続できません",
};

/** バックエンドとの疎通の状態。取得は Layout が行う（デモ環境の注意書きと共有するため） */
function HealthStatus({ health }: { health: ApiDataState<HealthResponse> }) {
  return <p role="status">{messages[health.status]}</p>;
}

export default HealthStatus;
