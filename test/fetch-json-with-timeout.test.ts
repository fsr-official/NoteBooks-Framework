import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJsonWithTimeout } from "../src/lib/fetch-json-with-timeout";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchJsonWithTimeout", () => {
  it("returns the response and parsed JSON payload", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ready" }), { status: 200 }),
    ));

    await expect(fetchJsonWithTimeout<{ status: string }>(
      "/api/admin/status",
      {},
      100,
      "request timed out",
    )).resolves.toMatchObject({
      response: { status: 200 },
      payload: { status: "ready" },
    });
  });

  it("aborts stalled requests and rejects with the supplied timeout message", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);

    const request = fetchJsonWithTimeout("/api/admin/status", {}, 100, "request timed out");
    const expectation = expect(request).rejects.toThrow("request timed out");
    await vi.advanceTimersByTimeAsync(100);
    await expectation;
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
