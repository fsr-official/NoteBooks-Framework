import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  acquireChatCooldown,
  consumeChatRateLimit,
  getActiveChatSanction,
  getAuthenticatedAccount,
  listChatModerationUpdates,
  listChatMessages,
  mirrorChatMessageToDiscord,
  postChatMessage,
  verifyTurnstileToken,
  isTurnstileVerificationValid,
} = vi.hoisted(() => ({
  acquireChatCooldown: vi.fn(),
  consumeChatRateLimit: vi.fn(),
  getActiveChatSanction: vi.fn(),
  getAuthenticatedAccount: vi.fn(),
  listChatModerationUpdates: vi.fn(),
  listChatMessages: vi.fn(),
  mirrorChatMessageToDiscord: vi.fn(),
  postChatMessage: vi.fn(),
  verifyTurnstileToken: vi.fn(),
  isTurnstileVerificationValid: vi.fn(),
}));

vi.mock("../src/lib/authenticated-account", () => ({ getAuthenticatedAccount }));
vi.mock("../src/lib/chat/rate-limit", () => ({ consumeChatRateLimit }));
vi.mock("../src/lib/chat/moderation", () => ({ getActiveChatSanction }));
vi.mock("../src/lib/chat/store", () => ({
  acquireChatCooldown,
  listChatModerationUpdates,
  listChatMessages,
  postChatMessage,
}));
vi.mock("../src/lib/chat/discord", () => ({ mirrorChatMessageToDiscord }));
vi.mock("../src/lib/api-telemetry", () => ({
  withApiTelemetry: (_route: string, _method: string, handler: (...args: never[]) => Promise<Response>) => handler,
}));
vi.mock("../src/lib/turnstile-verification", () => ({ verifyTurnstileToken }));
vi.mock("../src/lib/turnstile-policy", () => ({ isTurnstileVerificationValid }));

import { GET, POST } from "../src/app/api/chat/[room]/messages/route";

const account = {
  accountId: "reader_user",
  userName: "Reader",
  role: "user" as const,
  user: { id: "auth-user-id" },
};

const context = (room = "global") => ({ params: Promise.resolve({ room }) });

function get(query = "", room = "global") {
  return GET(new Request(`https://notes.example/api/chat/${room}/messages${query}`), context(room));
}

function post(body: unknown, { authenticated = true, room = "global", raw, headers = {} }: {
  authenticated?: boolean; room?: string; raw?: string; headers?: Record<string, string>;
} = {}) {
  return POST(new Request(`https://notes.example/api/chat/${room}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
      ...(authenticated ? { authorization: "Bearer valid-access-token" } : {}),
    },
    body: raw ?? JSON.stringify(body),
  }), context(room));
}

const stored = (seq: number) => ({
  seq, room: "global" as const, accountId: "secret-account-id", userName: "Ann", text: `m${seq}`, createdAt: 1000 + seq,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Mirror the real helper: no Authorization header means no account.
  getAuthenticatedAccount.mockImplementation(async (request: Request) =>
    request.headers.has("authorization") ? account : null);
  acquireChatCooldown.mockResolvedValue({ allowed: true });
  getActiveChatSanction.mockResolvedValue(null);
  listChatModerationUpdates.mockResolvedValue({ cursor: 0, messages: [] });
  mirrorChatMessageToDiscord.mockResolvedValue({ mirrored: false, reason: "not_configured" });
  consumeChatRateLimit.mockResolvedValue({ allowed: true });
  verifyTurnstileToken.mockResolvedValue({ success: true, action: "chat-send", hostname: "notes.example" });
  isTurnstileVerificationValid.mockReturnValue(true);
  listChatMessages.mockResolvedValue([stored(1), stored(2)]);
  postChatMessage.mockImplementation(async (input) => ({ seq: 3, createdAt: 5000, ...input }));
});

describe("GET /api/chat/[room]/messages", () => {
  it("returns public messages without account ids and with short CDN caching", async () => {
    const response = await get("?after=0");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=3");
    const body = await response.json();
    expect(body.messages).toEqual([
      { seq: 1, userName: "Ann", text: "m1", createdAt: 1001 },
      { seq: 2, userName: "Ann", text: "m2", createdAt: 1002 },
    ]);
    expect(JSON.stringify(body)).not.toContain("secret-account-id");
    expect(listChatMessages).toHaveBeenCalledWith("global", 0);
  });

  it("includes cursor-based redaction updates for already-rendered messages", async () => {
    listChatModerationUpdates.mockResolvedValueOnce({
      cursor: 1,
      messages: [{ ...stored(1), text: "Message removed by a moderator.", moderated: true }],
    });
    const response = await get("?after=2&moderationAfter=0");
    const body = await response.json();
    expect(body.moderationCursor).toBe(1);
    expect(body.moderationUpdates).toEqual([
      { seq: 1, userName: "Ann", text: "Message removed by a moderator.", createdAt: 1001, moderated: true },
    ]);
  });

  it("works without any sign-in and defaults to the latest page", async () => {
    expect((await get()).status).toBe(200);
    expect(getAuthenticatedAccount).not.toHaveBeenCalled();
    expect(listChatMessages).toHaveBeenCalledWith("global", null);
  });

  it("404s unknown rooms and 400s bad cursors without touching Redis", async () => {
    expect((await get("", "nope")).status).toBe(404);
    for (const bad of ["?after=-1", "?after=abc", "?after=1.5"]) {
      expect((await get(bad)).status).toBe(400);
    }
    expect(listChatMessages).not.toHaveBeenCalled();
  });

  it("returns an uncached 503 when Redis fails", async () => {
    listChatMessages.mockRejectedValue(new Error("redis down"));
    const response = await get();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("POST /api/chat/[room]/messages", () => {
  it("stores the message under the verified identity and returns 201", async () => {
    const response = await post({ text: "  hello  " });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(postChatMessage).toHaveBeenCalledWith({
      room: "global", accountId: "reader_user", userName: "Reader", text: "hello",
    });
    const body = await response.json();
    expect(body.message).toEqual({ seq: 3, userName: "Reader", text: "hello", createdAt: 5000 });
    expect(JSON.stringify(body)).not.toContain("reader_user");
  });

  it("ignores any identity the client tries to supply", async () => {
    await post({ text: "hi", userName: "Admin", accountId: "someone-else", role: "admin" });
    expect(postChatMessage).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "reader_user", userName: "Reader",
    }));
  });

  it("allows guest posting only after Turnstile and browser identity validation", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    const response = await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false });
    expect(response.status).toBe(201);
    expect(consumeChatRateLimit).toHaveBeenNthCalledWith(1, expect.stringMatching(/^[0-9a-f]{64}$/), "anonymous-ip");
    expect(consumeChatRateLimit).toHaveBeenNthCalledWith(2, expect.stringMatching(/^[0-9a-f]{64}$/), "anonymous-browser");
    expect(consumeChatRateLimit.mock.invocationCallOrder[1])
      .toBeLessThan(verifyTurnstileToken.mock.invocationCallOrder[0]);
    expect(verifyTurnstileToken).toHaveBeenCalledWith("valid-token");
    expect(postChatMessage).toHaveBeenCalledWith(expect.objectContaining({
      userName: "Guest",
      text: "hi",
    }));
  });

  it("rejects guest posting without Turnstile or a valid browser identity", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    expect((await post({ text: "hi" }, { authenticated: false })).status).toBe(400);
    expect((await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "not-a-uuid",
    }, { authenticated: false })).status).toBe(400);
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("rate-limits guest verification attempts before calling Cloudflare", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    consumeChatRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 37 });
    const response = await post({
      text: "hi",
      turnstileToken: "invalid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false, headers: { "x-real-ip": "203.0.113.10" } });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(verifyTurnstileToken).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("rate-limits guest browsers before calling Cloudflare", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    consumeChatRateLimit
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 19 });
    const response = await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false, headers: { "x-real-ip": "203.0.113.10" } });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("19");
    expect(consumeChatRateLimit).toHaveBeenCalledTimes(2);
    expect(verifyTurnstileToken).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("fails closed in production when guest requests have no trustworthy IP", async () => {
    vi.stubEnv("NODE_ENV", "production");
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    const response = await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false });

    expect(response.status).toBe(503);
    expect(consumeChatRateLimit).not.toHaveBeenCalled();
    expect(verifyTurnstileToken).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("rejects a Turnstile response with a mismatched action or hostname", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    verifyTurnstileToken.mockResolvedValueOnce({
      success: true,
      action: "other-action",
      hostname: "notes.example",
    });
    isTurnstileVerificationValid.mockReturnValueOnce(false);
    const response = await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false });

    expect(response.status).toBe(403);
    expect(isTurnstileVerificationValid).toHaveBeenCalledWith(
      { success: true, action: "other-action", hostname: "notes.example" },
      "chat-send",
      "notes.example",
    );
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("fails closed when Turnstile verification is unavailable", async () => {
    getAuthenticatedAccount.mockResolvedValueOnce(null);
    verifyTurnstileToken.mockRejectedValueOnce(new Error("Cloudflare unavailable"));
    const response = await post({
      text: "hi",
      turnstileToken: "valid-token",
      visitorId: "123e4567-e89b-42d3-a456-426614174000",
    }, { authenticated: false, headers: { "x-real-ip": "203.0.113.10" } });

    expect(response.status).toBe(503);
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("returns 503 when the account cannot be verified", async () => {
    getAuthenticatedAccount.mockRejectedValue(new Error("supabase down"));
    expect((await post({ text: "hi" })).status).toBe(503);
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("validates the payload before doing any auth or Redis work", async () => {
    expect((await post(null, { raw: "{not json" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ text: "   " })).status).toBe(400);
    expect((await post({ text: 5 })).status).toBe(400);
    expect((await post({ text: "a".repeat(501) })).status).toBe(400);
    expect((await post({ text: "x".repeat(5000) })).status).toBe(413);
    expect((await post({ text: "hi" }, { room: "nope" })).status).toBe(404);
    expect(getAuthenticatedAccount).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("enforces the per-message cooldown with Retry-After", async () => {
    acquireChatCooldown.mockResolvedValue({ allowed: false, retryAfterSeconds: 2 });
    const response = await post({ text: "hi" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(postChatMessage).not.toHaveBeenCalled();
    expect(consumeChatRateLimit).not.toHaveBeenCalled();
  });

  it("blocks active chat sanctions before consuming the send cooldown", async () => {
    getActiveChatSanction.mockResolvedValueOnce("ban");
    const response = await post({ text: "hi" });
    expect(response.status).toBe(403);
    expect(acquireChatCooldown).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("fails closed when the moderation status cannot be checked", async () => {
    getActiveChatSanction.mockRejectedValueOnce(new Error("database down"));
    expect((await post({ text: "hi" })).status).toBe(503);
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("enforces the burst/daily rate limit with Retry-After", async () => {
    consumeChatRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 41 });
    const response = await post({ text: "hi" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("41");
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("hashes the account id before using it as a rate-limit key", async () => {
    await post({ text: "hi" });
    const key = consumeChatRateLimit.mock.calls[0][0];
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("fails closed (503) when the protection layer is down", async () => {
    acquireChatCooldown.mockRejectedValue(new Error("redis down"));
    expect((await post({ text: "hi" })).status).toBe(503);
    acquireChatCooldown.mockResolvedValue({ allowed: true });
    consumeChatRateLimit.mockRejectedValue(new Error("redis down"));
    expect((await post({ text: "hi" })).status).toBe(503);
    expect(postChatMessage).not.toHaveBeenCalled();
  });

  it("returns 503 if the message cannot be stored", async () => {
    postChatMessage.mockRejectedValue(new Error("redis down"));
    expect((await post({ text: "hi" })).status).toBe(503);
  });

  it("logs Discord mirror failures without failing a stored chat message", async () => {
    mirrorChatMessageToDiscord.mockResolvedValueOnce({
      mirrored: false,
      reason: "http_error",
      status: 429,
    });
    const response = await post({ text: "hi" });
    expect(response.status).toBe(201);
    expect(console.error).toHaveBeenCalledWith("Chat Discord mirror failed", {
      reason: "http_error",
      status: 429,
    });
  });
});
