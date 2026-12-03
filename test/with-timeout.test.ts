import { describe, expect, it, vi } from "vitest";
import { withTimeout } from "../src/lib/with-timeout";

describe("withTimeout", () => {
  it("returns an operation result and clears its timeout", async () => {
    vi.useFakeTimers();
    try {
      await expect(withTimeout(Promise.resolve("ready"), 100, "timed out")).resolves.toBe("ready");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects with the supplied error when an operation stalls", async () => {
    vi.useFakeTimers();
    try {
      const result = withTimeout(new Promise<never>(() => {}), 100, "request timed out");
      const expectation = expect(result).rejects.toThrow("request timed out");
      await vi.advanceTimersByTimeAsync(100);
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });
});
