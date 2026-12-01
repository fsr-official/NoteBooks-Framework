import { afterEach, describe, expect, it, vi } from "vitest";
import { mirrorChatMessageToDiscord } from "../src/lib/chat/discord";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("mirrorChatMessageToDiscord", () => {
  it("does nothing without a webhook configuration", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_WEBHOOK_URL", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(mirrorChatMessageToDiscord({
      room: "global",
      userName: "Reader",
      text: "Hello",
    })).resolves.toEqual({ mirrored: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts mention-safe text to the configured webhook", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_WEBHOOK_URL", "https://discord.example/api/webhooks/test");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    vi.stubGlobal("fetch", fetchMock);

    await expect(mirrorChatMessageToDiscord({
      room: "global",
      userName: "Reader",
      text: "@everyone Hello",
    })).resolves.toEqual({ mirrored: true });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://discord.example/api/webhooks/test");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "NoteBooks Community",
      content: "[global] Reader: @everyone Hello",
      allowed_mentions: { parse: [] },
    });
  });

  it("does not fail when Discord rejects or cannot be reached", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_WEBHOOK_URL", "https://discord.example/api/webhooks/test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    await expect(mirrorChatMessageToDiscord({
      room: "global",
      userName: "Reader",
      text: "Hello",
    })).resolves.toEqual({ mirrored: false, reason: "http_error", status: 429 });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(mirrorChatMessageToDiscord({
      room: "global",
      userName: "Reader",
      text: "Hello",
    })).resolves.toEqual({ mirrored: false, reason: "request_failed" });
  });

  it("reports timeouts without exposing webhook details", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_WEBHOOK_URL", "https://discord.example/api/webhooks/test");
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();

    const delivery = mirrorChatMessageToDiscord({
      room: "global",
      userName: "Reader",
      text: "Hello",
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(delivery).resolves.toEqual({ mirrored: false, reason: "timeout" });
  });
});
