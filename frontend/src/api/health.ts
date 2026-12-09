import { z } from "zod";
import { apiRequest } from "./client.ts";

const healthResponseSchema = z.object({
  status: z.literal("ok"),
  /** 公開しているデモ環境か（データを平日の毎朝初期化する。backend/app/demo_reset.py） */
  demo: z.boolean(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export function fetchHealth(): Promise<HealthResponse> {
  return apiRequest("/health", healthResponseSchema);
}
