import "server-only";

import { Ratelimit } from "@upstash/ratelimit";
import { createHash } from "node:crypto";
import { getRedisClient } from "@/lib/public-index-cache";

const limiters = new Map<string, Ratelimit>();

export async function consumeAccountDataRateLimit(
  accountId: string,
  action: "export" | "delete",
) {
  let limiter = limiters.get(action);
  if (!limiter) {
    limiter = new Ratelimit({
      redis: getRedisClient(),
      limiter: Ratelimit.slidingWindow(action === "export" ? 5 : 3, "1 h"),
      prefix: `notebooks:account-data-rate:v1:${action}`,
    });
    limiters.set(action, limiter);
  }
  const identifier = createHash("sha256").update(accountId).digest("hex");
  const result = await limiter.limit(identifier);
  return {
    allowed: result.success,
    retryAfterSeconds: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
  };
}
