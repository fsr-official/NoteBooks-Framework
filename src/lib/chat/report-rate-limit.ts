import "server-only";

import { Ratelimit } from "@upstash/ratelimit";
import { getRedisClient } from "@/lib/public-index-cache";

let limiter: Ratelimit | null = null;

export async function consumeChatReportRateLimit(identifierHash: string) {
  limiter ??= new Ratelimit({
    redis: getRedisClient(),
    limiter: Ratelimit.slidingWindow(10, "1 h"),
    prefix: "notebooks:chat-report-rate-limit:v1",
  });
  const result = await limiter.limit(identifierHash);
  if (result.success) return { allowed: true as const };
  return {
    allowed: false as const,
    retryAfterSeconds: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
  };
}
